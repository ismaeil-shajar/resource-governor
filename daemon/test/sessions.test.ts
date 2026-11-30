import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { buildSessions, parseCpuTime, parseLsofCwd, SessionScanner, sourceOf } from '../src/sessions.js';
import type { FamilyId, ProcessUsage } from '../src/types.js';

const fx = (n: string) => readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8');
const p = (pid: number, ppid: number, args: string, mb: number, family: FamilyId = 'other'): ProcessUsage =>
  ({ pid, ppid, args, footprintMB: mb, compressedMB: 0, family });
const by = (procs: ProcessUsage[]) => new Map(procs.map((x) => [x.pid, x]));

describe('parsers', () => {
  it('parseLsofCwd skips pids without a path', () => {
    const m = parseLsofCwd(fx('lsof-cwd.txt'));
    expect([...m.entries()]).toEqual([[100, '/Users/u/orca/workspaces/svc/checkout-base'], [200, '/Users/u/projects/svc']]);
  });
  it('parseCpuTime handles m:ss, h:mm:ss and d-hh:mm:ss', () => {
    expect(parseCpuTime(fx('ps-time.txt'))).toEqual(new Map([[100, 24.81], [200, 93784.5], [300, 3723]]));
    expect(parseCpuTime('  5 00:12.25').get(5)).toBe(12.25);
  });
});

describe('sourceOf', () => {
  it('orca, vscode and terminal by ancestry', () => {
    const procs = [
      p(1, 0, '/sbin/launchd', 1),
      p(10, 1, '/Applications/Orca.app/Contents/MacOS/orca-provider-exec --cli', 1),
      p(11, 10, '/Users/u/.local/bin/claude --output-format stream-json', 300, 'claude-cli'),
      p(20, 1, '/Applications/Visual Studio Code.app/Contents/Frameworks/Code Helper (Plugin).app/Contents/MacOS/Code Helper (Plugin)', 1),
      p(21, 20, 'claude --resume x', 300, 'claude-cli'),
      p(30, 1, '-zsh', 1),
      p(31, 30, 'claude', 300, 'claude-cli'),
      p(40, 1, '/Users/u/.vscode/extensions/anthropic.claude-code-2/native-binary/claude', 300, 'claude-vscode'),
    ];
    const m = by(procs);
    expect([11, 21, 31, 40].map((pid) => sourceOf(pid, m))).toEqual(['orca', 'vscode', 'terminal', 'vscode']);
  });
});

describe('buildSessions', () => {
  it('splits memory into self / mcp / jobs / other', () => {
    const procs = [
      p(31, 1, 'claude', 300, 'claude-cli'),
      p(32, 31, 'node apidog-mcp-server', 200, 'mcp'),
      p(33, 31, 'zsh -c pnpm test', 0, 'tests'),
      p(34, 33, 'node jest', 900, 'tests'),
      p(35, 31, 'node something', 50),
    ];
    const [s] = buildSessions(procs, new Map([[31, '/w/svc']]), () => 'svc', new Map(), 0);
    expect(s).toMatchObject({ pid: 31, source: 'terminal', cwd: '/w/svc', repo: 'svc', worktree: null,
      selfMB: 300, mcpMB: 200, jobsMB: 900, otherMB: 50, totalMB: 1450, idleSec: null });
  });
});

describe('SessionScanner', () => {
  const claudes = [p(100, 1, 'claude', 10, 'claude-cli'), p(200, 1, 'claude', 10, 'claude-cli'), p(300, 1, 'claude', 10, 'claude-cli')];

  it('keeps sessions whose lsof line exists even when lsof partly fails', async () => {
    const exec = vi.fn(async (cmd: string) => (cmd === 'lsof' ? fx('lsof-cwd.txt') : cmd === 'ps' ? fx('ps-time.txt') : '/x/.git\n'));
    const sc = new SessionScanner({ exec, now: () => 0 });
    await sc.maybeScan(claudes);
    const cwds = Object.fromEntries(sc.current(claudes).map((s) => [s.pid, s.cwd]));
    expect(cwds).toEqual({ 100: '/Users/u/orca/workspaces/svc/checkout-base', 200: '/Users/u/projects/svc', 300: null });
  });

  it('idle from CPU-time deltas', async () => {
    let t = 0;
    let cpu = '  100 0:10.00\n';
    const exec = vi.fn(async (cmd: string) => (cmd === 'ps' ? cpu : cmd === 'lsof' ? 'p100\nfcwd\nn/w\n' : ''));
    const sc = new SessionScanner({ exec, now: () => t });
    const one = [claudes[0]];
    await sc.maybeScan(one);
    expect(sc.current(one)[0].idleSec).toBeNull();
    t = 30_000; cpu = '  100 0:10.10\n';
    await sc.maybeScan(one);
    expect(sc.current(one)[0].idleSec).toBe(30);
    t = 60_000; cpu = '  100 0:12.00\n';
    await sc.maybeScan(one);
    expect(sc.current(one)[0].idleSec).toBe(0);
  });

  it('concurrent scans run once; repo lookups are cached per cwd', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const exec = vi.fn(async (cmd: string) => {
      if (cmd === 'lsof') { await gate; return 'p100\nfcwd\nn/w\np200\nfcwd\nn/w\n'; }
      return cmd === 'git' ? '/repo/.git\n' : '';
    });
    const sc = new SessionScanner({ exec, now: () => 0 });
    const a = sc.maybeScan(claudes.slice(0, 2));
    const b = sc.maybeScan(claudes.slice(0, 2));
    release();
    await Promise.all([a, b]);
    expect(exec.mock.calls.filter(([c]) => c === 'lsof')).toHaveLength(1);
    expect(exec.mock.calls.filter(([c]) => c === 'git')).toHaveLength(1);
    expect(sc.current(claudes.slice(0, 2)).map((s) => s.repo)).toEqual(['repo', 'repo']);
  });
});
