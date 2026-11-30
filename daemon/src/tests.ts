import { basename } from 'node:path';
import { isClaudeBinary } from './classify.js';
import { sourceOf, type SessionSource } from './sessions.js';
import type { ProcessUsage } from './types.js';

/** A running test command, identified by its top-level test process. */
export interface TestRun {
  pid: number;
  command: string;
  source: SessionSource;
  /** Orca worktree folder name, when started from Orca. */
  worktree: string | null;
  /** The Claude session that started it, if any. */
  claudePid: number | null;
  cwd: string | null;
  repo: string | null;
  /** Whole process tree (pnpm, jest, workers). */
  memoryMB: number;
  processCount: number;
}

export type StopResult = 'ok' | 'not_a_test';
export type KillFn = (pid: number, signal: NodeJS.Signals) => void;

function children(procs: ProcessUsage[]): Map<number, ProcessUsage[]> {
  const kids = new Map<number, ProcessUsage[]>();
  for (const p of procs) kids.set(p.ppid, [...(kids.get(p.ppid) ?? []), p]);
  return kids;
}

/** The tree under `root`, deepest processes first (so children are signalled before parents). */
export function treeDeepestFirst(root: number, procs: ProcessUsage[]): ProcessUsage[] {
  const kids = children(procs);
  const byPid = new Map(procs.map((p) => [p.pid, p]));
  const out: Array<[ProcessUsage, number]> = [];
  const walk = (pid: number, depth: number) => {
    const p = byPid.get(pid);
    if (!p) return;
    out.push([p, depth]);
    for (const k of kids.get(pid) ?? []) walk(k.pid, depth + 1);
  };
  walk(root, 0);
  return out.sort((a, b) => b[1] - a[1]).map(([p]) => p);
}

/** `zsh -c '…'` style wrappers: matched only by their command text, not by what they run. */
const SHELL_WRAPPER = /^(\S*\/)?(zsh|bash|sh|dash|fish)\s+(-\S+\s+)*-c\s/;

/**
 * Top-level `tests` processes (their parent isn't a test process). A shell `-c` wrapper only counts when a
 * real test process runs under it — otherwise any command that merely mentions "pnpm test" would qualify.
 */
function testRoots(procs: ProcessUsage[]): ProcessUsage[] {
  const byPid = new Map(procs.map((p) => [p.pid, p]));
  const kids = children(procs);
  const hasRealTestBelow = (pid: number): boolean =>
    (kids.get(pid) ?? []).some((k) => (k.family === 'tests' && !SHELL_WRAPPER.test(k.args)) || hasRealTestBelow(k.pid));
  return procs.filter((p) => p.family === 'tests' && byPid.get(p.ppid)?.family !== 'tests'
    && (!SHELL_WRAPPER.test(p.args) || hasRealTestBelow(p.pid)))
    .sort((a, b) => a.pid - b.pid);
}

export function findTestRuns(procs: ProcessUsage[], cwd: Map<number, string>, repoOf: (cwd: string) => string | null): TestRun[] {
  const byPid = new Map(procs.map((p) => [p.pid, p]));
  return testRoots(procs).map((root) => {
    const tree = treeDeepestFirst(root.pid, procs);
    let claudePid: number | null = null;
    for (let a = root.ppid, seen = 0; byPid.has(a) && seen < 64; a = byPid.get(a)!.ppid, seen++) {
      const ap = byPid.get(a)!;
      if ((ap.family === 'claude-cli' || ap.family === 'claude-vscode') && isClaudeBinary(ap.args)) { claudePid = a; break; }
    }
    const source = sourceOf(root.pid, byPid);
    const dir = cwd.get(root.pid) ?? null;
    return {
      pid: root.pid, command: root.args, source, claudePid, cwd: dir,
      worktree: source === 'orca' && dir ? basename(dir) : null,
      repo: dir ? repoOf(dir) : null,
      memoryMB: tree.reduce((s, p) => s + p.footprintMB, 0), processCount: tree.length,
    };
  });
}

/** Stop a running test tree. Refuses anything that isn't a top-level test process. */
export function stopTestRun(pid: number, procs: ProcessUsage[], opts: { force: boolean; kill: KillFn }): StopResult {
  if (!testRoots(procs).some((r) => r.pid === pid)) return 'not_a_test';
  const signal: NodeJS.Signals = opts.force ? 'SIGKILL' : 'SIGTERM';
  for (const p of treeDeepestFirst(pid, procs)) {
    try {
      opts.kill(p.pid, signal);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ESRCH') throw err; // already exited → fine
    }
  }
  return 'ok';
}
