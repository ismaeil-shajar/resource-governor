import { describe, it, expect } from 'vitest';
import { admit, type AdmissionInput, type WaitingJob } from '../src/admission.js';
import { DEFAULT_LIMITS } from '../src/profiles.js';

const job = (id: string, predictedMB: number, enqueuedAt = 0): WaitingJob => ({ id, enqueuedAt, predictedMB });
const base = (over: Partial<AdmissionInput>): AdmissionInput => ({
  now: 1000, pressure: 'normal', totalRamMB: 18432, usedMB: 8000, runningHeavy: 0, waiting: [],
  limits: DEFAULT_LIMITS, ...over,
});

describe('admit', () => {
  it('floor: admits one job even at critical with no headroom', () => {
    expect(admit(base({ pressure: 'critical', usedMB: 30000, waiting: [job('a', 2000), job('b', 10)] }))).toEqual(['a']);
  });

  it('cap 2 at normal stops the third', () => {
    expect(admit(base({ waiting: [job('a', 100), job('b', 100), job('c', 100)] }))).toEqual(['a', 'b']);
  });

  it('cap 1 at warn', () => {
    expect(admit(base({ pressure: 'warn', runningHeavy: 1, waiting: [job('a', 100)] }))).toEqual([]);
  });

  it('a small later job jumps a big one that does not fit', () => {
    // headroom = 18432 - 14000 - 1024 = 3408
    expect(admit(base({ usedMB: 14000, runningHeavy: 1, waiting: [job('big', 5000), job('small', 1000)] }))).toEqual(['small']);
  });

  it('an aged big job blocks later jobs', () => {
    expect(admit(base({ now: 400_000, usedMB: 14000, runningHeavy: 1, waiting: [job('big', 5000, 0), job('small', 1000, 399_000)] }))).toEqual([]);
  });

  it('paused admits nothing', () => {
    expect(admit(base({ limits: { ...DEFAULT_LIMITS, paused: true }, waiting: [job('a', 1)] }))).toEqual([]);
  });

  it('headroom shrinks with each admitted job', () => {
    // headroom = 18432 - 13408 - 1024 = 4000
    expect(admit(base({ usedMB: 13408, runningHeavy: 1, limits: { ...DEFAULT_LIMITS, capNormal: 5 }, waiting: [job('a', 3000), job('b', 3000)] }))).toEqual(['a']);
  });
});
