/**
 * Claude Code usage, from the two documented routes:
 *  - the status line command (`gov statusline`) forwards the JSON Claude Code gives it: context window %, cost,
 *    model, and the account's 5-hour / 7-day rate-limit use (Pro/Max only, after the first API response);
 *  - plugin hooks (`claude-event`) report SessionStart/End, SubagentStart/Stop and Pre/PostCompact, which give a
 *    best-effort count of running subagents per session (no stop event arrives if a session is killed).
 * Transcripts are not parsed: their format is internal to Claude Code.
 */

export interface RateWindow { usedPct: number; resetsAt: number | null }
export interface Limits { fiveHour: RateWindow | null; sevenDay: RateWindow | null; updatedAt: number | null }

export type SuggestionLevel = 'info' | 'warn' | 'urgent';
export interface Suggestion { level: SuggestionLevel; text: string }

export interface ClaudeSessionUsage {
  sessionId: string;
  /** The Claude process, resolved by the reporter from its ancestry. */
  pid: number | null;
  cwd: string | null;
  model: string | null;
  contextPct: number | null;
  contextSize: number | null;
  costUsd: number | null;
  linesAdded: number;
  linesRemoved: number;
  agents: Array<{ id: string; type: string; startedAt: number }>;
  compactions: number;
  lastCompactAt: number | null;
  updatedAt: number;
  suggestion: Suggestion | null;
}

export interface UsageView { limits: Limits; sessions: ClaudeSessionUsage[]; suggestions: Suggestion[] }

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {});
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const strOr = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

const CTX_WARN = 70;
const CTX_URGENT = 85;
const LIMIT_WARN = 80;
const LIMIT_URGENT = 95;
const AGENT_STALE_MS = 60 * 60_000;
const SESSION_STALE_MS = 6 * 3600_000;

function rateWindow(v: unknown): RateWindow | null {
  const o = obj(v);
  const used = num(o.used_percentage);
  if (used === null) return null;
  const resets = num(o.resets_at);
  return { usedPct: used, resetsAt: resets === null ? null : resets * 1000 };
}

export function sessionSuggestion(s: Pick<ClaudeSessionUsage, 'contextPct' | 'agents'>, limits: Limits): Suggestion | null {
  const ctx = s.contextPct;
  if (ctx !== null && ctx >= CTX_URGENT) return { level: 'urgent', text: `Context ${Math.round(ctx)}% — run /compact now, auto-compact is close` };
  if (ctx !== null && ctx >= CTX_WARN) return { level: 'warn', text: `Context ${Math.round(ctx)}% — /compact at the next stopping point` };
  const five = limits.fiveHour?.usedPct ?? 0;
  if (five >= LIMIT_WARN && s.agents.length >= 3) {
    return { level: 'warn', text: `${s.agents.length} agents running while the 5-hour limit is at ${Math.round(five)}%` };
  }
  return null;
}

function until(at: number | null, now: number): string {
  if (at === null) return '';
  const min = Math.max(0, Math.round((at - now) / 60_000));
  return min >= 120 ? ` — resets in ${Math.round(min / 60)} h` : ` — resets in ${min} min`;
}

export function accountSuggestions(limits: Limits, now: number): Suggestion[] {
  const out: Suggestion[] = [];
  for (const [label, w] of [['5-hour', limits.fiveHour], ['Weekly', limits.sevenDay]] as const) {
    if (!w || (w.resetsAt !== null && w.resetsAt < now)) continue;
    if (w.usedPct >= LIMIT_URGENT) out.push({ level: 'urgent', text: `${label} limit ${Math.round(w.usedPct)}%${until(w.resetsAt, now)}. Pause background agents.` });
    else if (w.usedPct >= LIMIT_WARN) out.push({ level: 'warn', text: `${label} limit ${Math.round(w.usedPct)}%${until(w.resetsAt, now)}. Prefer smaller models and fewer parallel agents.` });
  }
  return out;
}

export class ClaudeUsage {
  private readonly sessions = new Map<string, ClaudeSessionUsage>();
  private limits: Limits;
  private readonly now: () => number;
  private readonly save: (l: Limits) => void;

  private readonly saveSessions: (s: ClaudeSessionUsage[]) => void;
  private lastSessionSave = 0;

  constructor(opts: {
    now?: () => number; load?: () => Limits | undefined; save?: (l: Limits) => void;
    /** Per-session usage kept across daemon restarts (saved at most every 30 s). */
    loadSessions?: () => ClaudeSessionUsage[] | undefined; saveSessions?: (s: ClaudeSessionUsage[]) => void;
  } = {}) {
    this.now = opts.now ?? Date.now;
    this.limits = opts.load?.() ?? { fiveHour: null, sevenDay: null, updatedAt: null };
    this.save = opts.save ?? (() => {});
    this.saveSessions = opts.saveSessions ?? (() => {});
    for (const s of opts.loadSessions?.() ?? []) if (s?.sessionId) this.sessions.set(s.sessionId, s);
  }

  private persist(force = false): void {
    if (!force && this.now() - this.lastSessionSave < 30_000) return;
    this.lastSessionSave = this.now();
    this.saveSessions([...this.sessions.values()]);
  }

