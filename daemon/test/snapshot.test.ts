import { describe, it, expect } from 'vitest';
import { buildSnapshot } from '../src/sampler.js';

const base = {
  ts: 1000, totalRamMB: 18432, pressure: 'warn' as const,
  swap: { totalMB: 2048, usedMB: 1024 }, vm: { freeMB: 500, compressorMB: 2000, usedMB: 12000 },
};

function input(rows: Array<[pid: number, mb: number, args: string]>, extraTopPids: number[] = [], extraPsPids: number[] = []) {
  const top = new Map<number, { footprintMB: number; compressedMB: number }>();
  const ps = new Map<number, { ppid: number; args: string }>();
  for (const [pid, mb, args] of rows) {
    top.set(pid, { footprintMB: mb, compressedMB: mb / 2 });
    ps.set(pid, { ppid: 1, args });
  }
  for (const p of extraTopPids) top.set(p, { footprintMB: 999, compressedMB: 0 });
  for (const p of extraPsPids) ps.set(p, { ppid: 1, args: 'ghost' });
  return { ...base, top, ps };
}

describe('buildSnapshot', () => {
  it('skips pids missing from either list and keeps totals finite', () => {
    const s = buildSnapshot(input([[1, 100, '/usr/libexec/trustd']], [2], [3]));
    const total = s.families.reduce((a, f) => a + f.footprintMB, 0);
    expect(total).toBe(100);
    expect(Number.isFinite(total)).toBe(true);
    expect(s.top.map((p) => p.pid)).toEqual([1]);
  });

  it('lists all 12 families sorted by footprint desc', () => {
    const s = buildSnapshot(input([
      [1, 100, '/Applications/Granola.app/Contents/MacOS/Granola'],
      [2, 500, 'node /x/jest/bin/jest.js'],
      [3, 300, '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser'],
    ]));
    expect(s.families).toHaveLength(12);
    expect(s.families.slice(0, 3).map((f) => f.family)).toEqual(['tests', 'browsers', 'other']);
    expect(s.families.find((f) => f.family === 'docker')).toEqual({ family: 'docker', processCount: 0, footprintMB: 0 });
  });

  it('keeps at most 25 top processes sorted desc', () => {
    const rows = Array.from({ length: 40 }, (_, i) => [i + 1, i + 1, '/usr/bin/x'] as [number, number, string]);
    const s = buildSnapshot(input(rows));
    expect(s.top).toHaveLength(25);
    expect(s.top[0].footprintMB).toBe(40);
    expect(s.top[24].footprintMB).toBe(16);
  });

  it('counts claude binaries, not orca wrappers', () => {
    const s = buildSnapshot(input([
      [1, 10, 'claude --plugin-dir x'],
      [2, 10, '/Users/dev/.local/bin/claude --output-format stream-json'],
      [3, 10, '/Users/dev/.vscode/extensions/anthropic.claude-code-2.1.332-darwin-arm64/resources/native-binary/claude --output-format stream'],
      [4, 10, '/Applications/Orca.app/Contents/MacOS/orca-provider-exec -- /Users/dev/.local/bin/claude'],
    ]));
    expect(s.claudeSessions).toBe(3);
  });

  it('copies system fields', () => {
    const s = buildSnapshot(input([]));
    expect(s).toMatchObject({ ts: 1000, totalRamMB: 18432, pressure: 'warn', swapUsedMB: 1024, swapTotalMB: 2048, freeMB: 500, compressorMB: 2000, usedMB: 12000 });
  });
});
