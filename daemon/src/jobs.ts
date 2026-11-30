import { randomUUID } from 'node:crypto';
import { admit } from './admission.js';
import { signature } from './heavy.js';
import type { Profiles } from './profiles.js';
import type { ProcInfo } from './sampler.js';
import type { Snapshot } from './types.js';

export type JobState = 'queued' | 'admitted' | 'running' | 'reserved' | 'done' | 'cancelled';

export interface Job {
  id: string; session: string; cwd: string; repo: string; command: string; signature: string;
  state: JobState; enqueuedAt: number; admittedAt?: number; startedAt?: number; endedAt?: number;
  pid?: number; predictedMB: number; predictedDurationMs: number | null; peakMB: number; dockerPeakMB: number;
  position?: number; reservedUntil?: number; exitCode?: number | null;
  /** Submission order; waiting jobs are ordered by it (move() rewrites it). */
  seq: number;
  /** Admitted by Run now, bypassing pause, cap and pressure. */
  forced?: boolean;
}

export type JobEventKind =
  | 'queued' | 'admitted' | 'started' | 'finished' | 'reserved' | 'resumed'
  | 'cancelled' | 'expired' | 'run_now' | 'moved';

export interface JobEvent {
  ts: number; jobId: string; kind: JobEventKind; signature: string; repo: string; cwd: string; session: string;
  detail?: { exitCode?: number | null; peakMB?: number; waitedMs?: number; position?: number };
}

export interface ExternalProc { pid: number; args: string; footprintMB: number }

export interface QueueView {
  running: Job[]; waiting: Job[]; externalHeavy: number; external: ExternalProc[]; headroomMB: number; paused: boolean;
}

/** `pid` is the submitting `gov` process; it lets the queue tell a live waiter from a dead one. */
export interface SubmitRequest { session: string; cwd: string; repo: string; command: string; pid?: number }

export class NotAdmittedError extends Error {}

/** An action needed a waiting (queued/reserved) job but the job has moved on. */
export class JobStateError extends Error {
  readonly code = 'not_waiting';
}

/** A detached (queued) job keeps its place this long for a re-run. */
export const RESERVATION_MS = 600_000;
/** An admitted job whose `gov` never reported `started` is dropped after this. */
export const ADMIT_START_TIMEOUT_MS = 120_000;
/** Finished/cancelled jobs leave memory this long after ending. */
export const FINISHED_RETENTION_MS = 3_600_000;

/** pidSince: when the current pid was registered; samples collected before it can't see that pid. */
interface Internal extends Job { dockerBaselineMB: number; pidSince: number }

const isWaiting = (j: Job) => j.state === 'queued' || j.state === 'reserved';

export class JobQueue {
  private readonly profiles: Profiles;
  private readonly now: () => number;
  private readonly idFn: () => string;
  private readonly onEvent?: (e: JobEvent) => void;
  private readonly jobs = new Map<string, Internal>();
  private lastSnap: Snapshot | null = null;
  private externals: ExternalProc[] = [];
  private nextSeq = 1;

  private readonly rules?: () => RegExp[];

  constructor(opts: { profiles: Profiles; now?: () => number; idFn?: () => string; onEvent?: (e: JobEvent) => void; rules?: () => RegExp[] }) {
    this.rules = opts.rules;
    this.profiles = opts.profiles;
    this.now = opts.now ?? Date.now;
    this.idFn = opts.idFn ?? randomUUID;
    this.onEvent = opts.onEvent;
  }

  submit(req: SubmitRequest): Job {
    const now = this.now();
    for (const j of this.jobs.values()) {
      if (j.state === 'reserved' && j.session === req.session && j.cwd === req.cwd && j.command === req.command
        && (j.reservedUntil ?? 0) >= now) {
        j.state = 'queued';
        j.reservedUntil = undefined;
        if (req.pid !== undefined) { j.pid = req.pid; j.pidSince = now; }
        this.emit(j, 'resumed');
        this.runAdmission();
        return this.get(j.id)!;
      }
    }
    const sig = signature(req.command, req.repo, this.rules?.());
    const job: Internal = {
      id: this.idFn(), ...req, signature: sig, state: 'queued', enqueuedAt: now, seq: this.nextSeq++,
      predictedMB: this.profiles.predictMB(sig) ?? this.profiles.getLimits().defaultEstimateMB,
      predictedDurationMs: this.profiles.predictDurationMs(sig),
      peakMB: 0, dockerPeakMB: 0, dockerBaselineMB: 0, pidSince: now,
    };
    this.jobs.set(job.id, job);
    this.emit(job, 'queued');
    this.runAdmission();
    return this.get(job.id)!;
  }

