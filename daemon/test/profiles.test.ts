import { describe, it, expect } from 'vitest';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_LIMITS, Profiles, type RunRecord } from '../src/profiles.js';

const DAY = 86_400_000;
const run = (sig: string, peakMB: number, endedAt: number, dockerPeakMB = 0): RunRecord => ({
  signature: sig, cwd: '/w', startedAt: endedAt - 1000, endedAt, peakMB, dockerPeakMB, exitCode: 0,
});

describe('Profiles', () => {
  it('predicts p90 of peak + docker over last 20 runs', () => {
    const p = new Profiles(':memory:');
    for (let i = 1; i <= 10; i++) p.recordRun(run('a', i * 100, i));
    expect(p.predictMB('a')).toBe(900);
    expect(p.predictMB('nope')).toBeNull();
    const q = new Profiles(':memory:');
    for (let i = 0; i < 5; i++) q.recordRun(run('b', 99_999, i));
    for (let i = 5; i < 25; i++) q.recordRun(run('b', 100, i, 50));
    expect(q.predictMB('b')).toBe(150);
  });

  it('lists profiles with runs, avg duration and lastSeen', () => {
    const p = new Profiles(':memory:');
    p.recordRun(run('a', 100, 5000));
    p.recordRun({ ...run('a', 300, 9000), startedAt: 6000 });
    expect(p.list(9000)).toEqual([
      { signature: 'a', p90MB: 300, runs: 2, lastSeen: 9000, avgDurationMs: 2000, pinned: false, runs7d: 2, lastPeakMB: 300, trendPct: null },
    ]);
  });

  it('prune keeps each signature newest 20 runs and drops old light unpinned profiles', () => {
    const now = 100 * DAY;
    const p = new Profiles(':memory:');
    for (let i = 0; i < 25; i++) p.recordRun(run('busy', 500, now - 20 * DAY + i));
    for (let i = 0; i < 5; i++) p.recordRun(run('busy', 500, now - i));
    p.recordRun(run('light', 200, now - 31 * DAY));
    p.recordRun(run('heavy', 1500, now - 31 * DAY));
    p.recordRun(run('pinned', 200, now - 31 * DAY));
    p.setPinned('pinned', true);
    const r = p.prune(now);
    const runs = Object.fromEntries(p.list().map((x) => [x.signature, x.runs]));
    expect(runs).toEqual({ busy: 20, heavy: 1, pinned: 1 });
    expect(r).toEqual({ runsDeleted: 11, profilesDropped: 1 });
  });

  it('limits default and persist across instances', async () => {
    const file = join(await mkdtemp(join(tmpdir(), 'gov-')), 'g.db');
    const p = new Profiles(file);
    expect(p.getLimits()).toEqual(DEFAULT_LIMITS);
    expect(p.setLimits({ capNormal: 3 }).capNormal).toBe(3);
    p.close();
    expect(new Profiles(file).getLimits().capNormal).toBe(3);
  });

  it('db file is owner-only (0600)', async () => {
    const { stat } = await import('node:fs/promises');
    const file = join(await mkdtemp(join(tmpdir(), 'gov-')), 'g.db');
    new Profiles(file).close();
    expect((await stat(file)).mode & 0o777).toBe(0o600);
  });
});

describe('profile stats (phase 4)', () => {
  const DAY = 86_400_000;
  it('trendPct compares the newest 5 runs with the previous 5', () => {
    const p = new Profiles(':memory:');
    for (let i = 0; i < 5; i++) p.recordRun(run('t', 400, 1000 + i));
    for (let i = 0; i < 5; i++) p.recordRun(run('t', 800, 2000 + i));
    const prof = p.list(3000)[0];
    expect(prof.trendPct).toBe(100);
    expect(prof.lastPeakMB).toBe(800);
  });

  it('trendPct is null with fewer than 10 runs', () => {
    const p = new Profiles(':memory:');
    for (let i = 0; i < 9; i++) p.recordRun(run('t', 400, i));
    expect(p.list(10)[0].trendPct).toBeNull();
  });

  it('runs7d counts recent runs only', () => {
    const now = 30 * DAY;
    const p = new Profiles(':memory:');
    p.recordRun(run('t', 1, now - 10 * DAY));
    p.recordRun(run('t', 1, now - 1 * DAY));
    p.recordRun(run('t', 1, now - 1000));
    expect(p.list(now)[0].runs7d).toBe(2);
  });
});

describe('prune drops names that are not commands', () => {
  it('removes heredoc fragments and bare wrappers, keeps real and pinned ones', () => {
    const now = 10 * DAY;
    const p = new Profiles(':memory:');
    for (const sig of ['r::pnpm test', `r::""") open(p,`, 'r::const log =', "r::''' const al", 'r::timeout 590', 'r::500 pnpm tes', 'r::sed { "allow', 'r::npx jest'])
      p.recordRun(run(sig, 2000, now));
    p.setPinned('r::const log =', true);
    p.prune(now);
    expect(p.list(now).map((x) => x.signature).sort()).toEqual(['r::const log =', 'r::npx jest', 'r::pnpm test']);
  });
});

describe('prune renames old command names to the current rules', () => {
  it('merges quoted-argument variants and drops names left with no command', () => {
    const now = 10 * DAY;
    const p = new Profiles(':memory:');
    p.recordRun(run('r::pnpm test:e2e', 1000, now));
    p.recordRun(run('r::pnpm test:e2e "$f"', 2000, now));
    p.recordRun(run('r::timeout 590 pnpm', 2000, now));
    p.recordRun(run('r::jest', 500, now));
    p.recordRun(run(`r::python3 <<'EOF' @Cron('0`, 2000, now));
    p.recordRun(run('r::echo "$f $(timeout', 2000, now));
    p.recordRun(run('r::do test:e2e', 2000, now));
    p.prune(now);
    const list = p.list(now);
    expect(list.map((x) => x.signature).sort()).toEqual(['r::jest', 'r::pnpm test:e2e']);
    expect(list.find((x) => x.signature === 'r::pnpm test:e2e')!.runs).toBe(2);
  });
});
