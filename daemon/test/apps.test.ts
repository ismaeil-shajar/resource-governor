import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { buildApps } from '../src/apps.js';
import { Sampler } from '../src/sampler.js';
import { parsePs, parseTop } from '../src/parse.js';
import type { FamilyId, ProcessUsage } from '../src/types.js';
import { startServer } from './helpers.js';

const p = (pid: number, family: FamilyId, mb: number): ProcessUsage =>
  ({ pid, ppid: 1, footprintMB: mb, compressedMB: mb / 2, args: `proc-${pid}`, family });

describe('buildApps', () => {
  it('groups by family, keeps the top N processes, sums exactly', () => {
    const procs = [
      ...Array.from({ length: 15 }, (_, i) => p(i + 1, 'browsers', 100 + i)),
      p(100, 'docker', 50), p(101, 'docker', 30),
    ];
    const apps = buildApps(procs);
    expect(apps.map((a) => a.family)).toEqual(['browsers', 'docker']);
    expect(apps[0].processCount).toBe(15);
    expect(apps[0].processes).toHaveLength(10);
    expect(apps[0].processes[0].footprintMB).toBe(114);
    expect(apps[0].footprintMB).toBe(Array.from({ length: 15 }, (_, i) => 100 + i).reduce((a, b) => a + b));
    expect(apps[1]).toMatchObject({ footprintMB: 80, compressedMB: 40, processCount: 2 });
  });

  it('empty → []', () => expect(buildApps([])).toEqual([]));
});

describe('Sampler.latestProcesses', () => {
  it('lists every process present in both top and ps', async () => {
    const fx = (n: string) => readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8');
    const out: Record<string, string> = { 'hw.memsize': '19327352832', 'kern.memorystatus_vm_pressure_level': '1', 'vm.swapusage': 'total = 0.00M  used = 0.00M  free = 0.00M', vm_stat: fx('vm_stat.txt'), top: fx('top.txt'), ps: fx('ps.txt') };
    const s = new Sampler({ exec: async (cmd, args) => out[cmd === 'sysctl' ? args[1] : cmd] });
    expect(s.latestProcesses()).toEqual([]);
    await s.tick();
    const top = parseTop(out.top); const ps = parsePs(out.ps);
    const both = [...top.keys()].filter((pid) => ps.has(pid)).length;
    expect(s.latestProcesses()).toHaveLength(both);
  });
});

describe('/v1/apps', () => {
  it('503 before the first sample, then families', async () => {
    let list: ProcessUsage[] = [];
    const sampler = { latest: () => null, history: () => [], on: () => {}, latestProcesses: () => list } as any;
    const { call } = await startServer({ sampler });
    expect((await call('GET', '/v1/apps')).status).toBe(503);
    list = [p(1, 'vscode', 10)];
    expect((await (await call('GET', '/v1/apps')).json()).families[0].family).toBe('vscode');
  });
});

describe('buildTopApps', async () => {
  const { buildTopApps } = await import('../src/apps.js');
  const q = (pid: number, args: string, mb: number, family: import('../src/types.js').FamilyId = 'other') =>
    ({ pid, ppid: 1, args, footprintMB: mb, compressedMB: 0, family });
  it('sums helpers per bundle, picks the main executable, protects system apps', () => {
    const apps = buildTopApps([
      q(10, '/Applications/Slack.app/Contents/Frameworks/Slack Helper (Renderer).app/Contents/MacOS/Slack Helper (Renderer) --type=renderer', 900),
      q(11, '/Applications/Slack.app/Contents/MacOS/Slack', 300),
      q(20, '/System/Library/CoreServices/Finder.app/Contents/MacOS/Finder', 200, 'macos'),
      q(30, '/usr/local/bin/node server.js', 500),
      q(50, '/System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal', 100, 'macos'),
      q(40, '/Applications/Visual Studio Code.app/Contents/Frameworks/Code Helper.app/Contents/MacOS/Code Helper', 400, 'vscode'),
    ], (pid) => (pid === 10 ? 25 : 1));
    expect(apps.map((a) => a.name)).toEqual(['Slack', 'Visual Studio Code', 'Finder', 'Terminal']);
    expect(apps[0]).toMatchObject({ bundlePath: '/Applications/Slack.app', memoryMB: 1200, cpu: 26, processCount: 2, mainPid: 11, protected: false });
    expect(apps[1].mainPid).toBe(40);
    expect(apps[2].protected).toBe(true);
    expect(apps.find((a) => a.name === 'Terminal')?.protected).toBe(false);
  });
});
