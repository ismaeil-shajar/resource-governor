import type { FamilyId, ProcessUsage } from './types.js';

export interface AppFamily {
  family: FamilyId; processCount: number; footprintMB: number; compressedMB: number; processes: ProcessUsage[];
}

/** Per-family totals with each family's largest processes; families with no processes are omitted. */
export function buildApps(procs: ProcessUsage[], perFamily = 10): AppFamily[] {
  const by = new Map<FamilyId, AppFamily>();
  for (const p of procs) {
    const f = by.get(p.family) ?? { family: p.family, processCount: 0, footprintMB: 0, compressedMB: 0, processes: [] };
    f.processCount++;
    f.footprintMB += p.footprintMB;
    f.compressedMB += p.compressedMB;
    f.processes.push(p);
    by.set(p.family, f);
  }
  return [...by.values()]
    .map((f) => ({ ...f, processes: f.processes.sort((a, b) => b.footprintMB - a.footprintMB).slice(0, perFamily) }))
    .sort((a, b) => b.footprintMB - a.footprintMB);
}

export interface TopApp {
  /** Outermost bundle path, e.g. /Applications/Slack.app; or the binary for non-bundled programs. */
  bundlePath: string;
  name: string;
  memoryMB: number;
  cpu: number;
  processCount: number;
  /** The app's own executable (bundle/Contents/MacOS/…), else its largest process. */
  mainPid: number;
  family: FamilyId;
  /** System / security software or Governor itself: no Quit button. */
  protected: boolean;
}

const BUNDLE = /^(.*?\/[^/]+\.app)(?=\/)/;
/** /System/Library is macOS itself; /System/Applications holds user apps (Terminal, Safari, Mail) that may be quit. */
const PROTECTED_APP = /^\/System\/Library\/|\/Finder\.app$|\/Governor\.app$|\/Dock\.app$|\/loginwindow\.app$/;

/** Processes grouped per application bundle (all its helpers summed), largest first. */
export function buildTopApps(procs: ProcessUsage[], cpuOf: (pid: number) => number = () => 0, limit = 40): TopApp[] {
  const by = new Map<string, TopApp & { mainMB: number }>();
  for (const p of procs) {
    const path = BUNDLE.exec(p.args)?.[1];
    if (!path) continue;
    const a = by.get(path) ?? {
      bundlePath: path, name: path.split('/').pop()!.replace(/\.app$/, ''), memoryMB: 0, cpu: 0, processCount: 0,
      mainPid: p.pid, family: p.family, protected: PROTECTED_APP.test(path) || p.family === 'security', mainMB: -1,
    };
    a.memoryMB += p.footprintMB;
    a.cpu += cpuOf(p.pid);
    a.processCount++;
    const isMain = p.args.startsWith(`${path}/Contents/MacOS/`);
    // Prefer the bundle's own executable; among several, the largest.
    if ((isMain && (a.mainMB < 0 || p.footprintMB > a.mainMB)) || (a.mainMB < 0 && p.footprintMB > (procs.find((x) => x.pid === a.mainPid)?.footprintMB ?? 0))) {
      a.mainPid = p.pid;
      if (isMain) a.mainMB = p.footprintMB;
    }
    by.set(path, a);
  }
  return [...by.values()].map(({ mainMB: _m, ...a }) => a).sort((a, b) => b.memoryMB - a.memoryMB).slice(0, limit);
}
