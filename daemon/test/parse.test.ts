import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  parseMemUnit, parsePressureLevel, parseSwapUsage, parseVmStat, parseTop, parsePs,
} from '../src/parse.js';

const fx = (n: string) => readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8');

describe('parseMemUnit', () => {
  it('converts K/M/G/B with +/- suffixes to MB', () => {
    expect(parseMemUnit('812K')).toBeCloseTo(0.79, 2);
    expect(parseMemUnit('1480M')).toBe(1480);
    expect(parseMemUnit('2.1G')).toBeCloseTo(2150.4, 1);
    expect(parseMemUnit('7721M+')).toBe(7721);
    expect(parseMemUnit('2579M-')).toBe(2579);
    expect(parseMemUnit('0B')).toBe(0);
  });
});

describe('parsePressureLevel', () => {
  it('maps sysctl levels', () => {
    expect(parsePressureLevel('4\n')).toBe('critical');
    expect(parsePressureLevel('2')).toBe('warn');
    expect(parsePressureLevel('1')).toBe('normal');
  });
});

describe('parseSwapUsage', () => {
  it('reads total and used', () => {
    expect(parseSwapUsage('total = 19456.00M  used = 18447.69M  free = 1008.31M  (encrypted)'))
      .toEqual({ totalMB: 19456, usedMB: 18447.69 });
  });
});

describe('parseVmStat', () => {
  it('uses page size from header', () => {
    const r = parseVmStat(fx('vm_stat.txt'));
    expect(r.freeMB).toBeCloseTo((38120 * 16384) / 1048576, 3);
    expect(r.compressorMB).toBeCloseTo((156480 * 16384) / 1048576, 3);
    // Activity Monitor 'Memory Used' = app (anonymous − purgeable) + wired + compressed
    expect(r.usedMB).toBeCloseTo(((400075 - 11753 + 207155 + 156480) * 16384) / 1048576, 3);
  });
});

describe('parseTop', () => {
  it('skips header and parses rows', () => {
    const m = parseTop(fx('top.txt'));
    expect(m.get(418)).toEqual({ footprintMB: 676, compressedMB: 97 });
    expect(m.size).toBeGreaterThan(700);
  });
});

describe('parsePs', () => {
  it('keeps args containing spaces', () => {
    const m = parsePs(fx('ps.txt'));
    expect(m.get(720)).toEqual({ ppid: 1, args: '/Applications/Visual Studio Code.app/Contents/MacOS/Code' });
  });
});
