#!/usr/bin/env node
import { spawn, spawnSync, execFileSync, type ChildProcess } from 'node:child_process';
import type { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Job } from './jobs.js';
import type { TestRun } from './tests.js';
import type { ServerEntry } from './servers.js';
import { statusLineText, type UsageView } from './claude-usage.js';
import { findClaudePid, readStdin, report } from './claude-report.js';
import { commandMatcher, detectProfile, effectiveCwd, injectJestSetup, type RepoProfile } from './testdb-detect.js';

const BASE_URL = `http://127.0.0.1:${process.env.GOV_PORT ?? 47800}`;
const TOKEN_FILE = join(process.env.GOV_DATA_DIR ?? join(homedir(), 'Library', 'Application Support', 'ResourceGovernor'), 'token');
const EXIT_RETRY = 75;
const STATUS_EVERY_MS = 15_000;
const SIGNAL_CODES: Record<string, number> = { SIGINT: 130, SIGTERM: 143 };

/** The governor refused a transition (HTTP 409), e.g. the job was cancelled. */
export class GovConflict extends Error {}

export interface GovClient {
  submit(req: { session: string; cwd: string; repo: string; command: string; pid: number }): Promise<Job>;
  get(id: string): Promise<Job>;
  started(id: string, pid: number): Promise<Job>;
  finished(id: string, exitCode: number | null): Promise<Job>;
  detach(id: string): Promise<Job>;
}

export function httpClient(baseUrl: string, token: string): GovClient {
  const call = async (method: string, path: string, body?: unknown): Promise<Job> => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(3000),
    });
    if (res.status === 409) throw new GovConflict(`governor ${method} ${path}: 409`);
    if (!res.ok) throw new Error(`governor ${method} ${path}: ${res.status}`);
    return (await res.json()) as Job;
  };
  return {
    submit: (req) => call('POST', '/v1/jobs', req),
    get: (id) => call('GET', `/v1/jobs/${id}`),
    started: (id, pid) => call('POST', `/v1/jobs/${id}/started`, { pid }),
    finished: (id, exitCode) => call('POST', `/v1/jobs/${id}/finished`, { exitCode }),
    detach: (id) => call('POST', `/v1/jobs/${id}/detach`),
  };
}

export interface TestDbLease { lease: { id: string; env: Record<string, string>; database?: string | null; redisIndex?: number | null }; profile: RepoProfile }
export interface TestDbClient {
  lease(req: { repo: string; cwd: string; pid: number; command: string }): Promise<TestDbLease | null>;
  release(id: string): Promise<void>;
  /** Jest globalSetup/Teardown that does nothing (replaces the repo's container setup). */
  setupFile: string;
  /** Repo name of another folder (when the command cd's elsewhere first). */
  repoOf?: (cwd: string) => string;
}

export interface RunOptions {
  command: string;
  cwd: string;
  session: string;
  repo: string;
  api: GovClient;
  spawnShell?: (cmd: string, env?: Record<string, string>) => ChildProcess;
  /** Shared test databases: lease one for e2e commands that would start containers. */
  testdb?: TestDbClient;
  maxWaitSec?: number;
  pollMs?: number;
  log?: (s: string) => void;
  signals?: EventEmitter;
}

const gb = (mb: number) => (mb / 1024).toFixed(1);

function waitChild(child: ChildProcess, signals: EventEmitter): Promise<number> {
  const forward = (sig: NodeJS.Signals) => () => child.kill(sig);
  const onInt = forward('SIGINT');
  const onTerm = forward('SIGTERM');
  signals.on('SIGINT', onInt);
  signals.on('SIGTERM', onTerm);
  return new Promise((resolve) => {
    child.on('error', () => resolve(127));
    child.on('exit', (code, sig) => {
      signals.off('SIGINT', onInt);
      signals.off('SIGTERM', onTerm);
      resolve(code ?? (sig ? 128 + (({ SIGINT: 2, SIGTERM: 15, SIGKILL: 9 } as Record<string, number>)[sig] ?? 1) : 1));
    });
  });
}