  private session(id: string): ClaudeSessionUsage {
    let s = this.sessions.get(id);
    if (!s) {
      s = { sessionId: id, pid: null, cwd: null, model: null, contextPct: null, contextSize: null, costUsd: null,
        linesAdded: 0, linesRemoved: 0, agents: [], compactions: 0, lastCompactAt: null, updatedAt: this.now(), suggestion: null };
      this.sessions.set(id, s);
    }
    return s;
  }

  /** Status line JSON from Claude Code. Returns false when it has no session id. */
  status(payload: Obj, pid: number | null): boolean {
    const id = strOr(payload.session_id);
    if (!id) return false;
    const s = this.session(id);
    const ctx = obj(payload.context_window);
    const cost = obj(payload.cost);
    s.pid = pid ?? s.pid;
    s.cwd = strOr(obj(payload.workspace).current_dir) ?? strOr(payload.cwd) ?? s.cwd;
    s.model = strOr(obj(payload.model).display_name) ?? strOr(obj(payload.model).id) ?? s.model;
    const pct = num(ctx.used_percentage);
    // After /compact Claude Code briefly reports no current usage; keep null rather than a stale number.
    s.contextPct = pct;
    s.contextSize = num(ctx.context_window_size) ?? s.contextSize;
    s.costUsd = num(cost.total_cost_usd) ?? s.costUsd;
    s.linesAdded = num(cost.total_lines_added) ?? s.linesAdded;
    s.linesRemoved = num(cost.total_lines_removed) ?? s.linesRemoved;
    s.updatedAt = this.now();
    const rl = obj(payload.rate_limits);
    const five = rateWindow(rl.five_hour);
    const seven = rateWindow(rl.seven_day);
    if (five || seven) {
      const next = { fiveHour: five ?? this.limits.fiveHour, sevenDay: seven ?? this.limits.sevenDay, updatedAt: this.now() };
      const changed = JSON.stringify([next.fiveHour, next.sevenDay]) !== JSON.stringify([this.limits.fiveHour, this.limits.sevenDay]);
      this.limits = next;
      if (changed) this.save(next);
    }
    this.persist();
    return true;
  }

  /** Hook event from the plugin. */
  event(payload: Obj, pid: number | null): boolean {
    const id = strOr(payload.session_id);
    const name = strOr(payload.hook_event_name);
    if (!id || !name) return false;
    if (name === 'SessionEnd') { this.sessions.delete(id); this.persist(true); return true; }
    const s = this.session(id);
    s.pid = pid ?? s.pid;
    s.cwd = strOr(payload.cwd) ?? s.cwd;
    s.updatedAt = this.now();
    const agentId = strOr(payload.agent_id);
    if (name === 'SubagentStart' && agentId && !s.agents.some((a) => a.id === agentId)) {
      s.agents.push({ id: agentId, type: strOr(payload.agent_type) ?? 'agent', startedAt: this.now() });
    } else if (name === 'SubagentStop' && agentId) {
      s.agents = s.agents.filter((a) => a.id !== agentId);
    } else if (name === 'PostCompact' || (name === 'SessionStart' && payload.source === 'compact')) {
      if (s.lastCompactAt === null || this.now() - s.lastCompactAt > 5000) s.compactions++;
      s.lastCompactAt = this.now();
      s.contextPct = null;
    } else if (name === 'SessionStart' && (payload.source === 'clear' || payload.source === 'startup')) {
      s.agents = [];
      s.contextPct = null;
    }
    this.persist(name !== 'PostCompact' && name !== 'SessionStart');
    return true;
  }

  /** Current view. `alive` drops sessions whose Claude process has exited. */
  view(alive?: (pid: number) => boolean): UsageView {
    const now = this.now();
    for (const [id, s] of this.sessions) {
      if (now - s.updatedAt > SESSION_STALE_MS || (alive && s.pid !== null && !alive(s.pid))) { this.sessions.delete(id); continue; }
      s.agents = s.agents.filter((a) => now - a.startedAt < AGENT_STALE_MS);
      s.suggestion = sessionSuggestion(s, this.limits);
    }
    const sessions = [...this.sessions.values()].sort((a, b) => (b.contextPct ?? -1) - (a.contextPct ?? -1));
    return { limits: this.limits, sessions, suggestions: accountSuggestions(this.limits, now) };
  }
}

/** One compact status line: "Opus 5.5 · ctx 42% · 5h 31% · 7d 12%". */
export function statusLineText(payload: Obj): string {
  const model = strOr(obj(payload.model).display_name) ?? 'Claude';
  const ctx = num(obj(payload.context_window).used_percentage);
  const rl = obj(payload.rate_limits);
  const five = rateWindow(rl.five_hour);
  const seven = rateWindow(rl.seven_day);
  const parts = [model];
  if (ctx !== null) parts.push(`ctx ${Math.round(ctx)}%${ctx >= CTX_URGENT ? ' — /compact' : ''}`);
  if (five) parts.push(`5h ${Math.round(five.usedPct)}%`);
  if (seven) parts.push(`7d ${Math.round(seven.usedPct)}%`);
  return parts.join(' · ');
}
