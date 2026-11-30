import { describe, it, expect, beforeEach } from 'vitest';
import { JobQueue, JobStateError } from '../src/jobs.js';
import { Profiles } from '../src/profiles.js';
import type { ProcInfo } from '../src/sampler.js';
import type { FamilyId, Pressure, Snapshot } from '../src/types.js';

let t = 0;
let ids = 0;
let profiles: Profiles;
let q: JobQueue;

const snap = (pressure: Pressure = 'normal', usedMB = 8000, dockerMB = 0): Snapshot => ({
  ts: t, totalRamMB: 18432, pressure, swapUsedMB: 0, swapTotalMB: 0, freeMB: 500, compressorMB: 0, usedMB,
  families: [{ family: 'docker', processCount: dockerMB ? 1 : 0, footprintMB: dockerMB }], top: [], claudeSessions: 0,
});
type P = [pid: number, ppid: number, mb: number, family?: FamilyId];
const procs = (...rows: P[]) => new Map<number, ProcInfo>(rows.map(([pid, ppid, mb, family = 'other']) => [pid, { ppid, footprintMB: mb, family, args: `args-${pid}` }]));
const req = (command = 'pnpm test', cwd = '/w/a', session = 's1') => ({ session, cwd, repo: 'repo', command });

beforeEach(() => {
  t = 0; ids = 0;
  profiles = new Profiles(':memory:');
  q = new JobQueue({ profiles, now: () => t, idFn: () => `j${++ids}` });
});