/** Register with the governor, wait for admission, run the command; fail open on any API error before admission. */
export async function runCommand(opts: RunOptions): Promise<number> {
  const {
    command, cwd, session, repo, api,
    spawnShell = (cmd, env) => spawn('/bin/zsh', ['-c', cmd], { stdio: 'inherit', cwd, env: env ? { ...process.env, ...env } : process.env }),
    maxWaitSec = 540, pollMs = 2000, log = (s) => process.stderr.write(`${s}\n`),
    signals = process,
  } = opts;
  const runDirect = () => waitChild(spawnShell(command), signals);

  const debug = (msg: string) => { if (process.env.GOV_DEBUG) log(`governor debug: ${msg}`); };
  let job: Job;
  try {
    job = await api.submit({ session, cwd, repo, command, pid: process.pid });
    debug(`submitted ${job.id} state=${job.state} position=${job.position ?? '-'}`);
  } catch (err) {
    debug(`submit failed, running directly: ${(err as Error).message}`);
    return runDirect();
  }

  let signalled: string | null = null;
  const onSignal = (sig: string) => () => { signalled = sig; };
  const onInt = onSignal('SIGINT');
  const onTerm = onSignal('SIGTERM');
  signals.on('SIGINT', onInt);
  signals.on('SIGTERM', onTerm);
  const started = Date.now();
  // Leave room inside the caller's time limit for the run itself.
  const budgetMs = Math.max(0, maxWaitSec * 1000 - (job.predictedDurationMs ?? 0));
  let lastLog = 0;
  try {
    while (job.state === 'queued' || job.state === 'reserved') {
      if (signalled) {
        await api.detach(job.id).catch(() => {});
        return SIGNAL_CODES[signalled];
      }
      if (Date.now() - started >= budgetMs) {
        await api.detach(job.id).catch(() => {});
        log(`⏳ governor: still queued #${job.position ?? '?'} — re-run the same command to keep your place`);
        return EXIT_RETRY;
      }
      if (Date.now() - lastLog >= STATUS_EVERY_MS) {
        log(`⏳ governor: queued #${job.position ?? '?'} — needs ~${gb(job.predictedMB)}G`);
        lastLog = Date.now();
      }
      await new Promise((r) => setTimeout(r, pollMs));
      try {
        job = await api.get(job.id);
      } catch (err) {
        debug(`poll failed, running directly: ${(err as Error).message}`);
        return runDirect();
      }
    }
  } finally {
    signals.off('SIGINT', onInt);
    signals.off('SIGTERM', onTerm);
  }

  if (job.state === 'cancelled') {
    log('governor: job was cancelled');
    return 1;
  }
  try {
    await api.started(job.id, process.pid);
  } catch (err) {
    if (err instanceof GovConflict) {
      log('governor: job is no longer admitted (cancelled) — not running');
      return 1;
    }
    // any other error: fail open
  }
  const leased = opts.testdb ? await withTestDb(opts.testdb, { repo, cwd, pid: process.pid, command }, log) : null;
  let code: number;
  try {
    code = leased ? await waitChild(spawnShell(leased.command, leased.env), signals) : await runDirect();
  } finally {
    if (leased) await opts.testdb!.release(leased.id).catch(() => {});
  }
  await api.finished(job.id, code).catch(() => {});
  return code;
}

/** Lease a shared test database and rewrite the command to use it; null = run as before (containers). */
async function withTestDb(
  t: TestDbClient, req: { repo: string; cwd: string; pid: number; command: string }, log: (s: string) => void,
): Promise<{ id: string; command: string; env: Record<string, string> } | null> {
  // `cd ~/projects/svc && pnpm test:e2e` run from elsewhere: lease for the folder the tests really run in.
  const cwd = effectiveCwd(req.command, req.cwd);
  const repo = cwd === req.cwd ? req.repo : (t.repoOf?.(cwd) ?? req.repo);
  let r: TestDbLease | null;
  try { r = await t.lease({ ...req, cwd, repo }); } catch { return null; }
  if (!r) return null;
  const command = injectJestSetup(req.command, commandMatcher(r.profile), t.setupFile);
  if (!command) { await t.release(r.lease.id).catch(() => {}); return null; }
  const what = [r.lease.database && `Postgres ${r.lease.database}`, r.lease.redisIndex != null && `Redis db ${r.lease.redisIndex}`].filter(Boolean).join(' + ');
  log(`🗄  governor: shared test database ${what} (no containers)`);
  return { id: r.lease.id, command, env: r.lease.env };
}

