import type { Profiles } from './profiles.js';
import type { ProcessUsage } from './types.js';

export type BrowserId = 'firefox' | 'brave' | 'chrome' | 'safari';

/** A tab as the Governor Tabs add-on reports it. */
export interface ReportedTab {
  id: number; windowId: number; title: string; host: string; container: string | null;
  active: boolean; pinned: boolean; audible: boolean; discarded: boolean; lastAccessed: number;
  /** http(s) icon URL or a small data: image, from the add-on. */
  favIcon?: string | null;
}

export interface BrowserSettings { autoSleepMinutes: number; neverSleep: string[] }
export type TabAction = 'sleep' | 'close' | 'reload' | 'focus';
export const TAB_ACTIONS: TabAction[] = ['sleep', 'close', 'reload', 'focus'];
export interface TabCommand { action: TabAction; tabIds: number[] }
/** @deprecated name kept for callers; any tab command. */
export type SleepCommand = TabCommand;
export interface TabView {
  id: number; windowId: number; title: string; favIcon: string | null;
  active: boolean; pinned: boolean; audible: boolean; discarded: boolean; lastAccessed: number;
}
export interface SiteSummary {
  host: string; container: string | null; tabs: number; awake: number;
  favIcon: string | null;
  /** Tabs of this site, most recently used first. */
  items: TabView[];
}
export interface BrowserView {
  id: BrowserId; name: string; connected: boolean; lastReport: number | null;
  memoryMB: number; processCount: number; tabs: number; awake: number; asleep: number; sites: SiteSummary[];
}

const NAMES: Record<BrowserId, string> = { firefox: 'Firefox', brave: 'Brave', chrome: 'Chrome', safari: 'Safari' };
const STALE_MS = 90_000;
const DEFAULTS: BrowserSettings = { autoSleepMinutes: 5, neverSleep: [] };

export function browserOf(args: string): BrowserId | null {
  if (/Firefox\.app|plugin-container/.test(args)) return 'firefox';
  if (/Brave Browser/.test(args)) return 'brave';
  if (/Google Chrome/.test(args)) return 'chrome';
  if (/Safari\.app/.test(args)) return 'safari';
  return null;
}

/** Tab lists from the browser add-ons, pending sleep commands, and auto-sleep settings. */
export class BrowserHub {
  private readonly profiles: Profiles;
  private readonly now: () => number;
  private readonly reports = new Map<BrowserId, { at: number; tabs: ReportedTab[] }>();
  private readonly pending = new Map<BrowserId, Set<number>>();
  /** Close / reload / focus, in the order asked. */
  private readonly queued = new Map<BrowserId, TabCommand[]>();

  constructor(opts: { profiles: Profiles; now?: () => number }) {
    this.profiles = opts.profiles;
    this.now = opts.now ?? Date.now;
    // Restore the last reports so a service restart doesn't show browsers as disconnected.
    const saved = this.profiles.getSetting<Record<string, { at: number; tabs: ReportedTab[] }>>('browser-reports') ?? {};
    for (const [id, r] of Object.entries(saved)) this.reports.set(id as BrowserId, r);
  }

  settings(): BrowserSettings {
    return { ...DEFAULTS, ...(this.profiles.getSetting<BrowserSettings>('browser') ?? {}) };
  }

  setSettings(patch: Partial<BrowserSettings>): BrowserSettings {
    const next = { ...this.settings(), ...patch };
    if (!Number.isInteger(next.autoSleepMinutes) || next.autoSleepMinutes < 1 || next.autoSleepMinutes > 240) {
      throw new RangeError('autoSleepMinutes');
    }
    if (!Array.isArray(next.neverSleep) || !next.neverSleep.every((h) => typeof h === 'string')) throw new RangeError('neverSleep');
    next.neverSleep = [...new Set(next.neverSleep.map((h) => h.trim().toLowerCase()).filter(Boolean))];
    this.profiles.setSetting('browser', next);
    return next;
  }

  /** Store a browser's tab list; returns commands queued for it and the current settings. */
  report(browser: BrowserId, tabs: ReportedTab[]): { commands: SleepCommand[]; settings: BrowserSettings } {
    this.reports.set(browser, { at: this.now(), tabs });
    // Favicons can be inline images: keep them in memory only, not in every saved report.
    this.profiles.setSetting('browser-reports', Object.fromEntries([...this.reports].map(([id, r]) =>
      [id, { at: r.at, tabs: r.tabs.map(({ favIcon: _f, ...t }) => t) }])));
    return { commands: this.takeCommands(browser), settings: this.settings() };
  }