describe('JobQueue', () => {
  it('admits a job when nothing runs', () => {
    const j = q.submit(req());
    q.onSample(procs(), snap());
    expect(q.get(j.id)!.state).toBe('admitted');
  });

  it('queues behind the cap with positions', () => {
    const a = q.submit(req('pnpm test', '/w/a'));
    const b = q.submit(req('pnpm test', '/w/b'));
    const c = q.submit(req('pnpm test', '/w/c'));
    q.onSample(procs(), snap('warn'));
    expect(q.get(a.id)!.state).toBe('admitted');
    expect([q.get(b.id)!.position, q.get(c.id)!.position]).toEqual([1, 2]);
    expect(q.get(b.id)!.state).toBe('queued');
  });

  it('tracks peak footprint of the job process tree', () => {
    const j = q.submit(req());
    q.onSample(procs(), snap());
    q.started(j.id, 100);
    q.onSample(procs([100, 1, 500], [101, 100, 500], [102, 101, 500], [7, 1, 9999]), snap());
    q.onSample(procs([100, 1, 300], [101, 100, 300], [102, 101, 300]), snap());
    expect(q.get(j.id)!.peakMB).toBe(1500);
  });

  it('finishes a job whose pid vanished, records the run and admits the next', () => {
    const a = q.submit(req('pnpm test', '/w/a'));
    const b = q.submit(req('pnpm test', '/w/b'));
    q.onSample(procs(), snap('warn'));
    q.started(a.id, 100);
    q.onSample(procs([100, 1, 1500]), snap('warn'));
    t = 5000;
    q.onSample(procs(), snap('warn'));
    expect(q.get(a.id)!.state).toBe('done');
    expect(profiles.predictMB('repo::pnpm test')).toBe(1500);
    expect(q.get(b.id)!.state).toBe('admitted');
  });

  it('a detached job keeps its place when the same command is re-submitted', () => {
    const a = q.submit(req('pnpm test', '/w/a'));
    const b = q.submit(req('pnpm build', '/w/b'));
    q.onSample(procs(), snap('warn'));
    q.started(a.id, 100);
    q.onSample(procs([100, 1, 10]), snap('warn'));
    q.detach(b.id);
    expect(q.get(b.id)!.state).toBe('reserved');
    t = 100_000;
    const again = q.submit(req('pnpm build', '/w/b'));
    expect(again.id).toBe(b.id);
    expect(again.enqueuedAt).toBe(0);
    expect(again.state).toBe('queued');
  });

  it('expires reservations after 600 s', () => {
    const a = q.submit(req('pnpm test', '/w/a'));
    const b = q.submit(req('pnpm build', '/w/b'));
    q.onSample(procs(), snap('warn'));
    q.started(a.id, 100);
    q.detach(b.id);
    t = 600_001;
    q.onSample(procs([100, 1, 10]), snap('warn'));
    expect(q.get(b.id)!.state).toBe('cancelled');
  });

  it('same signature from two worktrees: tracked separately, one profile', () => {
    const a = q.submit(req('pnpm -s test', '/w/a'));
    const b = q.submit(req('pnpm test', '/w/b'));
    q.onSample(procs(), snap());
    q.started(a.id, 100);
    q.started(b.id, 200);
    q.onSample(procs([100, 1, 1000], [200, 1, 2000]), snap());
    q.finished(a.id, 0);
    q.finished(b.id, 1);
    expect(q.get(a.id)!.peakMB).toBe(1000);
    expect(q.get(b.id)!.peakMB).toBe(2000);
    expect(profiles.list()).toHaveLength(1);
    expect(profiles.list()[0].runs).toBe(2);
  });

  it('counts external test runs (not job trees or their launchers) toward the cap', () => {
    // 50 = claude shell wrapper (launcher of job pid 100), 60 = external jest under a terminal zsh 59
    const a = q.submit(req('pnpm test', '/w/a'));
    q.onSample(procs(), snap('warn'));
    q.started(a.id, 100);
    q.finished(a.id, 0);
    q.onSample(procs([50, 1, 5, 'tests'], [59, 1, 5], [60, 59, 800, 'tests'], [61, 60, 800, 'tests']), snap('warn'));
    expect(q.view().externalHeavy).toBe(2); // 50 is no longer a launcher of a live job
    const b = q.submit(req('pnpm test', '/w/b'));
    expect(q.get(b.id)!.state).toBe('queued');
  });

  it('launchers of a running job are not external', () => {
    const a = q.submit(req());
    q.onSample(procs(), snap());
    q.started(a.id, 100);
    q.onSample(procs([50, 1, 5, 'tests'], [100, 50, 40, 'tests'], [101, 100, 900, 'tests']), snap());
    expect(q.view().externalHeavy).toBe(0);
  });

  it('a queued gov and its launcher do not count as external (no self-deadlock)', () => {
    const a = q.submit(req('pnpm test', '/w/a'));
    q.onSample(procs(), snap('warn'));
    q.started(a.id, 100);
    // b's gov (pid 300) and Claude's shell wrapper (299) both look like 'tests'
    const b = q.submit({ ...req('pnpm test', '/w/b'), pid: 300 });
    q.onSample(procs([100, 1, 10, 'tests'], [299, 1, 5, 'tests'], [300, 299, 40, 'tests']), snap('warn'));
    expect(q.view().externalHeavy).toBe(0);
    q.finished(a.id, 0);
    q.onSample(procs([299, 1, 5, 'tests'], [300, 299, 40, 'tests']), snap('warn'));
    expect(q.get(b.id)!.state).toBe('admitted');
  });

  it('a queued job whose gov vanished (SIGKILL) becomes reserved', () => {
    const a = q.submit(req('pnpm test', '/w/a'));
    q.onSample(procs(), snap('warn'));
    q.started(a.id, 100);
    const b = q.submit({ ...req('pnpm build', '/w/b'), pid: 300 });
    q.onSample(procs([100, 1, 10], [300, 1, 40]), snap('warn'));
    t = 5000;
    q.onSample(procs([100, 1, 10]), snap('warn'));
    expect(q.get(b.id)!.state).toBe('reserved');
    expect(q.submit(req('pnpm build', '/w/b')).id).toBe(b.id);
  });

  it('a sample collected before a pid registered does not treat it as gone', () => {
    t = 10_000;
    const a = q.submit({ ...req(), pid: 300 });
    q.onSample(procs(), { ...snap(), ts: 9_000 }); // collected before submit
    expect(q.get(a.id)!.state).toBe('admitted');
    t = 11_000;
    q.started(a.id, 300);
    q.onSample(procs(), { ...snap(), ts: 10_500 }); // collected before started
    expect(q.get(a.id)!.state).toBe('running');
    q.onSample(procs(), { ...snap(), ts: 12_000 }); // fresh sample: really gone
    expect(q.get(a.id)!.state).toBe('done');
  });

  it('started() is refused unless the job is admitted', () => {
    const a = q.submit(req());
    q.onSample(procs(), snap());
    q.cancel(a.id);
    expect(() => q.started(a.id, 100)).toThrow(/not admitted/);
    expect(q.get(a.id)!.state).toBe('cancelled');
  });

  it('exposes predicted duration from the profile', () => {
    profiles.recordRun({ signature: 'repo::pnpm test', cwd: '/w', startedAt: 0, endedAt: 240_000, peakMB: 500, dockerPeakMB: 0, exitCode: 0 });
    expect(q.submit(req()).predictedDurationMs).toBe(240_000);
  });

  it('a run that finished before any sample is not recorded', () => {
    const j = q.submit(req());
    q.onSample(procs(), snap());
    q.started(j.id, 100);
    q.finished(j.id, 0);
    expect(q.get(j.id)!.state).toBe('done');
    expect(profiles.list()).toEqual([]);
  });

  it('attributes docker growth during the run', () => {
    const j = q.submit(req('pnpm test:e2e'));
    q.onSample(procs(), snap('normal', 8000, 1000));
    q.started(j.id, 100);
    q.onSample(procs([100, 1, 500]), snap('normal', 8000, 3500));
    expect(q.get(j.id)!.dockerPeakMB).toBe(2500);
  });
});

