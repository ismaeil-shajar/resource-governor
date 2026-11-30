import type { Limits } from './profiles.js';
import type { Pressure } from './types.js';

/** A job waiting longer than this becomes the head: nothing behind it may jump ahead. */
export const AGING_MS = 300_000;

export interface WaitingJob { id: string; enqueuedAt: number; predictedMB: number }

export interface AdmissionInput {
  now: number;
  pressure: Pressure;
  totalRamMB: number;
  usedMB: number;
  runningHeavy: number;
  waiting: WaitingJob[]; // FIFO order
  limits: Limits;
}

/** Ids of waiting jobs to admit now, in order. */
export function admit(input: AdmissionInput): string[] {
  const { limits } = input;
  if (limits.paused) return [];
  const cap = input.pressure === 'normal' ? limits.capNormal : limits.capPressured;
  let running = input.runningHeavy;
  let headroom = input.totalRamMB - input.usedMB - limits.safetyMB;
  const out: string[] = [];

  for (const job of input.waiting) {
    if (running === 0) {
      out.push(job.id); running++; headroom -= job.predictedMB;
      continue;
    }
    if (running >= cap) break;
    if (job.predictedMB <= headroom) {
      out.push(job.id); running++; headroom -= job.predictedMB;
      continue;
    }
    if (input.now - job.enqueuedAt > AGING_MS) break;
  }
  return out;
}