  get(id: string): Job | undefined {
    const j = this.jobs.get(id);
    if (!j) return undefined;
    const { dockerBaselineMB: _omit, pidSince: _since, ...pub } = j;
    const pos = this.waitingOrder().findIndex((w) => w.id === id);
    return { ...pub, position: pos >= 0 ? pos + 1 : undefined };
  }

  started(id: string, pid: number): Job {
    const j = this.must(id);
    if (j.state !== 'admitted') throw new NotAdmittedError(`job ${id} is ${j.state}, not admitted`);
    j.state = 'running';
    j.pid = pid;
    j.startedAt = this.now();
    j.pidSince = j.startedAt;
    j.dockerBaselineMB = this.dockerMB();
    this.emit(j, 'started');
    return this.get(id)!;
  }

  finished(id: string, exitCode: number | null): Job {
    const j = this.must(id);
    if (j.state === 'running') {
      j.endedAt = this.now();
      j.exitCode = exitCode;
      // A run shorter than one sample interval has no measurement; recording 0 would skew predictions.
      if (j.peakMB > 0 || j.dockerPeakMB > 0) this.profiles.recordRun({
        signature: j.signature, cwd: j.cwd, startedAt: j.startedAt ?? j.endedAt, endedAt: j.endedAt,
        peakMB: j.peakMB, dockerPeakMB: j.dockerPeakMB, exitCode,
      });
      this.emit(j, 'finished', { exitCode, peakMB: j.peakMB + j.dockerPeakMB });
    }
    if (j.state !== 'cancelled') j.state = 'done';
    j.endedAt ??= this.now();
    this.runAdmission();
    return this.get(id)!;
  }

  detach(id: string): Job {
    const j = this.must(id);
    if (j.state === 'queued' || j.state === 'admitted') {
      this.reserve(j);
      this.runAdmission();
    }
    return this.get(id)!;
  }

  cancel(id: string): Job {
    const j = this.must(id);
    if (j.state !== 'done' && j.state !== 'cancelled') {
      j.state = 'cancelled';
      j.endedAt = this.now();
      this.emit(j, 'cancelled');
    }
    this.runAdmission();
    return this.get(id)!;
  }

  /** Cancel from the GUI: only a job that is still waiting (a started job keeps running and counting). */
  cancelWaiting(id: string): Job {
    const j = this.must(id);
    if (!isWaiting(j)) throw new JobStateError(`job ${id} is ${j.state}`);
    return this.cancel(id);
  }

  /** Admit a queued job now, bypassing pause, cap and pressure. */
  runNow(id: string): Job {
    const j = this.must(id);
    if (j.state !== 'queued') throw new JobStateError(`job ${id} is ${j.state}`);
    j.forced = true;
    this.emit(j, 'run_now');
    this.markAdmitted(j);
    return this.get(id)!;
  }

  /** Reorder a waiting (queued/reserved) job. */
  move(id: string, to: 'up' | 'down' | 'top'): Job {
    const j = this.must(id);
    if (!isWaiting(j)) throw new JobStateError(`job ${id} is ${j.state}`);
    const order = this.waitingOrder();
    const i = order.indexOf(j);
    const before = j.seq;
    if (to === 'top') {
      if (i > 0) j.seq = order[0].seq - 1;
    } else {
      const other = order[to === 'up' ? i - 1 : i + 1];
      if (other) [j.seq, other.seq] = [other.seq, j.seq];
    }
    if (j.seq !== before) {
      this.emit(j, 'moved', { position: this.waitingOrder().indexOf(j) + 1 });
      this.runAdmission();
    }
    return this.get(id)!;
  }

  onSample(procs: Map<number, ProcInfo>, snap: Snapshot): void {
    this.lastSnap = snap;
    const now = this.now();
    const docker = this.dockerMB();
    for (const j of [...this.jobs.values()]) {
      // A sample collected before the pid registered can't contain it — don't read its absence as death.
      const gone = j.pid !== undefined && !procs.has(j.pid) && snap.ts > j.pidSince;
      if (j.state === 'running' && j.pid !== undefined) {
        if (gone) { this.finished(j.id, null); continue; }
        if (!procs.has(j.pid)) continue;
        j.peakMB = Math.max(j.peakMB, this.treeMB(j.pid, procs));
        j.dockerPeakMB = Math.max(j.dockerPeakMB, docker - j.dockerBaselineMB);
      } else if ((j.state === 'queued' || j.state === 'admitted') && gone) {
        // Its gov died without detaching (e.g. SIGKILL): hold the place for a re-run.
        this.reserve(j);
      } else if (j.state === 'reserved' && (j.reservedUntil ?? 0) < now) {
        this.expire(j);
      } else if (j.state === 'admitted' && now - (j.admittedAt ?? now) > ADMIT_START_TIMEOUT_MS) {
        this.expire(j);
      } else if ((j.state === 'done' || j.state === 'cancelled') && now - (j.endedAt ?? now) > FINISHED_RETENTION_MS) {
        this.jobs.delete(j.id);
      }
    }
    this.externals = this.findExternal(procs);
    this.runAdmission();
  }

