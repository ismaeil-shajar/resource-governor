import { chmodSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { normalizeCommand } from './heavy.js';

export interface RunRecord {
  signature: string; cwd: string; startedAt: number; endedAt: number;
  peakMB: number; dockerPeakMB: number; exitCode: number | null;
}
export interface Profile {
  signature: string; p90MB: number; runs: number; lastSeen: number; avgDurationMs: number; pinned: boolean;
  /** Runs started in the last 7 days. */
  runs7d: number;
  /** Newest run's peak + docker. */
  lastPeakMB: number;
  /** % change of the newest 5 runs' mean vs the previous 5; null with < 10 runs. */
  trendPct: number | null;
}

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

function trend(newestFirst: number[]): number | null {
  if (newestFirst.length < 10) return null;
  const prev = mean(newestFirst.slice(5, 10));
  return prev === 0 ? null : Math.round((100 * (mean(newestFirst.slice(0, 5)) - prev)) / prev);
}
export interface Limits {
  paused: boolean; capNormal: number; capPressured: number; safetyMB: number;
  defaultEstimateMB: number; maxWaitSec: number;
}

export const DEFAULT_LIMITS: Limits = {
  paused: false, capNormal: 2, capPressured: 1, safetyMB: 1024, defaultEstimateMB: 2048, maxWaitSec: 540,
};

const DAY = 86_400_000;
const PREDICT_WINDOW = 20;
const RAW_RETENTION_MS = 14 * DAY;
const PROFILE_RETENTION_MS = 30 * DAY;
const LIGHT_MB = 300;

function p90(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil(0.9 * sorted.length) - 1];
}

/** Code keywords that start lines of scripts, never commands. */
const CODE_WORDS = new Set(['const', 'let', 'var', 'import', 'from', 'def', 'return', 'function', 'class', 'EOF', 'timeout', 'nice', 'env']);

/** Names recorded before heredoc bodies and `timeout N` wrappers were skipped: `""") open(p,`, `const log =`, `timeout 590`. */
export function notACommand(signature: string): boolean {
  const cmd = signature.slice(signature.indexOf('::') + 2).trim();
  const first = cmd.split(/\s+/)[0] ?? '';
  return !/^[A-Za-z_.~\/]/.test(first) || CODE_WORDS.has(first) || /[{}()=]/.test(cmd.split(/\s+/).slice(0, 2).join(' '));
}

export class Profiles {
  private readonly db: DatabaseSync;