/** A jest globalSetup/Teardown that does nothing; lives in a path without spaces (pnpm re-quotes arguments). */
export function ensureNoopSetup(dir = join(homedir(), '.cache', 'resource-governor')): string {
  const file = join(dir, 'testdb-jest-noop.cjs');
  if (!existsSync(file)) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, [
      '// Resource Governor: replaces the repo\'s container setup; the database comes from the environment (gov run).',
      'module.exports = async () => {};', '',
    ].join('\n'));
  }
  return file;
}

function testdbHttp(token: string): TestDbClient {
  return {
    setupFile: ensureNoopSetup(),
    repoOf: repoName,
    lease: async (req) => {
      const r = await fetch(`${BASE_URL}/v1/testdb/lease`, {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(req), signal: AbortSignal.timeout(300_000), // first run builds the template
      });
      if (!r.ok) return null;
      const body = (await r.json()) as { lease: TestDbLease['lease'] | null; profile?: RepoProfile };
      return body.lease && body.profile ? { lease: body.lease, profile: body.profile } : null;
    },
    release: async (id) => { await api('POST', '/v1/testdb/release', token, { id }).catch(() => {}); },
  };
}

interface TestDbView {
  enabled: boolean;
  status: { installed: { postgres: string | null; redis: string | null }; postgres: { running: boolean; port: number; version?: string }; redis: { running: boolean; port: number } };
  leases: Array<{ id: string; repo: string; cwd: string; pid: number; command: string; database: string | null; redisIndex: number | null; createdAt: number }>;
  templates: Array<{ name: string; repo: string; lastUsed: number }>;
  disabledRepos: string[];
}

export function formatTestDb(v: TestDbView, now = Date.now()): string {
  const st = v.status;
  const lines = [
    `shared test databases: ${v.enabled ? 'ON' : 'off'}${v.enabled ? '' : '  (gov testdb on)'}`,
    `postgres ${st.installed.postgres ?? 'NOT INSTALLED (brew install postgresql@18)'} · ${st.postgres.running ? `running :${st.postgres.port}` : 'stopped'}`
      + `   redis ${st.installed.redis ? '' : 'NOT INSTALLED (brew install redis) '}· ${st.redis.running ? `running :${st.redis.port}` : 'stopped'}`,
  ];
  for (const l of v.leases) {
    lines.push(`  ${l.id}  ${l.repo}  ${[l.database, l.redisIndex != null ? `redis/${l.redisIndex}` : null].filter(Boolean).join(' + ')}`
      + `  ${Math.round((now - l.createdAt) / 1000)}s  pid ${l.pid}  ${l.cwd}`);
  }
  if (!v.leases.length) lines.push('  no leases');
  if (v.templates.length) lines.push(`templates: ${v.templates.map((t) => t.name).join(', ')}`);
  if (v.disabledRepos.length) lines.push(`switched off for: ${v.disabledRepos.join(', ')}`);
  return lines.join('\n');
}

export interface TestDbCliDeps { api: (method: string, path: string, body?: unknown) => Promise<unknown>; out: (s: string) => void; cwd: string; repo: string }

export async function testdbMain(argv: string[], d: TestDbCliDeps): Promise<number> {
  const [sub = 'status', ...rest] = argv;
  switch (sub) {
    case 'status':
      d.out(formatTestDb((await d.api('GET', '/v1/testdb')) as TestDbView));
      return 0;
    case 'on': case 'off':
      await d.api('PATCH', '/v1/features', { testdb: sub === 'on' });
      d.out(`shared test databases ${sub === 'on' ? 'on — e2e runs through gov use them' : 'off — e2e runs start their own containers'}`);
      return 0;
    case 'here': {
      const p = detectProfile(d.cwd);
      if (!p) { d.out(`${d.repo}: no jest setup here starts Postgres/Redis containers — nothing to redirect`); return 0; }
      d.out(`${d.repo}: ${[p.postgres && 'Postgres', p.redis && 'Redis'].filter(Boolean).join(' + ')} containers in ${p.configs.join(', ')}`);
      d.out(`  redirected: ${p.scripts.map((s) => `pnpm ${s}`).join(', ') || '(jest --config only)'}`);
      d.out(`  seed: ${p.seeds.join(', ') || '(none found — empty database)'}`);
      return 0;
    }
    case 'repo': {
      const [name, state] = rest;
      if (!name || (state !== 'on' && state !== 'off')) { d.out('usage: gov testdb repo <name> on|off'); return 2; }
      await d.api('POST', '/v1/testdb/repo', { repo: name, enabled: state === 'on' });
      d.out(`${name}: shared test databases ${state}`);
      return 0;
    }
    case 'release':
      if (!rest[0]) { d.out('usage: gov testdb release <lease-id>'); return 2; }
      await d.api('POST', '/v1/testdb/release', { id: rest[0] });
      d.out(`released ${rest[0]}`);
      return 0;
    case 'stop':
      await d.api('POST', '/v1/testdb/stop');
      d.out('stopped shared Postgres and Redis (all leases released)');
      return 0;
    case 'reset':
      await d.api('POST', '/v1/testdb/reset-templates');
      d.out('templates dropped — the next run rebuilds from the seed');
      return 0;
    default:
      d.out('usage: gov testdb [status|on|off|here|repo <name> on|off|release <id>|stop|reset]');
      return 2;
  }
}

