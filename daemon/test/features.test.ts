import { describe, it, expect } from 'vitest';
import { Features } from '../src/features.js';
import { Profiles } from '../src/profiles.js';
import { startServer } from './helpers.js';

describe('Features', () => {
  it('defaults: browser tabs on, Kiri off, DeskBridge off until the switch-over', () => {
    expect(new Features(new Profiles(':memory:')).get()).toEqual({ deskbridge: false, kiri: false, browserTabs: true, testdb: false });
  });

  it('updates are remembered and notify listeners', () => {
    const profiles = new Profiles(':memory:');
    const f = new Features(profiles);
    const seen: boolean[] = [];
    f.onChange((v) => seen.push(v.deskbridge));
    f.set({ deskbridge: true });
    expect(new Features(profiles).get().deskbridge).toBe(true);
    expect(seen).toEqual([true]);
  });

  it('rejects unknown keys and non-booleans', () => {
    const f = new Features(new Profiles(':memory:'));
    expect(() => f.set({ deskbridge: 'yes' } as never)).toThrow();
    expect(() => f.set({ teleport: true } as never)).toThrow();
  });
});

describe('/v1/features', () => {
  it('GET and PATCH, 400 on bad input', async () => {
    const profiles = new Profiles(':memory:');
    const { call } = await startServer({ features: new Features(profiles) });
    expect(await (await call('GET', '/v1/features')).json()).toEqual({ deskbridge: false, kiri: false, browserTabs: true, testdb: false });
    expect(await (await call('PATCH', '/v1/features', { kiri: true })).json()).toMatchObject({ kiri: true });
    expect((await call('PATCH', '/v1/features', { kiri: 1 })).status).toBe(400);
  });
});
