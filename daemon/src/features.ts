import type { Profiles } from './profiles.js';

/** Optional parts of Governor the owner can switch on or off. */
export interface FeatureFlags {
  /** Governor runs the Mac side of DeskBridge (off until the switch-over from the old Python agent). */
  deskbridge: boolean;
  /** Show Kiri next to Docker Desktop in the container engines card. */
  kiri: boolean;
  /** Browser tab reports and sleep from the Governor Tabs add-on. */
  browserTabs: boolean;
  /** e2e runs use leased databases on Governor's shared Postgres/Redis instead of starting containers. */
  testdb: boolean;
}

const DEFAULTS: FeatureFlags = { deskbridge: false, kiri: false, browserTabs: true, testdb: false };
const KEYS = Object.keys(DEFAULTS) as Array<keyof FeatureFlags>;

export class Features {
  private readonly listeners: Array<(f: FeatureFlags) => void> = [];

  constructor(private readonly profiles: Profiles) {}

  get(): FeatureFlags {
    return { ...DEFAULTS, ...(this.profiles.getSetting<Partial<FeatureFlags>>('features') ?? {}) };
  }

  set(patch: Partial<FeatureFlags>): FeatureFlags {
    for (const [k, v] of Object.entries(patch)) {
      if (!KEYS.includes(k as keyof FeatureFlags) || typeof v !== 'boolean') throw new RangeError(k);
    }
    const next = { ...this.get(), ...patch };
    this.profiles.setSetting('features', next);
    for (const l of this.listeners) l(next);
    return next;
  }

  onChange(fn: (f: FeatureFlags) => void): void {
    this.listeners.push(fn);
  }
}
