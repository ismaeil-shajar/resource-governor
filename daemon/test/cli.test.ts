import { describe, it, expect, vi } from 'vitest';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { GovConflict, runCommand, type GovClient } from '../src/cli.js';
import type { Job, JobState } from '../src/jobs.js';

const job = (state: JobState, extra: Partial<Job> = {}): Job => ({
  id: 'j1', session: 's', cwd: '/tmp', repo: 'r', command: 'x', signature: 'r::x', state,
  enqueuedAt: 0, predictedMB: 2048, peakMB: 0, dockerPeakMB: 0, ...extra,
});

function fakeClient(states: JobState[]): GovClient & { calls: string[] } {
  const calls: string[] = [];
  let i = 0;
  const next = () => job(states[Math.min(i++, states.length - 1)], { position: 1 });
  return {
    calls,
    submit: vi.fn(async () => { calls.push('submit'); return next(); }),
    get: vi.fn(async () => { calls.push('get'); return next(); }),
    started: vi.fn(async (_id, pid) => { calls.push(`started:${typeof pid}`); return job('running'); }),
    finished: vi.fn(async (_id, code) => { calls.push(`finished:${code}`); return job('done'); }),
    detach: vi.fn(async () => { calls.push('detach'); return job('reserved'); }),
  };
}

/** zsh -c with captured stdout. */
function capture() {
  const out = { text: '' };
  const spawnShell = (cmd: string) => {
    const child = spawn('/bin/zsh', ['-c', cmd], { stdio: ['ignore', 'pipe', 'inherit'] });
    child.stdout!.on('data', (d) => { out.text += d; });
    return child;
  };
  return { out, spawnShell };
}

const base = { cwd: '/tmp', session: 's', repo: 'r', pollMs: 20, log: () => {} };

describe('runCommand', () => {
  it('runs an admitted command with pipes and && and returns its exit code', async () => {
    const api = fakeClient(['admitted']);
    const { out, spawnShell } = capture();
    const code = await runCommand({ ...base, command: `echo "a b" | tr a-z A-Z && exit 3`, api, spawnShell });
    expect(out.text).toBe('A B\n');
    expect(code).toBe(3);
    expect(api.calls).toEqual(['submit', 'started:number', 'finished:3']);
  });

  it('quotes and $VARS behave like plain zsh -c', async () => {
    const cmd = `echo "$HOME" 'it'"'"'s' $((1+2))`;
    const direct = capture();
    await new Promise((r) => direct.spawnShell(cmd).on('exit', r));
    const viaGov = capture();
    await runCommand({ ...base, command: cmd, api: fakeClient(['admitted']), spawnShell: viaGov.spawnShell });
    expect(viaGov.out.text).toBe(direct.out.text);
    expect(viaGov.out.text).toContain("it's 3");
  });

  it('fails open: runs directly when the daemon is unreachable', async () => {
    const api = fakeClient(['admitted']);
    api.submit = vi.fn(async () => { throw new Error('ECONNREFUSED'); });
    const { out, spawnShell } = capture();
    const code = await runCommand({ ...base, command: 'echo hi; exit 4', api, spawnShell });
    expect(out.text).toBe('hi\n');
    expect(code).toBe(4);
  });

  it('waits while queued, then runs once admitted', async () => {
    const api = fakeClient(['queued', 'queued', 'admitted']);
    const { out, spawnShell } = capture();
    expect(await runCommand({ ...base, command: 'echo ok', api, spawnShell })).toBe(0);
    expect(out.text).toBe('ok\n');
    expect(api.calls.filter((c) => c === 'get')).toHaveLength(2);
  });

  it('gives up after maxWaitSec with a retry message and exit 75', async () => {
    const api = fakeClient(['queued']);
    const logs: string[] = [];
    const code = await runCommand({ ...base, command: 'echo never', api, maxWaitSec: 0.1, log: (s) => logs.push(s) });
    expect(code).toBe(75);
    expect(api.calls).toContain('detach');
    expect(logs.join('\n')).toContain('re-run the same command');
  });

  it('SIGTERM while queued detaches and exits 143', async () => {
    const api = fakeClient(['queued']);
    const signals = new EventEmitter();
    setTimeout(() => signals.emit('SIGTERM'), 50);
    const code = await runCommand({ ...base, command: 'echo never', api, signals });
    expect(code).toBe(143);
    expect(api.calls).toContain('detach');
  });

  it('sends its pid on submit', async () => {
    const api = fakeClient(['admitted']);
    await runCommand({ ...base, command: 'true', api, spawnShell: capture().spawnShell });
    expect((api.submit as any).mock.calls[0][0].pid).toBe(process.pid);
  });

  it('leaves room for the predicted run time inside the wait budget', async () => {
    const api = fakeClient(['queued']);
    api.submit = vi.fn(async () => job('queued', { predictedDurationMs: 900 }));
    const t0 = Date.now();
    const code = await runCommand({ ...base, command: 'echo never', api, maxWaitSec: 1 });
    expect(code).toBe(75);
    expect(Date.now() - t0).toBeLessThan(600);
  });

  it('does not run when the governor refuses started (job cancelled)', async () => {
    const api = fakeClient(['admitted']);
    api.started = vi.fn(async () => { throw new GovConflict('not_admitted'); });
    const { out, spawnShell } = capture();
    expect(await runCommand({ ...base, command: 'echo never', api, spawnShell })).toBe(1);
    expect(out.text).toBe('');
  });

  it('cancelled by the governor exits 1 without running', async () => {
    const { out, spawnShell } = capture();
    const code = await runCommand({ ...base, command: 'echo never', api: fakeClient(['queued', 'cancelled']), spawnShell });
    expect(code).toBe(1);
    expect(out.text).toBe('');
  });
});