describe('JobQueue phase 4', () => {
  let events: Array<{ kind: string; jobId: string; detail?: any }>;
  beforeEach(() => {
    events = [];
    q = new JobQueue({ profiles, now: () => t, idFn: () => `j${++ids}`, onEvent: (e) => events.push(e) });
  });
  const three = (pressure: Pressure = 'warn') => {
    const a = q.submit(req('pnpm test', '/w/a'));
    const b = q.submit(req('pnpm test', '/w/b'));
    const c = q.submit(req('pnpm test', '/w/c'));
    q.onSample(procs(), snap(pressure));
    return [a, b, c];
  };
  const order = () => q.view().waiting.map((j) => j.id);

  it('runNow admits a queued job past the cap and marks it forced', () => {
    const [a, b, c] = three();
    expect(q.runNow(c.id)).toMatchObject({ state: 'admitted', forced: true });
    expect(q.get(b.id)!.state).toBe('queued');
    expect(() => q.runNow(a.id)).toThrow(JobStateError);
  });

  it('runNow works while paused', () => {
    profiles.setLimits({ paused: true });
    const a = q.submit(req());
    q.onSample(procs(), snap());
    expect(q.get(a.id)!.state).toBe('queued');
    expect(q.runNow(a.id).state).toBe('admitted');
  });

  it('move reorders waiting jobs', () => {
    profiles.setLimits({ paused: true });
    const [a, b, c] = three();
    q.move(c.id, 'up');
    expect(order()).toEqual([a.id, c.id, b.id]);
    expect(q.view().waiting.map((j) => j.position)).toEqual([1, 2, 3]);
    q.move(a.id, 'top');
    expect(order()).toEqual([a.id, c.id, b.id]);
    q.move(b.id, 'top');
    expect(order()).toEqual([b.id, a.id, c.id]);
    q.move(b.id, 'down');
    expect(order()).toEqual([a.id, b.id, c.id]);
  });

  it('cancelWaiting refuses jobs that are no longer waiting', () => {
    const [a, b] = three();
    expect(() => q.cancelWaiting(a.id)).toThrow(JobStateError);
    expect(q.get(a.id)!.state).toBe('admitted');
    expect(q.cancelWaiting(b.id).state).toBe('cancelled');
  });

  it('move emits no event when nothing changes', () => {
    profiles.setLimits({ paused: true });
    const [a] = three();
    const before = events.length;
    q.move(a.id, 'top');
    q.move(a.id, 'up');
    expect(events.length).toBe(before);
  });

  it('a failing event sink does not break state changes', () => {
    const bad = new JobQueue({ profiles, now: () => t, idFn: () => `k${++ids}`, onEvent: () => { throw new Error('disk full'); } });
    const a = bad.submit(req('pnpm test', '/w/a'));
    const b = bad.submit(req('pnpm test', '/w/b'));
    bad.onSample(procs(), snap());
    expect([bad.get(a.id)!.state, bad.get(b.id)!.state]).toEqual(['admitted', 'admitted']);
  });

  it('a reserved job can be moved; a running job cannot', () => {
    const [a, b] = three();
    q.started(a.id, 100);
    q.detach(b.id);
    expect(q.move(b.id, 'down').state).toBe('reserved');
    expect(() => q.move(a.id, 'up')).toThrow(JobStateError);
  });

  it('a resumed reservation keeps its seq ahead of later jobs', () => {
    const [a, b] = three();
    q.started(a.id, 100);
    q.detach(b.id);
    const d = q.submit(req('pnpm lint', '/w/d'));
    const again = q.submit(req('pnpm test', '/w/b'));
    expect(again.id).toBe(b.id);
    expect(order().indexOf(b.id)).toBeLessThan(order().indexOf(d.id));
  });

  it('emits job events with details', () => {
    const [a, b, c] = three();
    t = 3000;
    q.started(a.id, 100);
    q.onSample(procs([100, 1, 700]), { ...snap('warn'), ts: 3000 });
    q.finished(a.id, 2);
    q.detach(c.id);
    q.submit(req('pnpm test', '/w/c'));
    q.submit(req('pnpm lint', '/w/d'));
    q.move(c.id, 'down');
    q.runNow(c.id);
    const kinds = events.map((e) => `${e.kind}:${e.jobId}`);
    expect(kinds).toEqual(expect.arrayContaining([
      'queued:j1', 'admitted:j1', 'started:j1', 'finished:j1', 'reserved:j3', 'resumed:j3', 'moved:j3', 'run_now:j3',
    ]));
    expect(events.find((e) => e.kind === 'finished')!.detail).toMatchObject({ exitCode: 2, peakMB: 700 });
    expect(events.find((e) => e.kind === 'admitted' && e.jobId === 'j2')!.detail.waitedMs).toBe(3000);
    expect(events.find((e) => e.kind === 'moved')!.detail.position).toBe(2);
    void b;
  });

  it('reservation expiry emits expired', () => {
    const [a, b] = three();
    q.started(a.id, 100);
    q.detach(b.id);
    t = 600_001;
    q.onSample(procs([100, 1, 10]), { ...snap('warn'), ts: t });
    expect(events.some((e) => e.kind === 'expired' && e.jobId === b.id)).toBe(true);
  });

  it('finished jobs are dropped an hour after they end', () => {
    const a = q.submit(req());
    q.onSample(procs(), snap());
    q.started(a.id, 100);
    q.finished(a.id, 0);
    t = 3_600_001;
    q.onSample(procs(), { ...snap(), ts: t });
    expect(q.get(a.id)).toBeUndefined();
  });

  it('view lists external processes and headroom', () => {
    q.onSample(procs([59, 1, 5], [60, 59, 800, 'tests']), snap('normal', 12000));
    const v = q.view();
    expect(v.external).toEqual([{ pid: 60, args: 'args-60', footprintMB: 800 }]);
    expect(v.headroomMB).toBe(18432 - 12000 - 1024);
  });
});
