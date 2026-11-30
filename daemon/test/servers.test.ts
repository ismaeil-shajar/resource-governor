import { describe, it, expect, vi } from 'vitest';
import {
  buildServers, hostOf, isProtected, parseDockerPs, parseLsofListen, parsePsDetail, ServerScanner, signalProcess,
} from '../src/servers.js';
import type { FamilyId, ProcessUsage } from '../src/types.js';
import { startServer } from './helpers.js';

const p = (pid: number, ppid: number, args: string, mb = 10, family: FamilyId = 'other'): ProcessUsage =>
  ({ pid, ppid, args, footprintMB: mb, compressedMB: 0, family });

const LSOF = [
  'p694', 'cControlCenter', 'f9', 'n*:7000', 'f10', 'n*:7000', 'f11', 'n*:5000',
  'p500', 'cnode', 'f20', 'n127.0.0.1:5173', 'f21', 'n[::1]:5173',
  'p600', 'cnode', 'f22', 'n*:3000',
  'p46751', 'ccom.docker.backend', 'f54', 'n*:55188', 'f78', 'n127.0.0.1:6379',
  'p3780', 'cclaude', 'f21', 'n127.0.0.1:49701',
  'p925', 'cRaycast', 'f22', 'n*:7265',
  'p800', 'cCode\\x20Helper', 'f1', 'n127.0.0.1:49341',
].join('\n');

const PS = `
  694   0.3 S    ??       07:57:24
  500  12.5 S+   s012        05:01
  600   0.0 T    ??     1-02:03:04
  3780  1.0 Ss   ttys003    10:00
`;

const DOCKER = [
  JSON.stringify({ ID: '6d1d00240a455879c918b43b', Names: 'thirsty_cray', Image: 'postgres:17-alpine', State: 'running', Status: 'Up 4 seconds',
    CreatedAt: '2026-11-30 00:00:00 +0300 +03', Ports: '0.0.0.0:55188->5432/tcp, [::]:55188->5432/tcp',
    Labels: 'org.testcontainers.session-id=eba0044d7949,org.testcontainers=true' }),
  JSON.stringify({ ID: 'a8d2af5f04167b97cc094f2e', Names: 'svc-redis-1', Image: 'redis:7', State: 'running', Status: 'Up 2 hours',
    CreatedAt: '2026-11-29 22:00:00 +0300 +03', Ports: '127.0.0.1:6379->6379/tcp',
    Labels: 'com.docker.compose.project=svc,com.docker.compose.service=redis,com.docker.compose.project.working_dir=/w/svc' }),
].join('\n');

const procs = [
  p(1, 0, '/sbin/launchd'),
  p(694, 1, '/System/Library/CoreServices/ControlCenter.app/Contents/MacOS/ControlCenter', 50, 'macos'),
  p(10, 1, '/Applications/iTerm.app/Contents/MacOS/iTerm2'),
  p(11, 10, '-zsh'),
  p(500, 11, 'node /w/web/node_modules/.bin/vite', 200),
  p(501, 500, 'node esbuild', 50),
  p(600, 1, 'node dist/server.js', 120),
  p(46751, 1, '/Applications/Docker.app/Contents/MacOS/com.docker.backend', 300, 'docker'),
  p(20, 1, '/Applications/Orca.app/Contents/MacOS/orca-provider-exec --cli'),
  p(3780, 20, '/Users/u/.local/bin/claude', 400, 'claude-cli'),
  p(925, 1, '/Applications/Raycast.app/Contents/MacOS/Raycast', 80),
  p(800, 1, '/Applications/Visual Studio Code.app/Contents/Frameworks/Code Helper.app/Contents/MacOS/Code Helper', 90, 'vscode'),
];

describe('parsers', () => {
  it('lsof listen: ports per pid, loopback detection, escaped names', () => {
    const m = parseLsofListen(LSOF);
    expect(m.get(694)).toEqual({ command: 'ControlCenter', ports: [5000, 7000], localOnly: false });
    expect(m.get(500)).toEqual({ command: 'node', ports: [5173], localOnly: true });
    expect(m.get(800)?.command).toBe('Code Helper');
  });
  it('ps detail: cpu, tty (?? = background), etime with days', () => {
    const m = parsePsDetail(PS);
    expect(m.get(694)).toEqual({ cpu: 0.3, tty: null, uptimeSec: 7 * 3600 + 57 * 60 + 24, suspended: false });
    expect(m.get(500)).toEqual({ cpu: 12.5, tty: 'ttys012', uptimeSec: 301, suspended: false });
    expect(m.get(600)?.suspended).toBe(true);
    expect(m.get(600)?.uptimeSec).toBe(86400 + 2 * 3600 + 3 * 60 + 4);
    expect(m.get(3780)?.tty).toBe('ttys003');
  });
  it('docker ps: ports, compose, testcontainers, age', () => {
    const [tc, redis] = parseDockerPs(DOCKER, Date.parse('2026-11-30T00:20:00+03:00'));
    expect(tc).toMatchObject({ id: '6d1d00240a45', ports: [55188], localOnly: false, testSession: 'eba0044d7949', compose: null, ageSec: 1200 });
    expect(redis).toMatchObject({ ports: [6379], localOnly: true, testSession: null,
      compose: { project: 'svc', service: 'redis', workingDir: '/w/svc' } });
  });
});