function repoName(cwd: string): string {
  try {
    const common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], {
      cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return basename(dirname(common));
  } catch {
    return basename(cwd);
  }
}

async function api(method: string, path: string, token: string, body?: unknown): Promise<unknown> {
  const res = await fetch(`${BASE_URL}${path}`, {
    method, headers: { Authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(3000),
  });
  if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
  return res.json();
}

export interface BridgeCliDeps {
  api: (method: string, path: string, body?: unknown) => Promise<unknown>;
  out: (s: string) => void;
  /** Runs a command; `interactive` lets it use the terminal (ssh-copy-id asks for a password). Returns the exit code. */
  run?: (cmd: string, args: string[], interactive?: boolean) => number;
  /** ~/.ssh, for the key check. */
  sshDir?: string;
}

const HOST_RE = /^[A-Za-z0-9._@-]+$/;
const defaultRun = (cmd: string, args: string[], interactive = false): number =>
  spawnSync(cmd, args, { stdio: interactive ? 'inherit' : 'ignore', timeout: interactive ? 0 : 20_000 }).status ?? 1;

/**
 * Pair this Mac with a Linux machine: SSH key (created if missing, copied with one password prompt), a check that
 * the DeskBridge Linux service answers, then save the host and switch DeskBridge on.
 */
export async function bridgeSetup(host: string, d: BridgeCliDeps): Promise<number> {
  if (!HOST_RE.test(host)) { d.out('usage: gov bridge setup user@linux-host   (letters, digits, . _ @ - only)'); return 2; }
  const run = d.run ?? defaultRun;
  const ssh = d.sshDir ?? join(homedir(), '.ssh');
  const opts = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=6'];
  if (!['id_ed25519.pub', 'id_ecdsa.pub', 'id_rsa.pub'].some((k) => existsSync(join(ssh, k)))) {
    d.out('Creating an SSH key for this Mac (~/.ssh/id_ed25519)…');
    mkdirSync(ssh, { recursive: true, mode: 0o700 });
    if (run('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', join(ssh, 'id_ed25519')]) !== 0) { d.out('ssh-keygen failed'); return 1; }
  }
  if (run('ssh', [...opts, host, 'true']) !== 0) {
    d.out(`Copying your SSH key to ${host} — enter the Linux password once:`);
    if (run('ssh-copy-id', [host], true) !== 0 || run('ssh', [...opts, host, 'true']) !== 0) {
      d.out(`Could not log in to ${host} with a key. Check the address and that an SSH server runs on Linux.`);
      return 1;
    }
  }
  const linuxOk = run('ssh', [...opts, host, 'deskbridge info']) === 0;
  await d.api('POST', '/v1/bridge/setup', { host });
  await d.api('PATCH', '/v1/features', { deskbridge: true });
  if (!linuxOk) {
    d.out(`Saved ${host}, but DeskBridge doesn't answer there yet. On Linux run deskbridge-linux/install.sh`);
    d.out('(or install the .deb), make sure ~/.local/bin is on PATH for ssh logins, then: gov bridge status');
    return 1;
  }
  d.out(`Linked with ${host}. Clipboard, links and the VPN proxy (socks5://127.0.0.1:1080) are on.`);
  return 0;
}

