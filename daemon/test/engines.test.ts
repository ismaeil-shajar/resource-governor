import { describe, it, expect } from 'vitest';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { classify } from '../src/classify.js';
import { buildProcessList, buildSnapshot } from '../src/sampler.js';
import { engineStatus } from '../src/engines.js';
import { BUILTIN_RULES, compile, isHeavy, interceptedByHook } from '../src/heavy.js';
import { JobQueue } from '../src/jobs.js';
import { Profiles } from '../src/profiles.js';

const VM = '/System/Library/Frameworks/Virtualization.framework/Versions/A/XPCServices/com.apple.Virtualization.VirtualMachine.xpc/Contents/MacOS/com.apple.Virtualization.VirtualMachine';
const maps = (rows: Array<[number, number, string]>) => ({
  top: new Map(rows.map(([pid, mb]) => [pid, { footprintMB: mb, compressedMB: 0 }])),
  ps: new Map(rows.map(([pid, , args]) => [pid, { ppid: 1, args }])),
});
const base = { ts: 0, totalRamMB: 18432, pressure: 'normal' as const, swap: { totalMB: 0, usedMB: 0 }, vm: { freeMB: 0, compressorMB: 0, usedMB: 0 } };

describe('engine families', () => {
  it('classifies Kiri processes as kiri and Docker Desktop as docker', () => {
    expect(classify('/Applications/Kiri.app/Contents/MacOS/kiri daemon')).toBe('kiri');
    expect(classify('/Applications/Docker.app/Contents/MacOS/com.docker.backend')).toBe('docker');
  });

  it('the shared VM counts as Kiri while Kiri runs, else as Docker Desktop', () => {
    const withKiri = maps([[1, 12, '/Applications/Kiri.app/Contents/MacOS/kiri daemon'], [2, 625, VM], [3, 300, '/Applications/Docker.app/Contents/MacOS/com.docker.backend']]);
    const fam = Object.fromEntries(buildProcessList(withKiri.top, withKiri.ps).map((p) => [p.pid, p.family]));
    expect(fam).toEqual({ 1: 'kiri', 2: 'kiri', 3: 'docker' });
    const s = buildSnapshot({ ...base, ...withKiri });
    expect(s.families.find((f) => f.family === 'kiri')!.footprintMB).toBe(637);
    const noKiri = maps([[2, 625, VM]]);
    expect(buildProcessList(noKiri.top, noKiri.ps)[0].family).toBe('docker');
  });

  it('job container growth counts both engines', () => {
    const profiles = new Profiles(':memory:');
    const q = new JobQueue({ profiles, now: () => 0 });
    const snap = (kiri: number) => ({ ts: 0, totalRamMB: 18432, pressure: 'normal' as const, swapUsedMB: 0, swapTotalMB: 0, freeMB: 0,
      compressorMB: 0, usedMB: 8000, top: [], claudeSessions: 0,
      families: [{ family: 'docker' as const, processCount: 1, footprintMB: 100 }, { family: 'kiri' as const, processCount: 1, footprintMB: kiri }] });
    const j = q.submit({ session: 's', cwd: '/w', repo: 'r', command: 'pnpm test:e2e' });
    q.onSample(new Map(), snap(500));
    q.started(j.id, 100);
    q.onSample(new Map([[100, { ppid: 1, footprintMB: 300, family: 'tests', args: 'jest' }]]), { ...snap(1700), ts: 1 });
    expect(q.get(j.id)!.dockerPeakMB).toBe(1200);
  });

  it('kiri commands are heavy and reach the hook', () => {
    const c = compile(BUILTIN_RULES);
    for (const cmd of ['kiri compose up -d', 'kiri build -t x .', 'kiri compose -f a.yml up']) expect(isHeavy(cmd, c), cmd).toBe(true);
    expect(isHeavy('kiri ps', c)).toBe(false);
    expect(interceptedByHook('kiri compose up')).toBe(true);
  });
});

describe('engineStatus', () => {
  async function home(config: object | null, tcProps: string | null) {
    const h = await mkdtemp(join(tmpdir(), 'home-'));
    if (config) { await mkdir(join(h, '.docker')); await writeFile(join(h, '.docker', 'config.json'), JSON.stringify(config)); }
    if (tcProps !== null) await writeFile(join(h, '.testcontainers.properties'), tcProps);
    return h;
  }
  const fams = (docker: number, kiri: number) => [
    { family: 'docker' as const, processCount: docker ? 3 : 0, footprintMB: docker },
    { family: 'kiri' as const, processCount: kiri ? 2 : 0, footprintMB: kiri },
  ];

  it('reports the docker CLI context and the Testcontainers target', async () => {
    const h = await home({ currentContext: 'kiri' }, `docker.host=unix://${'/Users/x'}/.kiri/run/docker.sock\n`);
    const s = engineStatus(h, fams(2400, 637), { socketTarget: null });
    expect(s.cliEngine).toBe('kiri');
    expect(s.testcontainersEngine).toBe('kiri');
    expect(s.engines).toEqual([
      { id: 'docker', name: 'Docker Desktop', running: true, footprintMB: 2400 },
      { id: 'kiri', name: 'Kiri', running: true, footprintMB: 637 },
    ]);
    expect(s.warning).toContain('Docker Desktop is still using 2.3G');
  });

  it('no config → Docker Desktop defaults; no warning when one engine runs', async () => {
    const h = await home(null, null);
    const s = engineStatus(h, fams(2400, 0), { socketTarget: null });
    expect(s.cliEngine).toBe('docker');
    expect(s.testcontainersEngine).toBe('docker');
    expect(s.warning).toBeNull();
  });

  it('warns when the CLI and Testcontainers point at different engines', async () => {
    const h = await home({ currentContext: 'kiri' }, null);
    expect(engineStatus(h, fams(0, 600), { socketTarget: null }).warning).toContain('Testcontainers still uses Docker Desktop');
  });
});