import { formatTestRuns } from '../src/cli.js';

describe('formatTestRuns', () => {
  it('shows pid, source, place, memory and command', () => {
    const out = formatTestRuns([
      { pid: 12, command: '/bin/zsh -c pnpm test', source: 'orca', worktree: 'checkout-base', claudePid: 11, cwd: '/o/checkout-base', repo: 'svc', memoryMB: 1365, processCount: 4 },
      { pid: 22, command: 'node vitest run', source: 'vscode', worktree: null, claudePid: null, cwd: '/p/web', repo: null, memoryMB: 500, processCount: 1 },
    ]);
    expect(out).toContain('12');
    expect(out).toContain('Orca · svc · checkout-base');
    expect(out).toContain('claude 11');
    expect(out).toContain('VSCode · web');
    expect(out).toContain('1.3G');
  });
  it('says so when nothing runs', () => expect(formatTestRuns([])).toBe('no tests running'));
});

import { bridgeMain } from '../src/cli.js';
import { mkdtempSync as mkd, writeFileSync as wr } from 'node:fs';
import { join as pj } from 'node:path';
import { tmpdir as td } from 'node:os';

describe('gov bridge', () => {
  const fakeApi = (calls: string[]) => async (method: string, path: string, body?: unknown) => {
    calls.push(`${method} ${path} ${body ? JSON.stringify(body) : ''}`.trim());
    if (path === '/v1/bridge') return { host: 'u@h', connected: true, error: '', paused: false, socksPort: 1080, enabled: true };
    return { ok: true, message: 'done' };
  };

  it('maps commands and arguments to the daemon', async () => {
    const calls: string[] = [];
    const out: string[] = [];
    const deps = { api: fakeApi(calls), out: (s: string) => out.push(s) };
    expect(await bridgeMain(['send-url', 'https://a.com'], deps)).toBe(0);
    await bridgeMain(['code', '/srv'], deps);
    await bridgeMain(['status'], deps);
    expect(calls).toEqual([
      'POST /v1/bridge/send-url {"url":"https://a.com"}',
      'POST /v1/bridge/code {"path":"/srv"}',
      'GET /v1/bridge',
    ]);
    expect(out.join('\n')).toContain('connected:  yes');
    expect(out.join('\n')).toContain('VPN proxy:  socks5://127.0.0.1:1080');
  });

  it('setup: creates a key if missing, copies it with one password prompt, checks Linux, saves and turns on', async () => {
    const ssh = mkd(pj(td(), 'ssh-'));
    const runs: string[] = [];
    let keyCopied = false;
    const run = (cmd: string, args: string[], interactive?: boolean) => {
      runs.push(`${interactive ? '[tty] ' : ''}${cmd} ${args.filter((a) => a !== '-o' && !a.includes('=')).join(' ')}`);
      if (cmd === 'ssh-keygen') { wr(pj(ssh, 'id_ed25519.pub'), 'k'); return 0; }
      if (cmd === 'ssh-copy-id') { keyCopied = true; return 0; }
      return keyCopied ? 0 : 255;   // key login works only after ssh-copy-id
    };
    const calls: string[] = [];
    const out: string[] = [];
    expect(await bridgeMain(['setup', 'dev@box.local'], { api: fakeApi(calls), out: (s) => out.push(s), run, sshDir: ssh })).toBe(0);
    expect(runs).toEqual([
      `ssh-keygen -q -t ed25519 -N  -f ${pj(ssh, 'id_ed25519')}`,
      'ssh dev@box.local true',
      '[tty] ssh-copy-id dev@box.local',
      'ssh dev@box.local true',
      'ssh dev@box.local deskbridge info',
    ]);
    expect(calls).toEqual(['POST /v1/bridge/setup {"host":"dev@box.local"}', 'PATCH /v1/features {"deskbridge":true}']);
    expect(out.join('\n')).toContain('Linked with dev@box.local');
  });

  it('setup: Linux reachable but DeskBridge missing → saved, with install hint, exit 1; bad host → 2', async () => {
    const ssh = mkd(pj(td(), 'ssh-'));
    wr(pj(ssh, 'id_ed25519.pub'), 'k');
    const out: string[] = [];
    const run = (_c: string, args: string[]) => (args.includes('deskbridge info') ? 127 : 0);
    expect(await bridgeMain(['setup', 'dev@box'], { api: fakeApi([]), out: (s) => out.push(s), run, sshDir: ssh })).toBe(1);
    expect(out.join('\n')).toContain('deskbridge-linux/install.sh');
    expect(await bridgeMain(['setup', 'dev@box;rm -rf /'], { api: fakeApi([]), out: () => {}, run, sshDir: ssh })).toBe(2);
  });

  it('unknown command prints usage and exits 2', async () => {
    expect(await bridgeMain(['teleport'], { api: fakeApi([]), out: () => {} })).toBe(2);
  });
});