describe('hostOf / isProtected', () => {
  const by = new Map(procs.map((x) => [x.pid, x]));
  it('nearest known app ancestor', () => {
    expect(hostOf(500, by)).toBe('iTerm');
    expect(hostOf(3780, by)).toBe('Orca');
    expect(hostOf(600, by)).toBeNull();
  });
  it('system, security, launchd and Governor itself are protected', () => {
    expect(isProtected(procs[1])).toBe(true);
    expect(isProtected(p(5, 1, '/usr/local/bin/node /x/resource-governor/daemon/dist/main.js'))).toBe(true);
    expect(isProtected(p(42, 1, 'node x'), 42)).toBe(true);
    expect(isProtected(procs[4])).toBe(false);
  });
});

describe('buildServers', () => {
  const base = {
    procs, listen: parseLsofListen(LSOF), detail: parsePsDetail(PS),
    containers: parseDockerPs(DOCKER, Date.parse('2026-11-30T00:20:00+03:00')),
    cwd: new Map([[500, '/w/web'], [600, '/w/gone-worktree'], [3780, '/o/workspaces/svc/feat-x']]),
    git: (d: string) => (d === '/w/web' ? { repo: 'web', branch: 'main' } : d === '/w/gone-worktree' ? { repo: 'api', branch: 'feat' }
      : d === '/w/svc' ? { repo: 'svc', branch: 'dev' } : { repo: null, branch: null }),
    dirExists: (d: string) => d !== '/w/gone-worktree',
    testsRunning: false,
  };

  it('groups, hides docker port proxies, adds repo/branch/host/tty', () => {
    const s = buildServers(base);
    const byId = new Map(s.map((x) => [x.id, x]));
    expect(byId.has('p:46751')).toBe(false); // docker backend: shown as its containers
    expect(byId.get('p:500')).toMatchObject({ group: 'dev', name: 'node vite', repo: 'web', branch: 'main', host: 'iTerm',
      tty: 'ttys012', background: false, memoryMB: 250, cpu: 12.5, orphan: null, protected: false });
    expect(byId.get('p:600')).toMatchObject({ group: 'dev', background: true, orphan: 'its folder was deleted' });
    expect(byId.get('p:3780')).toMatchObject({ group: 'claude', host: 'Orca', worktree: 'feat-x' });
    expect(byId.get('p:694')).toMatchObject({ group: 'system', protected: true });
    expect(byId.get('p:925')).toMatchObject({ group: 'apps', name: 'Raycast' });
    expect(byId.get('p:800')?.name).toBe('Visual Studio Code · Code Helper');
    expect(byId.get('c:6d1d00240a45')).toMatchObject({ group: 'test-containers', orphan: 'test container with no test running' });
    expect(byId.get('c:a8d2af5f0416')).toMatchObject({ group: 'docker', name: 'redis', repo: 'svc', branch: 'dev', project: 'svc' });
    expect(s[0].group).toBe('dev');
  });

  it('skips listeners not sampled yet (versioned Claude binary would read as "2.1.332")', () => {
    const listen = new Map([...parseLsofListen(LSOF), [777, { command: '2.1.332', ports: [49999], localOnly: true }]]);
    expect(buildServers({ ...base, listen }).some((x) => x.pid === 777)).toBe(false);
  });

  it('a test container is not an orphan while tests run', () => {
    const s = buildServers({ ...base, testsRunning: true });
    expect(s.find((x) => x.id === 'c:6d1d00240a45')?.orphan).toBeNull();
  });
});

