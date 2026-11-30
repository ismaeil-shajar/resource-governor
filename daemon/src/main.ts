import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { History } from './history.js';
import { BrowserHub } from './browsers.js';
import { Features } from './features.js';
import { BridgeActions, BridgeRunner } from './bridge-runtime.js';
import { RulesStore } from './heavy-rules.js';
import { parseLsofCwd, SessionScanner, type ExecLoose } from './sessions.js';
import { basename, dirname } from 'node:path';
import { JobQueue } from './jobs.js';
import { Profiles } from './profiles.js';
import { Sampler, type Exec } from './sampler.js';
import { ServerScanner } from './servers.js';
import { ClaudeUsage, type Limits } from './claude-usage.js';
import { DiskScanner } from './disk.js';
import { createServer, VERSION } from './server.js';
import { ensureToken } from './token.js';
import { TestDbPool, type TestDbState } from './testdb.js';
import { NativeBackend } from './testdb-native.js';

const HOST = '127.0.0.1';
// GOV_PORT / GOV_DATA_DIR: run a second, isolated copy (development).
const PORT = Number(process.env.GOV_PORT ?? 47800);
const DATA_DIR = process.env.GOV_DATA_DIR ?? join(homedir(), 'Library', 'Application Support', 'ResourceGovernor');

const exec: Exec = (cmd, args) =>
  new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: 20_000, maxBuffer: 16 * 1024 * 1024 }, (err, stdout) =>
      err ? reject(err) : resolve(stdout));
  });

// Everything the daemon writes (db, WAL/SHM side files, logs) is private to the user.
process.umask(0o077);
/** Like exec, but keeps stdout from a failed command (lsof exits 1 when one pid vanished). */
const execLoose: ExecLoose = (cmd, args) =>
  new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: 20_000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) =>
      err && !stdout ? reject(err) : resolve(stdout));
  });

const token = await ensureToken(DATA_DIR);
// The browser add-on gets its own key that can only report tabs.
const browserKey = await ensureToken(DATA_DIR, 'browser-key');
const DAY_MS = 86_400_000;
const profiles = new Profiles(join(DATA_DIR, 'governor.db'));
const history = new History(join(DATA_DIR, 'governor.db'));
const features = new Features(profiles);
// DeskBridge (Mac side) runs inside the daemon when the feature is on.
const bridgeRunner = new BridgeRunner();
if (features.get().deskbridge) bridgeRunner.start();
features.onChange((f) => (f.deskbridge ? bridgeRunner.start() : void bridgeRunner.stop()));
const rules = new RulesStore(join(DATA_DIR, 'heavy-rules.json'));
const jobs = new JobQueue({ profiles, onEvent: (e) => history.recordJobEvent(e), rules: () => rules.compiled() });
const sampler = new Sampler({ exec });
sampler.on('procs', (procs, snap) => jobs.onSample(procs, snap));
sampler.on('snapshot', (s) => history.addSample(s));
const sessions = new SessionScanner({ exec: execLoose });
sampler.on('snapshot', () => void sessions.maybeScan(sampler.latestProcesses()));
const claude = new ClaudeUsage({
  load: () => profiles.getSetting<Limits>('claudeLimits'),
  save: (l) => profiles.setSetting('claudeLimits', l),
  loadSessions: () => profiles.getSetting('claudeSessions'),
  saveSessions: (s) => profiles.setSetting('claudeSessions', s),
});
/** Long-running commands (du over big trees, cache prunes): 10 min, stdout kept on non-zero exit. */
const execLong: ExecLoose = (cmd, args) =>
  new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: 600_000, maxBuffer: 32 * 1024 * 1024 }, (err, stdout) =>
      err && !stdout ? reject(err) : resolve(stdout));
  });
const disk = new DiskScanner({
  exec: execLong,
  load: () => profiles.getSetting('diskView'),
  save: (v) => profiles.setSetting('diskView', v),
  cwds: async () => [...parseLsofCwd(await execLoose('lsof', ['-a', '-d', 'cwd', '-Fn', '-u', String(process.getuid?.() ?? '')]).catch(() => '')).values()],
});
// First scan a few minutes after start (not during login), then every 6 hours.
setTimeout(() => void disk.scan().catch(() => {}), 3 * 60_000).unref();
setInterval(() => void disk.scan().catch(() => {}), 6 * 3600_000).unref();
const serverScanner = new ServerScanner({ exec: execLoose });
sampler.on('snapshot', () => void serverScanner.maybeScan(sampler.latestProcesses()).catch(() => {}));
const prune = () => {
  const r = profiles.prune(Date.now());
  const h = history.prune(Date.now());
  console.log(`pruned ${r.runsDeleted} runs, ${r.profilesDropped} profiles, ${h.pointsDeleted} points, ${h.eventsDeleted} events`);
};
prune();
const pruneTimer = setInterval(prune, DAY_MS);
// Shared test databases: Governor's own Postgres + Redis, leased per e2e run (feature switch "testdb").
const testdbBackend = new NativeBackend({ dir: join(DATA_DIR, 'testdb') });
const isAlive = (pid: number) => {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
};
const testdbPool = new TestDbPool({
  backend: testdbBackend, isAlive,
  load: () => profiles.getSetting<TestDbState>('testdb'),
  save: (st) => profiles.setSetting('testdb', st),
});
void testdbPool.cleanOrphans().then((n) => n && console.log(`testdb: dropped ${n} leftover databases`)).catch(() => {});
const testdbTimer = setInterval(() => void testdbPool.tick().catch((e) => console.error(`testdb tick: ${(e as Error).message}`)), 30_000);
features.onChange((f) => { if (!f.testdb) void testdbPool.stopServers().catch(() => {}); });
const server = createServer({
  sampler, token, jobs, profiles, history, rules, sessions,
  browsers: { hub: new BrowserHub({ profiles }), key: browserKey },
  features,
  claude,
  disk,
  servers: {
    scanner: serverScanner,
    kill: (pid, sig) => process.kill(pid, sig),
    docker: (args) => {
      const bin = serverScanner.dockerPath();
      return bin ? exec(bin, args) : Promise.reject(new Error('docker CLI not found'));
    },
  },
  testdb: { pool: testdbPool, backend: testdbBackend },
  bridge: { runner: bridgeRunner, actions: new BridgeActions() },
  testControl: {
    kill: (pid, sig) => process.kill(pid, sig),
    cwdOf: async (pids) => parseLsofCwd(await execLoose('lsof', ['-a', '-d', 'cwd', '-Fn', '-p', pids.join(',')]).catch(() => '')),
    repoOf: async (cwd) => {
      const out = (await execLoose('git', ['-C', cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir']).catch(() => '')).trim();
      return out ? basename(dirname(out)) : null;
    },
  },
});

server.listen(PORT, HOST, () => {
  console.log(`governord ${VERSION} listening on http://${HOST}:${PORT}`);
  sampler.start();
});

const shutdown = () => {
  sampler.stop();
  void bridgeRunner.stop();
  clearInterval(pruneTimer);
  clearInterval(testdbTimer);
  server.closeAllConnections();
  history.close();
  profiles.close();
  server.close(() => process.exit(0));
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