const BRIDGE_USAGE = `usage: gov bridge <command>
  status                    link state
  send-url [URL]            open a link on Linux (default: link in clipboard)
  pause | resume            stop / start clipboard sync
  setup user@host           choose the Linux machine
  code [PATH]               open a Linux folder in VS Code (Remote-SSH)
  files                     Linux files in Finder (needs sshfs)
  browser [URL]             browser window through the Linux VPN
  terminal                  terminal on Linux
Linux side: deskbridge-linux/ in the Resource Governor repository.`;

/** `gov bridge …` — the Mac side of DeskBridge, served by governord. */
export async function bridgeMain(argv: string[], d: BridgeCliDeps): Promise<number> {
  const [cmd, ...rest] = argv;
  const post = async (action: string, body: Record<string, string> = {}) => {
    const r = (await d.api('POST', `/v1/bridge/${action}`, body)) as { ok: boolean; message: string };
    d.out(r.message);
    return r.ok ? 0 : 1;
  };
  switch (cmd) {
    case 'status': {
      const s = (await d.api('GET', '/v1/bridge')) as { host: string; connected: boolean; error: string; paused: boolean; socksPort: number; enabled: boolean };
      d.out(`host:       ${s.host || '(not set up — gov bridge setup user@linux-host)'}`);
      d.out(`DeskBridge: ${s.enabled ? 'on' : 'off (Features, or gov bridge setup)'}`);
      d.out(`connected:  ${s.connected ? 'yes' : 'no'}`);
      d.out(`clipboard:  ${s.paused ? 'paused' : 'syncing'}`);
      d.out(`VPN proxy:  socks5://127.0.0.1:${s.socksPort}`);
      if (s.error && !s.connected) d.out(`last error: ${s.error}`);
      return 0;
    }
    case 'send-url': return post('send-url', rest[0] ? { url: rest[0] } : {});
    case 'pause': case 'resume': case 'toggle-pause': case 'files': case 'terminal': return post(cmd);
    case 'setup': return bridgeSetup(rest[0] ?? '', d);
    case 'code': return post('code', rest[0] ? { path: rest[0] } : {});
    case 'browser': return post('browser', rest[0] ? { url: rest[0] } : {});
    default:
      d.out(BRIDGE_USAGE);
      return 2;
  }
}

const SOURCE_LABEL = { orca: 'Orca', vscode: 'VSCode', terminal: 'Terminal' } as const;

export function formatTestRuns(runs: TestRun[]): string {
  if (!runs.length) return 'no tests running';
  return runs.map((r) => {
    const dir = r.cwd ? basename(r.cwd) : '?';
    const place = [SOURCE_LABEL[r.source], r.repo, r.worktree ?? (r.repo === dir ? null : dir)].filter(Boolean).join(' · ');
    const who = r.claudePid ? ` (claude ${r.claudePid})` : '';
    return `${String(r.pid).padStart(6)}  ${gb(r.memoryMB).padStart(5)}G  ${place}${who}\n        ${r.command.slice(0, 100)}`;
  }).join('\n');
}

const GROUP_LABEL: Record<ServerEntry['group'], string> = {
  dev: 'Dev servers', tests: 'Started by tests', 'test-containers': 'Test containers', docker: 'Docker',
  claude: 'Claude & MCP', apps: 'Apps', system: 'System',
};

/** `gov servers` table. Hides apps / system / Claude unless `all`. */
export function formatServers(list: ServerEntry[], all = false): string {
  const shown = all ? list : list.filter((s) => !['apps', 'system', 'claude'].includes(s.group));
  if (!shown.length) return all ? 'nothing is listening' : 'no dev servers or containers (gov servers --all shows apps and system)';
  const out: string[] = [];
  let group = '';
  for (const s of shown) {
    if (s.group !== group) { group = s.group; out.push(`${out.length ? '\n' : ''}${GROUP_LABEL[s.group]}`); }
    const where = [s.repo, s.branch && `(${s.branch})`, s.worktree && s.worktree !== s.repo ? `· ${s.worktree}` : null].filter(Boolean).join(' ');
    const how = s.kind === 'container' ? 'container' : [s.host ?? 'detached', s.background ? 'background' : s.tty].join(' · ');
    const id = s.kind === 'container' ? s.containerId! : String(s.pid);
    out.push(`  ${s.ports.join(',').padEnd(12)} ${id.padEnd(12)} ${s.name.slice(0, 28).padEnd(28)} ${where || '-'}  [${how}]${s.orphan ? `  ⚠ ${s.orphan}` : ''}`);
  }
  return out.join('\n');
}