describe('runCommand with shared test databases', () => {
  const lease = { lease: { id: 'L1', env: { DB_NAME: 'gov_lease_x', GOV_TESTDB: '1' } },
    profile: { postgres: true, redis: true, seeds: [], scripts: ['test:e2e'], configs: [] } };

  function envCapture() {
    const seen: { cmd?: string; env?: Record<string, string> } = {};
    const spawnShell = (cmd: string, env?: Record<string, string>) => {
      seen.cmd = cmd; seen.env = env;
      return spawn('/bin/zsh', ['-c', 'exit 0'], { stdio: 'ignore' });
    };
    return { seen, spawnShell };
  }

  it('leases after admission, injects the no-op jest setup and env, releases at the end', async () => {
    const calls: string[] = [];
    const testdb = {
      lease: vi.fn(async () => { calls.push('lease'); return lease as any; }),
      release: vi.fn(async (id: string) => { calls.push(`release ${id}`); }),
      setupFile: '/s/noop.cjs',
    };
    const { seen, spawnShell } = envCapture();
    const code = await runCommand({ ...base, command: 'pnpm test:e2e', api: fakeClient(['admitted']), spawnShell, testdb });
    expect(code).toBe(0);
    expect(seen.cmd).toBe(`pnpm test:e2e --globalSetup '/s/noop.cjs' --globalTeardown '/s/noop.cjs'`);
    expect(seen.env).toMatchObject({ DB_NAME: 'gov_lease_x' });
    expect(calls).toEqual(['lease', 'release L1']);
  });

  it('runs unchanged (containers as before) when no lease is given or leasing fails', async () => {
    for (const lf of [async () => null, async () => { throw new Error('down'); }]) {
      const testdb = { lease: vi.fn(lf), release: vi.fn(async () => {}), setupFile: '/s/noop.cjs' };
      const { seen, spawnShell } = envCapture();
      await runCommand({ ...base, command: 'pnpm test:e2e', api: fakeClient(['admitted']), spawnShell, testdb: testdb as any });
      expect(seen.cmd).toBe('pnpm test:e2e');
      expect(seen.env).toBeUndefined();
      expect(testdb.release).not.toHaveBeenCalled();
    }
  });
});

import { formatTestDb, testdbMain } from '../src/cli.js';

describe('gov testdb', () => {
  const view = {
    enabled: true,
    status: { installed: { postgres: '18', redis: 'installed' }, postgres: { running: true, port: 54329 }, redis: { running: true, port: 63799 } },
    leases: [{ id: 'ab12', repo: 'svc', cwd: '/w/svc', pid: 9, command: 'pnpm test:e2e', database: 'gov_lease_ab12', redisIndex: 3, createdAt: 0 }],
    templates: [{ name: 'gov_tpl_svc_1', repo: 'svc', lastUsed: 0 }], disabledRepos: ['old'],
  };

  it('status shows servers, leases, templates and switched-off repos', () => {
    const out = formatTestDb(view, 42_000);
    expect(out).toContain('shared test databases: ON');
    expect(out).toContain('running :54329');
    expect(out).toContain('ab12  svc  gov_lease_ab12 + redis/3  42s');
    expect(out).toContain('switched off for: old');
  });

  it('says how to install a missing server', () => {
    const out = formatTestDb({ ...view, enabled: false, leases: [], status: { ...view.status, installed: { postgres: null, redis: null } } });
    expect(out).toContain('brew install postgresql@18');
    expect(out).toContain('brew install redis');
    expect(out).toContain('(gov testdb on)');
  });

  it('maps subcommands to the daemon', async () => {
    const calls: string[] = [];
    const out: string[] = [];
    const d = { api: async (m: string, p: string, b?: unknown) => { calls.push(`${m} ${p} ${b ? JSON.stringify(b) : ''}`.trim()); return view; }, out: (s: string) => out.push(s), cwd: '/tmp', repo: 'svc' };
    await testdbMain(['on'], d);
    await testdbMain(['repo', 'svc', 'off'], d);
    await testdbMain(['release', 'ab12'], d);
    expect(calls).toEqual(['PATCH /v1/features {"testdb":true}', 'POST /v1/testdb/repo {"repo":"svc","enabled":false}', 'POST /v1/testdb/release {"id":"ab12"}']);
    expect(await testdbMain(['bogus'], d)).toBe(2);
  });
});