describe('signalProcess', () => {
  it('signals the tree children first; resume parents first', () => {
    const kill = vi.fn();
    expect(signalProcess(500, 'stop', procs, { kill })).toEqual({ ok: true, signalled: [501, 500] });
    expect(kill.mock.calls).toEqual([[501, 'SIGTERM'], [500, 'SIGTERM']]);
    kill.mockClear();
    signalProcess(500, 'resume', procs, { kill });
    expect(kill.mock.calls).toEqual([[500, 'SIGCONT'], [501, 'SIGCONT']]);
    kill.mockClear();
    signalProcess(500, 'kill', procs, { kill, tree: false });
    expect(kill.mock.calls).toEqual([[500, 'SIGKILL']]);
  });
  it('refuses protected, unknown and reused pids', () => {
    const kill = vi.fn();
    expect(signalProcess(694, 'kill', procs, { kill })).toEqual({ ok: false, error: 'protected' });
    expect(signalProcess(1, 'kill', procs, { kill })).toEqual({ ok: false, error: 'protected' });
    expect(signalProcess(999, 'stop', procs, { kill })).toEqual({ ok: false, error: 'not_found' });
    expect(signalProcess(500, 'stop', procs, { kill, expectArgs: 'something else' })).toEqual({ ok: false, error: 'changed' });
    expect(kill).not.toHaveBeenCalled();
  });
  it('EPERM on the target is reported; ESRCH is fine', () => {
    const eperm = vi.fn(() => { throw Object.assign(new Error('x'), { code: 'EPERM' }); });
    expect(signalProcess(600, 'stop', procs, { kill: eperm })).toEqual({ ok: false, error: 'not_permitted' });
    const gone = vi.fn(() => { throw Object.assign(new Error('x'), { code: 'ESRCH' }); });
    expect(signalProcess(600, 'stop', procs, { kill: gone })).toEqual({ ok: true, signalled: [] });
  });
});

describe('ServerScanner + routes', () => {
  const exec = vi.fn(async (cmd: string, args: string[]) => {
    if (cmd === 'lsof' && args[0] === '-nP') return LSOF;
    if (cmd === 'lsof') return 'p500\nn/w/web\np600\nn/w/api\n';
    if (cmd === 'ps') return PS;
    if (cmd === '/bin/docker') return DOCKER;
    if (cmd === 'git' && args.includes('--git-common-dir')) return args[1] === '/w/web' ? '/w/web/.git\n' : '';
    if (cmd === 'git') return 'main\n';
    return '';
  });

  it('scans, lists, signals, controls containers, stops by port', async () => {
    const scanner = new ServerScanner({ exec, docker: '/bin/docker' });
    const kill = vi.fn();
    const docker = vi.fn(async () => '');
    const sampler = { latest: () => null, history: () => [], on: () => {}, latestProcesses: () => procs } as any;
    const { call } = await startServer({ sampler, servers: { scanner, kill, docker } });

    const cold = await startServer({ sampler: { ...sampler, latestProcesses: () => [] }, servers: { scanner, kill, docker } });
    expect((await cold.call('GET', '/v1/servers')).status).toBe(503);
    const list = await (await call('GET', '/v1/servers')).json();
    expect(list.docker).toBe(true);
    const vite = list.servers.find((s: { id: string }) => s.id === 'p:500');
    expect(vite).toMatchObject({ repo: 'web', branch: 'main', ports: [5173] });

    expect((await call('POST', '/v1/processes/500/suspend', {})).status).toBe(200);
    expect(kill).toHaveBeenCalledWith(500, 'SIGSTOP');
    expect((await call('POST', '/v1/processes/694/kill', {})).status).toBe(403);
    expect((await call('POST', '/v1/processes/500/stop', { expectArgs: 'nope' })).status).toBe(409);
    expect((await call('POST', '/v1/processes/500/explode', {})).status).toBe(404);

    expect((await call('POST', '/v1/containers/a8d2af5f0416/restart', {})).status).toBe(200);
    expect(docker).toHaveBeenCalledWith(['restart', 'a8d2af5f0416']);
    expect((await call('POST', '/v1/containers/ffffffffffff/stop', {})).status).toBe(404);

    kill.mockClear();
    const byPort = await (await call('POST', '/v1/ports/5173/stop', { force: true })).json();
    expect(byPort.stopped).toEqual(['p:500']);
    expect(kill).toHaveBeenCalledWith(500, 'SIGKILL');
    expect((await call('POST', '/v1/ports/7000/stop', {})).status).toBe(403);
    expect((await call('POST', '/v1/ports/1/stop', {})).status).toBe(404);
  });
});

describe('gov servers table', async () => {
  const { formatServers } = await import('../src/cli.js');
  const s = buildServers({
    procs, listen: parseLsofListen(LSOF), detail: parsePsDetail(PS), containers: parseDockerPs(DOCKER),
    cwd: new Map([[500, '/w/web']]), git: (d) => (d === '/w/web' ? { repo: 'web', branch: 'main' } : { repo: null, branch: null }),
    testsRunning: true,
  });
  it('hides apps/system/claude by default, shows repo, branch, host', () => {
    const t = formatServers(s);
    expect(t).toContain('Dev servers');
    expect(t).toMatch(/5173\s+500\s+node vite\s+web \(main\)\s+\[iTerm · ttys012\]/);
    expect(t).toContain('Test containers');
    expect(t).not.toContain('Raycast');
    expect(formatServers(s, true)).toContain('Raycast');
  });
});
