import { DatabaseSync } from 'node:sqlite';
import type { JobEvent } from './jobs.js';
import type { Pressure, Snapshot } from './types.js';

export interface MinutePoint { ts: number; pressure: Pressure; usedMB: number; swapUsedMB: number }

const MINUTE = 60_000;
const DAY = 86_400_000;
const POINT_RETENTION_MS = 7 * DAY;
const EVENT_RETENTION_MS = 14 * DAY;
const RANK: Record<Pressure, number> = { normal: 0, warn: 1, critical: 2 };

/** Per-minute pressure timeline and the job event log, in governor.db. */
export class History {
  private readonly db: DatabaseSync;
  private readonly now: () => number;
  private open: MinutePoint | null = null;

  constructor(dbPath: string, opts: { now?: () => number } = {}) {
    this.now = opts.now ?? Date.now;
    this.db = new DatabaseSync(dbPath);
    if (dbPath !== ':memory:') this.db.exec('PRAGMA journal_mode=WAL');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS pressure_minutes (ts INTEGER PRIMARY KEY, pressure TEXT, used_mb REAL, swap_mb REAL);
      CREATE TABLE IF NOT EXISTS job_events (id INTEGER PRIMARY KEY, ts INTEGER, job_id TEXT, kind TEXT,
        signature TEXT, repo TEXT, cwd TEXT, session TEXT, detail TEXT);
      CREATE INDEX IF NOT EXISTS job_events_ts ON job_events(ts);`);
  }

  addSample(s: Snapshot): void {
    const minute = Math.floor(s.ts / MINUTE) * MINUTE;
    if (this.open && this.open.ts !== minute) this.flush();
    if (!this.open) {
      this.open = { ts: minute, pressure: s.pressure, usedMB: s.usedMB, swapUsedMB: s.swapUsedMB };
      return;
    }
    if (RANK[s.pressure] > RANK[this.open.pressure]) this.open.pressure = s.pressure;
    this.open.usedMB = Math.max(this.open.usedMB, s.usedMB);
    this.open.swapUsedMB = Math.max(this.open.swapUsedMB, s.swapUsedMB);
  }

  flush(): void {
    const p = this.open;
    if (!p) return;
    this.db.prepare('INSERT OR REPLACE INTO pressure_minutes (ts, pressure, used_mb, swap_mb) VALUES (?, ?, ?, ?)')
      .run(p.ts, p.pressure, p.usedMB, p.swapUsedMB);
    this.open = null;
  }

  recordJobEvent(e: JobEvent): void {
    this.db.prepare(`INSERT INTO job_events (ts, job_id, kind, signature, repo, cwd, session, detail)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(e.ts, e.jobId, e.kind, e.signature, e.repo, e.cwd, e.session, e.detail ? JSON.stringify(e.detail) : null);
  }

  timeline(sinceMs: number): MinutePoint[] {
    const rows = this.db.prepare('SELECT ts, pressure, used_mb, swap_mb FROM pressure_minutes WHERE ts >= ? ORDER BY ts')
      .all(sinceMs) as Array<{ ts: number; pressure: Pressure; used_mb: number; swap_mb: number }>;
    const out = rows.map((r) => ({ ts: r.ts, pressure: r.pressure, usedMB: r.used_mb, swapUsedMB: r.swap_mb }));
    if (this.open && this.open.ts >= sinceMs) out.push({ ...this.open });
    return out;
  }

  jobEvents(sinceMs: number, limit: number): JobEvent[] {
    const rows = this.db.prepare(`SELECT ts, job_id, kind, signature, repo, cwd, session, detail FROM job_events
      WHERE ts >= ? ORDER BY ts DESC, id DESC LIMIT ?`).all(sinceMs, limit) as Array<Record<string, string | number | null>>;
    return rows.map((r) => ({
      ts: r.ts as number, jobId: r.job_id as string, kind: r.kind as JobEvent['kind'], signature: r.signature as string,
      repo: r.repo as string, cwd: r.cwd as string, session: r.session as string,
      ...(r.detail ? { detail: JSON.parse(r.detail as string) } : {}),
    }));
  }

  prune(now: number): { pointsDeleted: number; eventsDeleted: number } {
    return {
      pointsDeleted: Number(this.db.prepare('DELETE FROM pressure_minutes WHERE ts < ?').run(now - POINT_RETENTION_MS).changes),
      eventsDeleted: Number(this.db.prepare('DELETE FROM job_events WHERE ts < ?').run(now - EVENT_RETENTION_MS).changes),
    };
  }

  /** Clock used by routes for "last N hours". */
  clock(): number {
    return this.now();
  }

  close(): void {
    this.flush();
    this.db.close();
  }
}
