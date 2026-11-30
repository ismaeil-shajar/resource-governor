import { describe, it, expect, vi } from 'vitest';
import { findTestRuns, stopTestRun } from '../src/tests.js';
import type { FamilyId, ProcessUsage } from '../src/types.js';
import { startServer } from './helpers.js';

const p = (pid: number, ppid: number, args: string, mb = 10, family: FamilyId = 'other'): ProcessUsage =>
  ({ pid, ppid, args, footprintMB: mb, compressedMB: 0, family });

// Orca → claude → zsh -c 'pnpm test' → pnpm → jest (+ worker); VSCode terminal → vitest; a non-test node
const procs = [
  p(1, 0, '/sbin/launchd'),
  p(10, 1, '/Applications/Orca.app/Contents/MacOS/orca-provider-exec --cli'),
  p(11, 10, '/Users/u/.local/bin/claude --output-format stream-json', 300, 'claude-cli'),
  p(12, 11, '/bin/zsh -c pnpm test', 5, 'tests'),
  p(13, 12, 'node /x/pnpm test', 60, 'tests'),
  p(14, 13, 'node /w/node_modules/jest/bin/jest.js', 900, 'tests'),
  p(15, 14, 'node /w/node_modules/jest-worker/processChild.js', 400),
  p(20, 1, '/Applications/Visual Studio Code.app/Contents/Frameworks/Code Helper.app/Contents/MacOS/Code Helper'),
  p(21, 20, '/bin/zsh -l'),
  p(22, 21, 'node /v/node_modules/.bin/vitest run', 500, 'tests'),
  p(30, 1, 'node server.js', 100),
];

describe('findTestRuns', () => {
  it('one run per top-level test process, with source, session, memory and cwd', () => {
    const runs = findTestRuns(procs, new Map([[12, '/o/workspaces/svc/checkout-base'], [22, '/p/web']]), () => 'svc');
    expect(runs.map((r) => r.pid)).toEqual([12, 22]);
    expect(runs[0]).toMatchObject({ source: 'orca', worktree: 'checkout-base', claudePid: 11, repo: 'svc',
      cwd: '/o/workspaces/svc/checkout-base', memoryMB: 1365, processCount: 4 });
    expect(runs[1]).toMatchObject({ source: 'vscode', worktree: null, claudePid: null, memoryMB: 500 });
  });
});

describe('shell wrappers', () => {
  it('a `zsh -c …pnpm test…` shell with no test under it is not a test (e.g. a grep for it)', () => {
    const extra = [...procs, p(40, 1, '/bin/zsh -c source snap.sh && grep -r "pnpm test" .', 5, 'tests'), p(41, 40, 'grep -r pnpm test .', 2)];
    expect(findTestRuns(extra, new Map(), () => null).map((r) => r.pid)).toEqual([12, 22]);
    expect(stopTestRun(40, extra, { force: true, kill: vi.fn() })).toBe('not_a_test');
  });
});

describe('stopTestRun', () => {
  it('signals the whole tree, children first; force uses SIGKILL', () => {
    const kill = vi.fn();
    expect(stopTestRun(12, procs, { force: false, kill })).toBe('ok');
    expect(kill.mock.calls.map(([pid]) => pid)).toEqual([15, 14, 13, 12]);
    expect(kill.mock.calls.every(([, sig]) => sig === 'SIGTERM')).toBe(true);
    kill.mockClear();
    stopTestRun(22, procs, { force: true, kill });
    expect(kill.mock.calls).toEqual([[22, 'SIGKILL']]);
  });

  it('refuses anything that is not a running test (editor, claude, servers)', () => {
    const kill = vi.fn();
    for (const pid of [11, 20, 30, 999]) expect(stopTestRun(pid, procs, { force: true, kill })).toBe('not_a_test');
    expect(kill).not.toHaveBeenCalled();
  });

  it('a process that already exited counts as stopped', () => {
    const kill = vi.fn(() => { throw Object.assign(new Error('gone'), { code: 'ESRCH' }); });
    expect(stopTestRun(22, procs, { force: false, kill })).toBe('ok');
  });
});

describe('test routes', () => {
  const sampler = { latest: () => null, history: () => [], on: () => {}, latestProcesses: () => procs } as any;
  it('lists, stops one, refuses non-tests, stops all', async () => {
    const kill = vi.fn();
    const { call } = await startServer({ sampler, testControl: { kill, cwdOf: async () => new Map(), repoOf: () => null } });
    const list = await (await call('GET', '/v1/tests')).json();
    expect(list.runs.map((r: { pid: number }) => r.pid)).toEqual([12, 22]);
    expect((await call('POST', '/v1/tests/22/stop', { force: true })).status).toBe(200);
    expect(kill).toHaveBeenCalledWith(22, 'SIGKILL');
    const bad = await call('POST', '/v1/tests/11/stop', {});
    expect(bad.status).toBe(409);
    expect(await bad.json()).toEqual({ error: 'not_a_test' });
    kill.mockClear();
    const all = await (await call('POST', '/v1/tests/stop-all', { force: false })).json();
    expect(all.stopped).toEqual([12, 22]);
  });
});
