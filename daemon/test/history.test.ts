import { describe, it, expect } from 'vitest';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { History } from '../src/history.js';
import type { JobEvent } from '../src/jobs.js';
import type { Pressure, Snapshot } from '../src/types.js';
import { startServer } from './helpers.js';

const DAY = 86_400_000;
const s = (ts: number, pressure: Pressure, usedMB: number, swapUsedMB = 0): Snapshot => ({
  ts, totalRamMB: 18432, pressure, swapUsedMB, swapTotalMB: 0, freeMB: 0, compressorMB: 0, usedMB,
  families: [], top: [], claudeSessions: 0,
});
const ev = (ts: number, kind: JobEvent['kind'] = 'admitted'): JobEvent => ({
  ts, jobId: `j${ts}`, kind, signature: 'r::pnpm test', repo: 'r', cwd: '/w', session: 's', detail: { waitedMs: ts },
});

describe('History', () => {
  it('folds samples into minutes: worst pressure, max used/swap', () => {
    const h = new History(':memory:');
    h.addSample(s(60_000, 'normal', 10_000));
    h.addSample(s(70_000, 'critical', 12_000, 50));
    h.addSample(s(80_000, 'warn', 11_000));
    h.addSample(s(125_000, 'normal', 9_000));
    expect(h.timeline(0)).toEqual([
      { ts: 60_000, pressure: 'critical', usedMB: 12_000, swapUsedMB: 50 },
      { ts: 120_000, pressure: 'normal', usedMB: 9_000, swapUsedMB: 0 },
    ]);
  });

  it('flush persists the open minute', async () => {
    const file = join(await mkdtemp(join(tmpdir(), 'gov-')), 'g.db');
    const h = new History(file);
    h.addSample(s(60_000, 'warn', 5));
    h.flush();
    h.close();
    expect(new History(file).timeline(0)).toEqual([{ ts: 60_000, pressure: 'warn', usedMB: 5, swapUsedMB: 0 }]);
  });

  it('prune drops points > 7 d and events > 14 d', () => {
    const now = 30 * DAY;
    const h = new History(':memory:');
    h.addSample(s(now - 8 * DAY, 'normal', 1));
    h.addSample(s(now - 6 * DAY, 'normal', 2));
    h.addSample(s(now, 'normal', 3));
    h.recordJobEvent(ev(now - 15 * DAY));
    h.recordJobEvent(ev(now - 1 * DAY));
    expect(h.prune(now)).toEqual({ pointsDeleted: 1, eventsDeleted: 1 });
    expect(h.timeline(0).map((p) => p.usedMB)).toEqual([2, 3]);
  });

  it('jobEvents newest first with limit and detail', () => {
    const h = new History(':memory:');
    for (const ts of [1, 2, 3]) h.recordJobEvent(ev(ts));
    const got = h.jobEvents(0, 2);
    expect(got.map((e) => e.ts)).toEqual([3, 2]);
    expect(got[0]).toEqual(ev(3));
  });
});

describe('history routes', () => {
  it('clamps hours to 1..168 and returns points and events', async () => {
    const now = 1000 * 3_600_000;
    const history = new History(':memory:', { now: () => now });
    history.addSample(s(now - 200 * 3_600_000, 'warn', 1));
    history.addSample(s(now - 100 * 3_600_000, 'warn', 2));
    history.recordJobEvent(ev(now - 1000));
    const { call } = await startServer({ history });
    const t = await (await call('GET', '/v1/timeline?hours=500')).json();
    expect(t.points.map((p: { usedMB: number }) => p.usedMB)).toEqual([2]);
    const e = await (await call('GET', '/v1/job-events?hours=x&limit=5')).json();
    expect(e.events).toHaveLength(1);
  });
});
