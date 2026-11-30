import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { Sampler, type Exec } from '../src/sampler.js';
import type { Snapshot } from '../src/types.js';

const fx = (n: string) => readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8');
const OUT: Record<string, string> = {
  'hw.memsize': '19327352832',
  'kern.memorystatus_vm_pressure_level': '2',
  'vm.swapusage': 'total = 2048.00M  used = 1024.00M  free = 1024.00M  (encrypted)',
  vm_stat: fx('vm_stat.txt'),
  top: fx('top.txt'),
  ps: fx('ps.txt'),
};
const key = (cmd: string, args: string[]) => (cmd === 'sysctl' ? args[1] : cmd);
const fakeExec = (overrides: Partial<Record<string, () => Promise<string>>> = {}) =>
  vi.fn<Exec>(async (cmd, args) => (overrides[key(cmd, args)] ? overrides[key(cmd, args)]!() : OUT[key(cmd, args)]));

describe('Sampler', () => {
  it('skips a tick while one is running', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const exec = fakeExec({ top: async () => { await gate; return OUT.top; } });
    const s = new Sampler({ exec });
    const first = s.tick();
    const second = await s.tick();
    expect(second).toBeNull();
    release();
    expect(await first).not.toBeNull();
    expect(exec.mock.calls.filter(([c]) => c === 'top')).toHaveLength(1);
  });

  it('keeps only historySize snapshots, oldest first', async () => {
    let t = 0;
    const s = new Sampler({ exec: fakeExec(), historySize: 720, now: () => ++t * 1000 });
    for (let i = 0; i < 730; i++) await s.tick();
    const h = s.history(60);
    expect(h).toHaveLength(720);
    expect(h[0].ts).toBe(11_000);
  });

  it('history stores compact points, not full snapshots', async () => {
    const s = new Sampler({ exec: fakeExec(), now: () => 1 });
    await s.tick();
    expect(Object.keys(s.history(60)[0]).sort()).toEqual(['pressure', 'swapUsedMB', 'ts', 'usedMB']);
  });

  it('history(minutes) filters by age', async () => {
    let t = 0;
    const s = new Sampler({ exec: fakeExec(), now: () => t });
    for (const ts of [0, 30_000, 70_000, 100_000]) { t = ts; await s.tick(); }
    t = 100_000;
    expect(s.history(1).map((x) => x.ts)).toEqual([70_000, 100_000]);
  });

  it('a failing command yields null and leaves latest unchanged', async () => {
    let fail = false;
    const s = new Sampler({ exec: fakeExec({ top: async () => { if (fail) throw new Error('boom'); return OUT.top; } }) });
    const ok = await s.tick();
    fail = true;
    expect(await s.tick()).toBeNull();
    expect(s.latest()).toBe(ok);
  });

  it('emits snapshot events and fills system fields', async () => {
    const s = new Sampler({ exec: fakeExec(), now: () => 5 });
    const got: Snapshot[] = [];
    s.on('snapshot', (x) => got.push(x));
    await s.tick();
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ ts: 5, totalRamMB: 18432, pressure: 'warn', swapUsedMB: 1024 });
    expect(got[0].families).toHaveLength(12);
  });
});