/** `gov usage` output. */
export function formatUsage(v: UsageView, now = Date.now()): string {
  const win = (label: string, w: UsageView['limits']['fiveHour']) => {
    if (!w) return `${label}: unknown (needs a Pro/Max session with the gov status line)`;
    const left = w.resetsAt === null ? '' : `, resets in ${Math.max(0, Math.round((w.resetsAt - now) / 60_000))} min`;
    return `${label}: ${Math.round(w.usedPct)}%${left}`;
  };
  const out = [win('5-hour limit', v.limits.fiveHour), win('weekly limit', v.limits.sevenDay)];
  for (const s of v.suggestions) out.push(`${s.level === 'urgent' ? '!!' : ' !'} ${s.text}`);
  if (!v.sessions.length) out.push('', 'no sessions reported yet');
  else out.push('');
  for (const s of v.sessions) {
    const ctx = s.contextPct === null ? '  -' : `${String(Math.round(s.contextPct)).padStart(3)}%`;
    const where = s.cwd ? basename(s.cwd) : '?';
    out.push(`${String(s.pid ?? '?').padStart(6)}  ctx ${ctx}  agents ${s.agents.length}  ${s.costUsd !== null ? `$${s.costUsd.toFixed(2)}`.padStart(7) : '      -'}  ${(s.model ?? '').padEnd(10)} ${where}${s.suggestion ? `\n        → ${s.suggestion.text}` : ''}`);
  }
  return out.join('\n');
}

/** Settings with the gov status line, wrapping any status line already there. Null when already set up. */
export function withGovStatusLine(settings: Record<string, unknown>, gov: string): Record<string, unknown> | null {
  const cur = settings.statusLine as { type?: string; command?: string } | undefined;
  const existing = cur?.type === 'command' && typeof cur.command === 'string' ? cur.command : null;
  if (existing?.startsWith(`${gov} statusline`)) return null;
  const command = existing ? `${gov} statusline -- ${existing}` : `${gov} statusline`;
  return { ...settings, statusLine: { ...(cur ?? {}), type: 'command', command } };
}

const USAGE = `usage:
  gov run [--session <id>] [--max-wait <sec>] -- '<shell command>'
  gov status | queue | profiles | pause | resume
  gov cancel <job-id>
  gov tests                         running test commands, where they came from
  gov stop <pid>|--all              stop tests (SIGTERM to the whole tree)
  gov kill <pid>|--all              force-kill tests (SIGKILL)
  gov servers [--all]               what is listening on ports, grouped, with repo and branch
  gov free <port> [--force]         stop whatever listens on a port (container or process tree)
  gov proc stop|kill|suspend|resume <pid>   signal any process tree (system processes refused)
  gov usage                         Claude limits (5-hour, weekly), context % and agents per session
  gov claude-setup [--dry-run]      add the gov status line to ~/.claude/settings.json (keeps yours, backs up)
  gov statusline [-- <your cmd>]    status line command for Claude Code (reports usage to Governor)
  gov testdb [status|on|off|here]   shared test Postgres/Redis: e2e runs lease a database instead of starting containers
  gov testdb repo <name> on|off | release <id> | stop | reset
  gov bridge <command>              DeskBridge (Mac side) — gov bridge help`;

