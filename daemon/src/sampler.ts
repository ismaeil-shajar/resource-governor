import { classify, isClaudeBinary } from './classify.js';
import { parsePressureLevel, parsePs, parseSwapUsage, parseTop, parseVmStat } from './parse.js';
import { FAMILY_IDS, type FamilyId, type FamilyUsage, type HistoryPoint, type Pressure, type ProcessUsage, type Snapshot } from './types.js';

const TOP_N = 25;

export interface SnapshotInput {
  ts: number;
  totalRamMB: number;
  pressure: Pressure;
  swap: { totalMB: number; usedMB: number };
  vm: { freeMB: number; compressorMB: number; usedMB: number };
  top: ReturnType<typeof parseTop>;
  ps: ReturnType<typeof parsePs>;
}

/** Every process present in both `top` and `ps`, largest footprint first. */
export function buildProcessList(top: SnapshotInput['top'], ps: SnapshotInput['ps']): ProcessUsage[] {
  const procs: ProcessUsage[] = [];
  for (const [pid, mem] of top) {
    const info = ps.get(pid);
    if (!info) continue;
    procs.push({ pid, ppid: info.ppid, ...mem, args: info.args, family: classify(info.args) });
  }
  // The Apple Virtualization VM process can't be traced to its engine by parent; while Kiri runs it is Kiri's
  // (Docker Desktop's own VM lives inside com.docker.backend).
  if (procs.some((p) => p.family === 'kiri')) {
    for (const p of procs) if (p.family === 'docker' && /Virtualization\.framework/.test(p.args)) p.family = 'kiri';
  }
  return procs.sort((a, b) => b.footprintMB - a.footprintMB);
}

export function buildSnapshot(input: SnapshotInput, procs = buildProcessList(input.top, input.ps)): Snapshot {

  const byFamily = new Map<string, FamilyUsage>(
    FAMILY_IDS.map((family) => [family, { family, processCount: 0, footprintMB: 0 }]),
  );
  let claudeSessions = 0;
  for (const p of procs) {
    const f = byFamily.get(p.family)!;
    f.processCount++;
    f.footprintMB += p.footprintMB;
    if ((p.family === 'claude-cli' || p.family === 'claude-vscode') && isClaudeBinary(p.args)) claudeSessions++;
  }

  return {
    ts: input.ts,
    totalRamMB: input.totalRamMB,
    pressure: input.pressure,
    swapUsedMB: input.swap.usedMB,
    swapTotalMB: input.swap.totalMB,
    freeMB: input.vm.freeMB,
    compressorMB: input.vm.compressorMB,
    usedMB: input.vm.usedMB,
    families: [...byFamily.values()].sort((a, b) => b.footprintMB - a.footprintMB),
    top: procs.slice(0, TOP_N),
    claudeSessions,
  };
}

export interface ProcInfo { ppid: number; footprintMB: number; family: FamilyId; args: string }

/** Full process map (every pid in both lists) for job tracking. */
export function buildProcs(top: SnapshotInput['top'], ps: SnapshotInput['ps']): Map<number, ProcInfo> {
  const out = new Map<number, ProcInfo>();
  for (const [pid, mem] of top) {
    const info = ps.get(pid);
    if (info) out.set(pid, { ppid: info.ppid, footprintMB: mem.footprintMB, family: classify(info.args), args: info.args });
  }
  return out;
}

export type Exec = (cmd: string, args: string[]) => Promise<string>;

type Listener = (s: Snapshot) => void;
type ProcsListener = (procs: Map<number, ProcInfo>, s: Snapshot) => void;

export class Sampler {
  private readonly exec: Exec;
  private readonly intervalMs: number;
  private readonly historySize: number;
  private readonly now: () => number;
  /** Compact points only — full snapshots carry ~20 KB of process args each. */
  private readonly buf: HistoryPoint[] = [];
  private last: Snapshot | null = null;
  private lastProcesses: ProcessUsage[] = [];
  private readonly listeners: Listener[] = [];
  private readonly procsListeners: ProcsListener[] = [];
  private running = false;
  private timer: NodeJS.Timeout | null = null;

  constructor(opts: { exec: Exec; intervalMs?: number; historySize?: number; now?: () => number }) {
    this.exec = opts.exec;
    this.intervalMs = opts.intervalMs ?? 5000;
    this.historySize = opts.historySize ?? 720;
    this.now = opts.now ?? Date.now;
  }

  start(): void {
    if (this.timer) return;
    void this.tick();
    this.timer = setInterval(() => void this.tick(), this.intervalMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Returns null when a tick is already in flight or sampling failed. */
  async tick(): Promise<Snapshot | null> {
    if (this.running) return null;
    this.running = true;
    const collectedAt = this.now();
    try {
      const [mem, level, swap, vm, top, ps] = await Promise.all([
        this.exec('sysctl', ['-n', 'hw.memsize']),
        this.exec('sysctl', ['-n', 'kern.memorystatus_vm_pressure_level']),
        this.exec('sysctl', ['-n', 'vm.swapusage']),
        this.exec('vm_stat', []),
        this.exec('top', ['-l', '1', '-stats', 'pid,mem,cmprs', '-n', '2000']),
        this.exec('ps', ['-axo', 'pid=,ppid=,args=']),
      ]);
      const topMap = parseTop(top);
      const psMap = parsePs(ps);
      const list = buildProcessList(topMap, psMap);
      const snap = buildSnapshot({
        ts: collectedAt,
        totalRamMB: parseInt(mem.trim(), 10) / 1048576,
        pressure: parsePressureLevel(level),
        swap: parseSwapUsage(swap),
        vm: parseVmStat(vm),
        top: topMap,
        ps: psMap,
      }, list);
      this.lastProcesses = list;
      this.last = snap;
      this.buf.push({ ts: snap.ts, pressure: snap.pressure, usedMB: snap.usedMB, swapUsedMB: snap.swapUsedMB });
      if (this.buf.length > this.historySize) this.buf.splice(0, this.buf.length - this.historySize);
      for (const l of this.listeners) l(snap);
      if (this.procsListeners.length) {
        const procs = buildProcs(topMap, psMap);
        for (const l of this.procsListeners) l(procs, snap);
      }
      return snap;
    } catch (err) {
      console.error(`sample failed: ${(err as Error).message}`);
      return null;
    } finally {
      this.running = false;
    }
  }

  latestProcesses(): ProcessUsage[] {
    return this.lastProcesses;
  }

  latest(): Snapshot | null {
    return this.last;
  }

  history(minutes: number): HistoryPoint[] {
    const cutoff = this.now() - minutes * 60_000;
    return this.buf.filter((s) => s.ts >= cutoff);
  }

  on(event: 'snapshot', fn: Listener): void;
  on(event: 'procs', fn: ProcsListener): void;
  on(event: 'snapshot' | 'procs', fn: Listener | ProcsListener): void {
    if (event === 'procs') this.procsListeners.push(fn as ProcsListener);
    else this.listeners.push(fn as Listener);
  }
}