  /** Commands waiting for a browser (sleep first, then the rest in order); clears them. */
  takeCommands(browser: BrowserId): TabCommand[] {
    const ids = [...(this.pending.get(browser) ?? [])];
    this.pending.delete(browser);
    const rest = this.queued.get(browser) ?? [];
    this.queued.delete(browser);
    return [...(ids.length ? [{ action: 'sleep' as const, tabIds: ids }] : []), ...rest];
  }

  /** Queue an action on specific tabs. Unknown tab ids are dropped; returns how many were queued. */
  requestTabs(browser: BrowserId, action: TabAction, tabIds: number[]): number {
    const known = new Set((this.reports.get(browser)?.tabs ?? []).map((t) => t.id));
    const ids = [...new Set(tabIds)].filter((id) => known.has(id));
    if (!ids.length) return 0;
    if (action === 'sleep') {
      const set = this.pending.get(browser) ?? new Set<number>();
      ids.forEach((id) => set.add(id));
      this.pending.set(browser, set);
    } else {
      this.queued.set(browser, [...(this.queued.get(browser) ?? []), { action, tabIds: action === 'focus' ? [ids[0]] : ids }]);
    }
    return action === 'focus' ? 1 : ids.length;
  }

  /** Queue sleep for every inactive tab, or the tabs of one site (host + container). Returns how many. */
  requestSleep(browser: BrowserId, target: { inactive: true } | { host: string; container?: string | null }): number {
    const tabs = this.reports.get(browser)?.tabs ?? [];
    const never = new Set(this.settings().neverSleep);
    const ids = tabs.filter((t) => !t.active && !t.pinned && !t.audible && !t.discarded
      && ('inactive' in target ? !never.has(t.host) : t.host === target.host && t.container === (target.container ?? null)))
      .map((t) => t.id);
    const set = this.pending.get(browser) ?? new Set<number>();
    ids.forEach((id) => set.add(id));
    this.pending.set(browser, set);
    return ids.length;
  }

  view(processes: ProcessUsage[]): { browsers: BrowserView[]; settings: BrowserSettings } {
    const mem = new Map<BrowserId, { mb: number; n: number }>();
    for (const p of processes) {
      const b = browserOf(p.args);
      if (!b) continue;
      const m = mem.get(b) ?? { mb: 0, n: 0 };
      m.mb += p.footprintMB; m.n++;
      mem.set(b, m);
    }
    const ids = new Set<BrowserId>([...mem.keys(), ...this.reports.keys()]);
    const browsers = [...ids].map((id): BrowserView => {
      const r = this.reports.get(id);
      const connected = !!r && this.now() - r.at <= STALE_MS;
      const tabs = connected ? r!.tabs : [];
      const sites = new Map<string, SiteSummary>();
      for (const t of tabs) {
        const key = `${t.host}\u0000${t.container ?? ''}`;
        const s = sites.get(key) ?? { host: t.host, container: t.container, tabs: 0, awake: 0, favIcon: null, items: [] };
        s.tabs++; if (!t.discarded) s.awake++;
        s.favIcon ??= t.favIcon ?? null;
        s.items.push({ id: t.id, windowId: t.windowId, title: t.title, favIcon: t.favIcon ?? null, active: t.active,
          pinned: t.pinned, audible: t.audible, discarded: t.discarded, lastAccessed: t.lastAccessed });
        sites.set(key, s);
      }
      const awake = tabs.filter((t) => !t.discarded).length;
      return {
        id, name: NAMES[id], connected, lastReport: r?.at ?? null,
        memoryMB: mem.get(id)?.mb ?? 0, processCount: mem.get(id)?.n ?? 0,
        tabs: tabs.length, awake, asleep: tabs.length - awake,
        sites: [...sites.values()].map((x) => ({ ...x, items: x.items.sort((a, b) => b.lastAccessed - a.lastAccessed) }))
          .sort((a, b) => b.awake - a.awake || b.tabs - a.tabs),
      };
    })
      // A leftover helper (e.g. Safari's launch agent) with no add-on isn't worth a row.
      .filter((b) => b.lastReport !== null || b.memoryMB >= 50)
      .sort((a, b) => b.memoryMB - a.memoryMB);
    return { browsers, settings: this.settings() };
  }
}