export async function main(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  let token = '';
  try { token = readFileSync(TOKEN_FILE, 'utf8').trim(); } catch { /* handled per command */ }

  if (cmd === 'bridge') {
    try {
      return await bridgeMain(rest, {
        api: (m, p, b) => api(m, p, token, b), out: (s) => console.log(s),
      });
    } catch (err) {
      console.error(`governor unreachable: ${(err as Error).message}`);
      return 1;
    }
  }

  if (cmd === 'testdb') {
    try {
      return await testdbMain(rest, { api: (m, p, b) => api(m, p, token, b), out: (s) => console.log(s), cwd: process.cwd(), repo: repoName(process.cwd()) });
    } catch (err) {
      console.error(`governor unreachable: ${(err as Error).message}`);
      return 1;
    }
  }

  if (cmd === 'statusline') {
    // Claude Code runs this on every status update: must be fast and must always print something.
    const raw = await readStdin().catch(() => '');
    let payload: Record<string, unknown> = {};
    try { payload = JSON.parse(raw); } catch { /* print the default */ }
    const sep = rest.indexOf('--');
    const wrapped = sep >= 0 ? rest.slice(sep + 1).join(' ') : '';
    const sent = findClaudePid().then((pid) => report('/v1/claude/status', { payload, pid }));
    let line = statusLineText(payload);
    if (wrapped) {
      line = await new Promise<string>((resolve) => {
        const child = spawn('/bin/sh', ['-c', wrapped], { stdio: ['pipe', 'pipe', 'ignore'] });
        let out = '';
        child.stdout.on('data', (d) => (out += d));
        child.on('close', () => resolve(out.replace(/\n+$/, '')));
        child.on('error', () => resolve(line));
        child.stdin.end(raw);
      });
    }
    await sent;
    process.stdout.write(`${line}\n`);
    return 0;
  }

  if (cmd === 'claude-setup') {
    const file = join(homedir(), '.claude', 'settings.json');
    const gov = join(homedir(), '.local', 'bin', 'gov');
    let settings: Record<string, unknown> = {};
    if (existsSync(file)) {
      try { settings = JSON.parse(readFileSync(file, 'utf8')); } catch { console.error(`${file} is not valid JSON — not touching it`); return 1; }
    }
    const next = withGovStatusLine(settings, gov);
    if (!next) { console.log('already set up'); return 0; }
    const sl = (next.statusLine as { command: string }).command;
    if (rest.includes('--dry-run')) { console.log(`would set statusLine.command to:\n  ${sl}`); return 0; }
    if (existsSync(file)) writeFileSync(`${file}.governor-backup`, readFileSync(file));
    writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`);
    console.log(`statusLine.command = ${sl}\nbackup: ${file}.governor-backup\nNew Claude sessions report usage; running ones pick it up on their next status update.`);
    return 0;
  }

  if (cmd === 'run') {
    const sep = rest.indexOf('--');
    const flags = sep >= 0 ? rest.slice(0, sep) : [];
    const command = (sep >= 0 ? rest.slice(sep + 1) : rest).join(' ');
    if (!command) { console.error(USAGE); return 2; }
    const si = flags.indexOf('--session');
    const session = si >= 0 ? flags[si + 1] : `pid-${process.ppid}`;
    const wi = flags.indexOf('--max-wait');
    const maxWaitSec = wi >= 0 ? Number(flags[wi + 1]) : undefined;
    const cwd = process.cwd();
    return runCommand({
      command, cwd, session, repo: repoName(cwd), api: httpClient(BASE_URL, token), testdb: testdbHttp(token),
      maxWaitSec: maxWaitSec !== undefined && Number.isFinite(maxWaitSec) ? maxWaitSec : undefined,
    });
  }

  try {
    switch (cmd) {
      case 'status': {
        const s = (await api('GET', '/v1/snapshot', token)) as { pressure: string; usedMB: number; totalRamMB: number; swapUsedMB: number };
        const q = (await api('GET', '/v1/queue', token)) as { running: Job[]; waiting: Job[]; externalHeavy: number; paused: boolean };
        console.log(`pressure ${s.pressure} · used ${gb(s.usedMB)}/${gb(s.totalRamMB)}G · swap ${gb(s.swapUsedMB)}G`);
        console.log(`queue ${q.paused ? 'PAUSED · ' : ''}${q.running.length} running · ${q.waiting.length} waiting · ${q.externalHeavy} external`);
        return 0;
      }
      case 'queue': {
        const q = (await api('GET', '/v1/queue', token)) as { running: Job[]; waiting: Job[] };
        for (const j of q.running) console.log(`▶ ${j.id.slice(0, 8)} ${j.state.padEnd(8)} ${gb(j.peakMB)}G  ${j.command}  (${j.cwd})`);
        for (const j of q.waiting) console.log(`⏳ ${j.id.slice(0, 8)} #${j.position} ${j.state.padEnd(8)} ~${gb(j.predictedMB)}G  ${j.command}  (${j.cwd})`);
        if (!q.running.length && !q.waiting.length) console.log('no heavy jobs');
        return 0;
      }
      case 'profiles': {
        const list = (await api('GET', '/v1/profiles', token)) as Array<{ signature: string; p90MB: number; runs: number; avgDurationMs: number; pinned: boolean }>;
        for (const p of list) console.log(`${p.pinned ? '📌' : '  '} ${gb(p.p90MB).padStart(5)}G p90  ${String(p.runs).padStart(4)} runs  ${(p.avgDurationMs / 1000).toFixed(0).padStart(5)}s  ${p.signature}`);
        if (!list.length) console.log('no profiles yet');
        return 0;
      }
      case 'pause':
      case 'resume':
        await api('PATCH', '/v1/limits', token, { paused: cmd === 'pause' });
        console.log(cmd === 'pause' ? 'queue paused' : 'queue resumed');
        return 0;
      case 'tests': {
        const { runs } = (await api('GET', '/v1/tests', token)) as { runs: TestRun[] };
        console.log(formatTestRuns(runs));
        return 0;
      }
      case 'stop':
      case 'kill': {
        const force = cmd === 'kill';
        if (rest[0] === '--all') {
          const { stopped } = (await api('POST', '/v1/tests/stop-all', token, { force })) as { stopped: number[] };
          console.log(stopped.length ? `${force ? 'killed' : 'stopped'} ${stopped.join(', ')}` : 'no tests running');
          return 0;
        }
        const pid = Number(rest[0]);
        if (!Number.isInteger(pid)) { console.error(USAGE); return 2; }
        try {
          await api('POST', `/v1/tests/${pid}/stop`, token, { force });
        } catch (err) {
          if (String((err as Error).message).startsWith('409')) { console.error(`${pid} is not a running test — refusing`); return 1; }
          throw err;
        }
        console.log(`${force ? 'killed' : 'stopped'} ${pid}`);
        return 0;
      }
      case 'usage': {
        console.log(formatUsage((await api('GET', '/v1/claude', token)) as UsageView));
        return 0;
      }
      case 'servers':
      case 'ports': {
        const { servers } = (await api('GET', '/v1/servers?fresh=1', token)) as { servers: ServerEntry[] };
        console.log(formatServers(servers, rest.includes('--all')));
        return 0;
      }
      case 'free': {
        const port = Number(rest[0]);
        if (!Number.isInteger(port) || port <= 0) { console.error(USAGE); return 2; }
        try {
          const { stopped } = (await api('POST', `/v1/ports/${port}/stop`, token, { force: rest.includes('--force') })) as { stopped: string[] };
          console.log(stopped.length ? `stopped ${stopped.join(', ')} on :${port}` : `could not stop :${port}`);
          return stopped.length ? 0 : 1;
        } catch (err) {
          const m = String((err as Error).message);
          if (m.startsWith('404')) { console.error(`nothing listens on :${port}`); return 1; }
          if (m.startsWith('403')) { console.error(`:${port} belongs to a system process — refusing`); return 1; }
          throw err;
        }
      }
      case 'proc': {
        const [action, pidArg] = rest;
        const pid = Number(pidArg);
        if (!['stop', 'kill', 'suspend', 'resume'].includes(action ?? '') || !Number.isInteger(pid)) { console.error(USAGE); return 2; }
        try {
          const { signalled } = (await api('POST', `/v1/processes/${pid}/${action}`, token, {})) as { signalled: number[] };
          console.log(`${action}: ${signalled.length} process${signalled.length === 1 ? '' : 'es'} (${signalled.join(', ')})`);
          return 0;
        } catch (err) {
          const m = String((err as Error).message);
          if (m.startsWith('404')) { console.error(`no process ${pid}`); return 1; }
          if (m.startsWith('403')) { console.error(`${pid} is protected or not yours — refusing`); return 1; }
          throw err;
        }
      }
      case 'cancel': {
        const q = (await api('GET', '/v1/queue', token)) as { running: Job[]; waiting: Job[] };
        const match = [...q.running, ...q.waiting].find((j) => j.id.startsWith(rest[0] ?? '\0'));
        if (!match) { console.error('no such job'); return 1; }
        await api('DELETE', `/v1/jobs/${match.id}`, token);
        console.log(`cancelled ${match.id}`);
        return 0;
      }
      default:
        console.error(USAGE);
        return 2;
    }
  } catch (err) {
    console.error(`governor unreachable: ${(err as Error).message}`);
    return 1;
  }
}

const invokedDirectly = (() => {
  try { return realpathSync(process.argv[1]) === fileURLToPath(import.meta.url); } catch { return false; }
})();
if (invokedDirectly) {
  process.on('SIGINT', () => {});
  process.on('SIGTERM', () => {});
  main(process.argv.slice(2)).then((code) => process.exit(code));
}