  constructor(dbPath: string) {
    this.db = new DatabaseSync(dbPath);
    // Stores full command lines, which can contain secrets.
    if (dbPath !== ':memory:') chmodSync(dbPath, 0o600);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS runs (
        id INTEGER PRIMARY KEY, signature TEXT NOT NULL, cwd TEXT, started_at INTEGER, ended_at INTEGER,
        peak_mb REAL, docker_peak_mb REAL, exit_code INTEGER);
      CREATE INDEX IF NOT EXISTS runs_sig ON runs(signature, ended_at);
      CREATE TABLE IF NOT EXISTS pins (signature TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);`);
  }

  recordRun(r: RunRecord): void {
    this.db.prepare(`INSERT INTO runs (signature, cwd, started_at, ended_at, peak_mb, docker_peak_mb, exit_code)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).run(r.signature, r.cwd, r.startedAt, r.endedAt, r.peakMB, r.dockerPeakMB, r.exitCode);
  }

  private recentTotals(signature: string): number[] {
    const rows = this.db.prepare(`SELECT peak_mb + docker_peak_mb AS total FROM runs WHERE signature = ?
      ORDER BY ended_at DESC LIMIT ?`).all(signature, PREDICT_WINDOW) as Array<{ total: number }>;
    return rows.map((r) => r.total);
  }

  predictMB(signature: string): number | null {
    const totals = this.recentTotals(signature);
    return totals.length ? p90(totals) : null;
  }

  /** Mean duration of the signature's recent runs, or null if none. */
  predictDurationMs(signature: string): number | null {
    const row = this.db.prepare(`SELECT AVG(d) AS avg FROM (SELECT ended_at - started_at AS d FROM runs
      WHERE signature = ? ORDER BY ended_at DESC LIMIT ?)`).get(signature, PREDICT_WINDOW) as { avg: number | null };
    return row.avg;
  }

  list(now: number = Date.now()): Profile[] {
    const pins = new Set((this.db.prepare('SELECT signature FROM pins').all() as Array<{ signature: string }>).map((r) => r.signature));
    const rows = this.db.prepare(`SELECT signature, COUNT(*) AS runs, MAX(ended_at) AS lastSeen,
      AVG(ended_at - started_at) AS avgDurationMs FROM runs GROUP BY signature ORDER BY lastSeen DESC`)
      .all() as Array<{ signature: string; runs: number; lastSeen: number; avgDurationMs: number }>;
    const recent = this.db.prepare('SELECT COUNT(*) AS n FROM runs WHERE signature = ? AND started_at >= ?');
    return rows.map((r) => {
      const totals = this.recentTotals(r.signature);
      return {
        signature: r.signature, p90MB: p90(totals), runs: r.runs,
        lastSeen: r.lastSeen, avgDurationMs: r.avgDurationMs, pinned: pins.has(r.signature),
        runs7d: Number((recent.get(r.signature, now - 7 * DAY) as { n: number }).n),
        lastPeakMB: totals[0], trendPct: trend(totals),
      };
    });
  }

  setPinned(signature: string, pinned: boolean): void {
    if (pinned) this.db.prepare('INSERT OR IGNORE INTO pins (signature) VALUES (?)').run(signature);
    else this.db.prepare('DELETE FROM pins WHERE signature = ?').run(signature);
  }

  /** Daily retention: raw runs > 14 d (beyond each signature's newest 20), then old light unpinned profiles. */
  prune(now: number): { runsDeleted: number; profilesDropped: number } {
    // Names recorded under older naming rules: rename to today's name (runs merge), or drop if nothing is left.
    for (const { signature } of this.db.prepare('SELECT DISTINCT signature FROM runs').all() as Array<{ signature: string }>) {
      const at = signature.indexOf('::');
      if (at < 0) continue;
      const cmd = signature.slice(at + 2);
      const renamed = normalizeCommand(cmd);
      if (renamed === cmd) continue;
      const next = `${signature.slice(0, at + 2)}${renamed}`;
      if (renamed.split(' ').length >= 2 && !notACommand(next)) {
        this.db.prepare('UPDATE runs SET signature = ? WHERE signature = ?').run(next, signature);
        this.db.prepare('UPDATE OR IGNORE pins SET signature = ? WHERE signature = ?').run(next, signature);
      } else if (!(this.db.prepare('SELECT 1 FROM pins WHERE signature = ?').get(signature))) {
        // Nothing recognisable is left (`echo "$f $(timeout`, `python3 <<'EOF' @Cron(`): drop it.
        this.db.prepare('DELETE FROM runs WHERE signature = ?').run(signature);
      }
    }
    let runsDeleted = Number(this.db.prepare(`DELETE FROM runs WHERE ended_at < ? AND id NOT IN (
      SELECT id FROM (SELECT id, ROW_NUMBER() OVER (PARTITION BY signature ORDER BY ended_at DESC) AS rn FROM runs)
      WHERE rn <= ?)`).run(now - RAW_RETENTION_MS, PREDICT_WINDOW).changes);
    let profilesDropped = 0;
    for (const p of this.list()) {
      const stale = now - p.lastSeen > PROFILE_RETENTION_MS && p.p90MB < LIGHT_MB;
      if (!p.pinned && (stale || notACommand(p.signature))) {
        runsDeleted += Number(this.db.prepare('DELETE FROM runs WHERE signature = ?').run(p.signature).changes);
        profilesDropped++;
      }
    }
    return { runsDeleted, profilesDropped };
  }

  getLimits(): Limits {
    const row = this.db.prepare("SELECT value FROM settings WHERE key = 'limits'").get() as { value: string } | undefined;
    return { ...DEFAULT_LIMITS, ...(row ? JSON.parse(row.value) : {}) };
  }

  setLimits(patch: Partial<Limits>): Limits {
    const next = { ...this.getLimits(), ...patch };
    this.db.prepare("INSERT INTO settings (key, value) VALUES ('limits', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(JSON.stringify(next));
    return next;
  }

  /** Generic JSON setting (e.g. browser auto-sleep). */
  getSetting<T>(key: string): T | undefined {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
    return row ? (JSON.parse(row.value) as T) : undefined;
  }

  setSetting(key: string, value: unknown): void {
    this.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, JSON.stringify(value));
  }

  close(): void {
    this.db.close();
  }
}
