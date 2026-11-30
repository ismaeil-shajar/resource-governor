import { basename, dirname } from 'node:path';
import { isClaudeBinary } from './classify.js';
import type { ProcessUsage } from './types.js';

export type SessionSource = 'orca' | 'vscode' | 'terminal';

export interface Session {
  pid: number; source: SessionSource; cwd: string | null; repo: string | null; worktree: string | null;
  selfMB: number; mcpMB: number; jobsMB: number; otherMB: number; totalMB: number; idleSec: number | null;
}

/** Resolves stdout even on a non-zero exit when there is stdout (lsof exits 1 if any pid vanished). */
export type ExecLoose = (cmd: string, args: string[]) => Promise<string>;

/** `lsof -a -d cwd -Fn -p …` → pid → cwd. */
export function parseLsofCwd(raw: string): Map<number, string> {
  const out = new Map<number, string>();
  let pid: number | null = null;
  for (const line of raw.split('\n')) {
    if (line.startsWith('p')) pid = parseInt(line.slice(1), 10);
    else if (line.startsWith('n') && pid !== null) out.set(pid, line.slice(1));
  }
  return out;
}

/** `ps -o pid=,time= -p …` → pid → CPU seconds. Time is [[dd-]hh:]mm:ss.ss. */
export function parseCpuTime(raw: string): Map<number, number> {
  const out = new Map<number, number>();
  for (const line of raw.split('\n')) {
    const m = /^\s*(\d+)\s+(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)\s*$/.exec(line);
    if (!m) continue;
    const [, pid, d, h, min, sec] = m;
    out.set(parseInt(pid, 10), (Number(d ?? 0) * 24 + Number(h ?? 0)) * 3600 + Number(min) * 60 + Number(sec));
  }
  return out;
}

export function sourceOf(pid: number, byPid: Map<number, ProcessUsage>): SessionSource {
  if (byPid.get(pid)?.family === 'claude-vscode') return 'vscode';
  const seen = new Set<number>();
  for (let p = byPid.get(pid)?.ppid; p !== undefined && !seen.has(p); p = byPid.get(p)?.ppid) {
    seen.add(p);
    const args = byPid.get(p)?.args ?? '';
    if (/Orca\.app|orca-provider-exec/.test(args)) return 'orca';
    if (/Visual Studio Code\.app|Code Helper/.test(args)) return 'vscode';
  }
  return 'terminal';
}

const isSession = (p: ProcessUsage) =>
  (p.family === 'claude-cli' || p.family === 'claude-vscode') && isClaudeBinary(p.args);

export function buildSessions(
  procs: ProcessUsage[], cwd: Map<number, string>, repoOf: (cwd: string) => string | null,
  activity: Map<number, { lastActiveAt: number; observations: number }>, now: number,
): Session[] {
  const byPid = new Map(procs.map((p) => [p.pid, p]));
  const kids = new Map<number, ProcessUsage[]>();
  for (const p of procs) kids.set(p.ppid, [...(kids.get(p.ppid) ?? []), p]);

  return procs.filter(isSession).map((s) => {
    let mcpMB = 0, jobsMB = 0, otherMB = 0;
    const stack = [...(kids.get(s.pid) ?? [])];
    while (stack.length) {
      const c = stack.pop()!;
      if (c.family === 'mcp') mcpMB += c.footprintMB;
      else if (c.family === 'tests' || c.family === 'docker') jobsMB += c.footprintMB;
      else otherMB += c.footprintMB;
      stack.push(...(kids.get(c.pid) ?? []));
    }
    const source = sourceOf(s.pid, byPid);
    const dir = cwd.get(s.pid) ?? null;
    const act = activity.get(s.pid);
    return {
      pid: s.pid, source, cwd: dir, repo: dir ? repoOf(dir) : null,
      worktree: source === 'orca' && dir ? basename(dir) : null,
      selfMB: s.footprintMB, mcpMB, jobsMB, otherMB, totalMB: s.footprintMB + mcpMB + jobsMB + otherMB,
      idleSec: act && act.observations > 1 ? Math.round((now - act.lastActiveAt) / 1000) : null,
    };
  }).sort((a, b) => b.totalMB - a.totalMB);
}

/** Periodic cwd + CPU-time scan of Claude sessions (one lsof + one ps call per scan). */
export class SessionScanner {
  private readonly exec: ExecLoose;
  private readonly now: () => number;
  private readonly intervalMs: number;
  private readonly activeCpuSec: number;
  private cwd = new Map<number, string>();
  private readonly cpu = new Map<number, number>();
  private readonly activity = new Map<number, { lastActiveAt: number; observations: number }>();
  private readonly repos = new Map<string, string | null>();
  private scanning = false;
  private lastScan: number | null = null;

  constructor(opts: { exec: ExecLoose; now?: () => number; intervalMs?: number; activeCpuSec?: number }) {
    this.exec = opts.exec;
    this.now = opts.now ?? Date.now;
    this.intervalMs = opts.intervalMs ?? 30_000;
    this.activeCpuSec = opts.activeCpuSec ?? 0.5;
  }

  async maybeScan(procs: ProcessUsage[]): Promise<void> {
    const now = this.now();
    if (this.scanning || (this.lastScan !== null && now - this.lastScan < this.intervalMs)) return;
    this.scanning = true;
    try {
      const pids = procs.filter(isSession).map((p) => p.pid);
      if (!pids.length) { this.cwd = new Map(); return; }
      const csv = pids.join(',');
      const [lsof, ps] = await Promise.all([
        this.exec('lsof', ['-a', '-d', 'cwd', '-Fn', '-p', csv]).catch(() => ''),
        this.exec('ps', ['-o', 'pid=,time=', '-p', csv]).catch(() => ''),
      ]);
      this.cwd = parseLsofCwd(lsof);
      for (const [pid, sec] of parseCpuTime(ps)) {
        const prev = this.cpu.get(pid);
        const act = this.activity.get(pid);
        if (prev === undefined || !act) this.activity.set(pid, { lastActiveAt: now, observations: 1 });
        else {
          act.observations++;
          if (sec - prev >= this.activeCpuSec) act.lastActiveAt = now;
        }
        this.cpu.set(pid, sec);
      }
      for (const pid of [...this.cpu.keys()]) if (!pids.includes(pid)) { this.cpu.delete(pid); this.activity.delete(pid); }
      for (const dir of new Set(this.cwd.values())) if (!this.repos.has(dir)) this.repos.set(dir, await this.lookupRepo(dir));
      this.lastScan = now;
    } finally {
      this.scanning = false;
    }
  }

  current(procs: ProcessUsage[]): Session[] {
    return buildSessions(procs, this.cwd, (d) => this.repos.get(d) ?? null, this.activity, this.now());
  }

  lastScanAt(): number | null {
    return this.lastScan;
  }

  private async lookupRepo(dir: string): Promise<string | null> {
    const out = (await this.exec('git', ['-C', dir, 'rev-parse', '--path-format=absolute', '--git-common-dir']).catch(() => '')).trim();
    return out ? basename(dirname(out)) : null;
  }
}
