import type { Pressure } from './types.js';

const UNIT_TO_MB: Record<string, number> = { B: 1 / 1048576, K: 1 / 1024, M: 1, G: 1024 };

/** Parse a `top`/sysctl memory value like "812K", "2.1G", "7721M+" into MB. */
export function parseMemUnit(s: string): number {
  const m = /^([\d.]+)([BKMG])?[+-]?$/.exec(s.trim());
  if (!m) return 0;
  return parseFloat(m[1]) * UNIT_TO_MB[m[2] ?? 'M'];
}

export function parsePressureLevel(raw: string): Pressure {
  const n = parseInt(raw.trim(), 10);
  if (n >= 4) return 'critical';
  if (n === 2) return 'warn';
  return 'normal';
}

export function parseSwapUsage(raw: string): { totalMB: number; usedMB: number } {
  const total = /total = ([\d.]+[BKMG]?)/.exec(raw);
  const used = /used = ([\d.]+[BKMG]?)/.exec(raw);
  return { totalMB: total ? parseMemUnit(total[1]) : 0, usedMB: used ? parseMemUnit(used[1]) : 0 };
}

/** usedMB matches Activity Monitor's 'Memory Used': app (anonymous − purgeable) + wired + compressed. */
export function parseVmStat(raw: string): { freeMB: number; compressorMB: number; usedMB: number } {
  const pageSize = parseInt(/page size of (\d+) bytes/.exec(raw)?.[1] ?? '16384', 10);
  const pages = (label: string) =>
    parseInt(new RegExp(`${label}:\\s+(\\d+)`).exec(raw)?.[1] ?? '0', 10);
  const toMB = (p: number) => (p * pageSize) / 1048576;
  const compressor = pages('Pages occupied by compressor');
  const app = pages('Anonymous pages') - pages('Pages purgeable');
  return {
    freeMB: toMB(pages('Pages free')),
    compressorMB: toMB(compressor),
    usedMB: toMB(app + pages('Pages wired down') + compressor),
  };
}

/** Parse `top -l 1 -stats pid,mem,cmprs` output. */
export function parseTop(raw: string): Map<number, { footprintMB: number; compressedMB: number }> {
  const out = new Map<number, { footprintMB: number; compressedMB: number }>();
  let inRows = false;
  for (const line of raw.split('\n')) {
    const parts = line.trim().split(/\s+/);
    if (!inRows) {
      if (parts[0] === 'PID') inRows = true;
      continue;
    }
    if (parts.length < 3) continue;
    const pid = parseInt(parts[0], 10);
    if (Number.isNaN(pid)) continue;
    out.set(pid, { footprintMB: parseMemUnit(parts[1]), compressedMB: parseMemUnit(parts[2]) });
  }
  return out;
}

/** Parse `ps -axo pid=,ppid=,args=` output. */
export function parsePs(raw: string): Map<number, { ppid: number; args: string }> {
  const out = new Map<number, { ppid: number; args: string }>();
  for (const line of raw.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*?)\s*$/.exec(line);
    if (!m) continue;
    out.set(parseInt(m[1], 10), { ppid: parseInt(m[2], 10), args: m[3] });
  }
  return out;
}