  view(): QueueView {
    const active = [...this.jobs.values()].filter((j) => j.state === 'running' || j.state === 'admitted');
    const limits = this.profiles.getLimits();
    const s = this.lastSnap;
    return {
      running: active.map((j) => this.get(j.id)!),
      waiting: this.waitingOrder().map((j) => this.get(j.id)!),
      externalHeavy: this.externals.length,
      external: this.externals,
      headroomMB: s ? s.totalRamMB - s.usedMB - limits.safetyMB : 0,
      paused: limits.paused,
    };
  }

  private emit(j: Internal, kind: JobEventKind, detail?: JobEvent['detail']): void {
    try {
      this.onEvent?.({
        ts: this.now(), jobId: j.id, kind, signature: j.signature, repo: j.repo, cwd: j.cwd, session: j.session,
        ...(detail ? { detail } : {}),
      });
    } catch (err) {
      // History is a side record; a failed write (e.g. disk full) must not break queue state.
      console.error(`job event ${kind} not recorded: ${(err as Error).message}`);
    }
  }

  private reserve(j: Internal): void {
    j.state = 'reserved';
    j.reservedUntil = this.now() + RESERVATION_MS;
    this.emit(j, 'reserved');
  }

  private expire(j: Internal): void {
    j.state = 'cancelled';
    j.endedAt = this.now();
    this.emit(j, 'expired');
  }

  private markAdmitted(j: Internal): void {
    j.state = 'admitted';
    j.admittedAt = this.now();
    this.emit(j, 'admitted', { waitedMs: j.admittedAt - j.enqueuedAt });
  }

  private must(id: string): Internal {
    const j = this.jobs.get(id);
    if (!j) throw new Error(`unknown job ${id}`);
    return j;
  }

  private waitingOrder(): Internal[] {
    return [...this.jobs.values()].filter(isWaiting).sort((a, b) => a.seq - b.seq);
  }

  private dockerMB(): number {
    // Containers run in Docker Desktop's or Kiri's VM; count both engines.
    return (this.lastSnap?.families ?? [])
      .filter((f) => f.family === 'docker' || f.family === 'kiri')
      .reduce((sum, f) => sum + f.footprintMB, 0);
  }

  private children(procs: Map<number, ProcInfo>): Map<number, number[]> {
    const kids = new Map<number, number[]>();
    for (const [pid, p] of procs) {
      const list = kids.get(p.ppid) ?? [];
      list.push(pid);
      kids.set(p.ppid, list);
    }
    return kids;
  }

  private tree(root: number, procs: Map<number, ProcInfo>, kids = this.children(procs)): Set<number> {
    const seen = new Set<number>();
    const stack = [root];
    while (stack.length) {
      const pid = stack.pop()!;
      if (seen.has(pid) || !procs.has(pid)) continue;
      seen.add(pid);
      stack.push(...(kids.get(pid) ?? []));
    }
    return seen;
  }

  private treeMB(root: number, procs: Map<number, ProcInfo>): number {
    let sum = 0;
    for (const pid of this.tree(root, procs)) sum += procs.get(pid)!.footprintMB;
    return sum;
  }

  /** Top-level `tests` processes outside every live job's tree and not launching one (incl. waiting gov processes). */
  private findExternal(procs: Map<number, ProcInfo>): ExternalProc[] {
    const kids = this.children(procs);
    const owned = new Set<number>();
    for (const j of this.jobs.values()) {
      if (j.state === 'done' || j.state === 'cancelled' || j.pid === undefined) continue;
      for (const pid of this.tree(j.pid, procs, kids)) owned.add(pid);
      for (let p = procs.get(j.pid)?.ppid; p !== undefined && procs.has(p); p = procs.get(p)?.ppid) owned.add(p);
    }
    const out: ExternalProc[] = [];
    for (const [pid, p] of procs) {
      if (p.family !== 'tests' || owned.has(pid)) continue;
      if (procs.get(p.ppid)?.family === 'tests') continue;
      out.push({ pid, args: p.args, footprintMB: this.treeMB(pid, procs) });
    }
    return out;
  }

  private runAdmission(): void {
    const snap = this.lastSnap;
    if (!snap) return;
    const active = [...this.jobs.values()].filter((j) => j.state === 'running' || j.state === 'admitted').length;
    const waiting = this.waitingOrder().filter((j) => j.state === 'queued');
    const ids = admit({
      now: this.now(), pressure: snap.pressure, totalRamMB: snap.totalRamMB, usedMB: snap.usedMB,
      runningHeavy: active + this.externals.length, waiting, limits: this.profiles.getLimits(),
    });
    for (const id of ids) this.markAdmitted(this.jobs.get(id)!);
  }
}
