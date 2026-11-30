import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { isClaudeBinary } from './classify.js';
import { parseLsofCwd, type ExecLoose } from './sessions.js';
import { treeDeepestFirst, type KillFn } from './tests.js';
import { hostOf } from './hosts.js';
import type { ProcessUsage } from './types.js';

/**
 * Everything listening on a TCP port (processes and Docker containers), with where it runs (repo, branch,
 * worktree, host app, foreground/background), grouped for the Servers screen. Plus the guarded signal API that
 * the Servers, Apps and Sessions screens use to stop, kill, suspend and resume processes.
 */

export type ServerGroup = 'dev' | 'tests' | 'test-containers' | 'docker' | 'claude' | 'apps' | 'system';

export interface ServerEntry {
  /** `p:<pid>` or `c:<container id (12)>`. */
  id: string;
  kind: 'process' | 'container';
  group: ServerGroup;
  /** Short label: command name or container name. */
  name: string;
  /** Full command line or image. */
  detail: string;
  ports: number[];
  /** True when every listening socket is bound to loopback. */
  localOnly: boolean;
  pid: number | null;
  containerId: string | null;
  cwd: string | null;
  repo: string | null;
  branch: string | null;
  /** Orca worktree folder name. */
  worktree: string | null;
  /** App that hosts it (Orca, VS Code, iTerm, Terminal, Ghostty, Warp, Cursor…), null when detached. */
  host: string | null;
  /** Controlling terminal (e.g. ttys012); null = background. */
  tty: string | null;
  background: boolean;
  /** The Claude session that started it. */
  claudePid: number | null;
  /** Whole process tree. */
  memoryMB: number;
  cpu: number;
  uptimeSec: number | null;
  /** Compose project, or Testcontainers session id. */
  project: string | null;
  /** Stopped with SIGSTOP (Suspend); Resume continues it. */
  suspended: boolean;
  /** Why this looks abandoned, or null. */
  orphan: string | null;
  /** Governor refuses to signal it (system process). */
  protected: boolean;
}

export interface Container {
  id: string; name: string; image: string; state: string; status: string;
  ports: number[]; localOnly: boolean;
  compose: { project: string; service: string; workingDir: string | null } | null;
  testSession: string | null;
  /** Seconds since creation, when parseable. */
  ageSec: number | null;
}

// ---------------------------------------------------------------------------------------------- parsers

/** `lsof -nP -iTCP -sTCP:LISTEN -Fpcn` → pid → {command, ports, localOnly}. */
export function parseLsofListen(raw: string): Map<number, { command: string; ports: number[]; localOnly: boolean }> {
  const out = new Map<number, { command: string; ports: Set<number>; localOnly: boolean }>();
  let cur: { command: string; ports: Set<number>; localOnly: boolean } | null = null;
  for (const line of raw.split('\n')) {
    if (line.startsWith('p')) {
      const pid = parseInt(line.slice(1), 10);
      cur = out.get(pid) ?? { command: '', ports: new Set(), localOnly: true };
      out.set(pid, cur);
    } else if (cur && line.startsWith('c')) {
      cur.command = line.slice(1).replace(/\\x20/g, ' ');
    } else if (cur && line.startsWith('n')) {
      const m = /^(.*):(\d+)$/.exec(line.slice(1));
      if (!m) continue;
      cur.ports.add(parseInt(m[2], 10));
      if (!/^(127\.|\[::1\]|localhost)/.test(m[1])) cur.localOnly = false;
    }
  }
  return new Map([...out].map(([pid, v]) => [pid, { command: v.command, ports: [...v.ports].sort((a, b) => a - b), localOnly: v.localOnly }]));
}

export interface PsDetail { cpu: number; tty: string | null; uptimeSec: number | null; suspended: boolean }

/** `ps -axo pid=,pcpu=,stat=,tty=,etime=` → pid → detail. tty null when ??; stat T = stopped; etime [[dd-]hh:]mm:ss. */
export function parsePsDetail(raw: string): Map<number, PsDetail> {
  const out = new Map<number, PsDetail>();
  for (const line of raw.split('\n')) {
    const m = /^\s*(\d+)\s+([\d.]+)\s+(\S+)\s+(\S+)\s+(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)\s*$/.exec(line);
    if (!m) continue;
    const [, pid, cpu, stat, tty, d, h, min, sec] = m;
    out.set(parseInt(pid, 10), {
      cpu: parseFloat(cpu),
      tty: tty === '??' || tty === '-' ? null : tty.startsWith('tty') ? tty : `tty${tty}`,
      uptimeSec: (Number(d ?? 0) * 24 + Number(h ?? 0)) * 3600 + Number(min) * 60 + Number(sec),
      suspended: stat.startsWith('T'),
    });
  }
  return out;
}

function labelMap(labels: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const kv of labels.split(',')) {
    const i = kv.indexOf('=');
    if (i > 0) out.set(kv.slice(0, i), kv.slice(i + 1));
  }
  return out;
}

/** `docker ps --no-trunc --format '{{json .}}'` (one JSON object per line). */
export function parseDockerPs(raw: string, now = Date.now()): Container[] {
  const out: Container[] = [];
  for (const line of raw.split('\n')) {
    if (!line.trim().startsWith('{')) continue;
    let o: Record<string, unknown>;
    try { o = JSON.parse(line); } catch { continue; }
    const s = (k: string) => (typeof o[k] === 'string' ? (o[k] as string) : '');
    const labels = labelMap(s('Labels'));
    const ports = new Set<number>();
    let localOnly = true;
    for (const m of s('Ports').matchAll(/([\d.:[\]]+):(\d+)->/g)) {
      ports.add(parseInt(m[2], 10));
      if (!m[1].startsWith('127.') && m[1] !== '[::1]') localOnly = false;
    }
    if (!ports.size) localOnly = false;
    const created = Date.parse(s('CreatedAt').replace(/ \+(\d{2})(\d{2}) \S+$/, '+$1:$2').replace(' ', 'T'));
    const project = labels.get('com.docker.compose.project');
    out.push({
      id: s('ID').slice(0, 12), name: s('Names'), image: s('Image'), state: s('State'), status: s('Status'),
      ports: [...ports].sort((a, b) => a - b), localOnly,
      compose: project ? {
        project, service: labels.get('com.docker.compose.service') ?? '',
        workingDir: labels.get('com.docker.compose.project.working_dir') ?? null,
      } : null,
      testSession: labels.get('org.testcontainers') === 'true' ? (labels.get('org.testcontainers.session-id') ?? 'unknown') : null,
      ageSec: Number.isNaN(created) ? null : Math.max(0, Math.round((now - created) / 1000)),
    });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------- classification

/** Processes Governor never signals, whatever the caller asks. */
const PROTECTED_ARGS = /^(\/System\/|\/usr\/libexec\/|\/usr\/sbin\/|\/sbin\/|\/Library\/Apple\/)|(^|\/)(launchd|kernel_task|WindowServer|loginwindow|Finder|Dock|SystemUIServer|ControlCenter)( |$)|governord|resource-governor\/daemon\/dist\/main\.js|Governor\.app/;

export function isProtected(p: Pick<ProcessUsage, 'pid' | 'args' | 'family'>, selfPid = process.pid): boolean {
  return p.pid <= 1 || p.pid === selfPid || p.family === 'macos' || p.family === 'security' || PROTECTED_ARGS.test(p.args);
}

export { hostOf } from './hosts.js';

function ancestor(pid: number, byPid: Map<number, ProcessUsage>, test: (p: ProcessUsage) => boolean): ProcessUsage | null {
  const seen = new Set<number>();
  for (let a = byPid.get(pid)?.ppid; a !== undefined && a > 1 && !seen.has(a); a = byPid.get(a)?.ppid) {
    seen.add(a);
    const ap = byPid.get(a);
    if (ap && test(ap)) return ap;
  }
  return null;
}

const isApp = (args: string) => /\/Applications\/[^/]+\.app\/|\.app\/Contents\//.test(args);
const isClaude = (p: ProcessUsage) => (p.family === 'claude-cli' || p.family === 'claude-vscode') && isClaudeBinary(p.args);

function shortName(args: string, fallback: string): string {
  // Outermost bundle, plus the nested helper bundle when there is one: "Visual Studio Code · Code Helper (Plugin)".
  const bundles = [...args.split(/ -/)[0].matchAll(/\/([^/]+)\.app\//g)].map((m) => m[1]);
  const inner = bundles[bundles.length - 1];
  if (bundles.length) return inner !== bundles[0] ? `${bundles[0]} · ${inner}` : bundles[0];
  const parts = args.split(' ');
  const bin = basename(parts[0] ?? '');
  // `node /x/node_modules/.bin/vite` → "node vite"; `python -m http.server` → "python http.server".
  if (/^(node|bun|deno|python3?|ruby|java)$/.test(bin)) {
    const script = parts.slice(1).find((a) => !a.startsWith('-'));
    if (script) return `${bin} ${basename(script).replace(/\.(m?js|ts|py)$/, '')}`;
  }
  return bin || fallback;
}

export interface GitInfo { repo: string | null; branch: string | null; /** Worktree top-level folder. */ root?: string | null }

export interface BuildInput {
  procs: ProcessUsage[];
  listen: ReturnType<typeof parseLsofListen>;
  detail: ReturnType<typeof parsePsDetail>;
  containers: Container[];
  cwd: Map<number, string>;
  git: (dir: string) => GitInfo;
  dirExists?: (dir: string) => boolean;
  /** Pids of running test roots, to flag Testcontainers left behind. */
  testsRunning: boolean;
  selfPid?: number;
}

const TEST_CONTAINER_ORPHAN_SEC = 15 * 60;

export function buildServers(input: BuildInput): ServerEntry[] {
  const { procs, listen, detail, containers, cwd, git } = input;
  const dirExists = input.dirExists ?? existsSync;
  const byPid = new Map(procs.map((p) => [p.pid, p]));
  const containerPorts = new Set(containers.flatMap((c) => c.ports));
  const out: ServerEntry[] = [];

  for (const [pid, l] of listen) {
    // Not sampled yet (started in the last few seconds): without its command line and parents it would be
    // misfiled (e.g. Claude's binary is named after its version, "2.1.332"). It shows up on the next scan.
    const p = byPid.get(pid);
    if (!p) continue;
    // Docker Desktop / Kiri forward container ports from their own process: show the container instead.
    if ((p.family === 'docker' || p.family === 'kiri') && l.ports.every((port) => containerPorts.has(port))) continue;
    const d = detail.get(pid);
    const dir = cwd.get(pid) ?? null;
    const g = dir ? git(dir) : { repo: null, branch: null };
    const host = hostOf(pid, byPid);
    const claude = ancestor(pid, byPid, isClaude);
    const testRoot = p.family === 'tests' ? p : ancestor(pid, byPid, (a) => a.family === 'tests');
    const tree = treeDeepestFirst(pid, procs);
    const group: ServerGroup = testRoot ? 'tests'
      : p.family === 'claude-cli' || p.family === 'claude-vscode' || p.family === 'mcp' ? 'claude'
      : p.family === 'docker' || p.family === 'kiri' ? 'docker'
      : p.family === 'macos' || p.family === 'security' ? 'system'
      : g.repo || (d?.tty && !isApp(p.args)) ? 'dev'
      : isApp(p.args) ? 'apps' : 'system';
    let orphan: string | null = null;
    if (group === 'dev' || group === 'tests') {
      if (dir && !dirExists(dir)) orphan = 'its folder was deleted';
      else if (p.ppid === 1 && !d?.tty && g.repo) orphan = 'detached — the terminal that started it is gone';
    }
    out.push({
      id: `p:${pid}`, kind: 'process', group, name: shortName(p.args, l.command), detail: p.args,
      ports: l.ports, localOnly: l.localOnly, pid, containerId: null,
      cwd: dir, repo: g.repo, branch: g.branch,
      worktree: host === 'Orca' && dir ? basename(dir) : null,
      host, tty: d?.tty ?? null, background: !d?.tty, claudePid: claude?.pid ?? null,
      memoryMB: tree.reduce((s, x) => s + x.footprintMB, 0) || p.footprintMB, cpu: d?.cpu ?? 0,
      uptimeSec: d?.uptimeSec ?? null, project: null, suspended: d?.suspended ?? false, orphan, protected: isProtected(p, input.selfPid),
    });
  }

  for (const c of containers) {
    const isTest = c.testSession !== null || /test/i.test(c.compose?.project ?? '');
    const dir = c.compose?.workingDir ?? null;
    const g = dir ? git(dir) : { repo: null, branch: null };
    const orphan = c.testSession !== null && !input.testsRunning && (c.ageSec ?? 0) > TEST_CONTAINER_ORPHAN_SEC
      ? 'test container with no test running' : null;
    out.push({
      id: `c:${c.id}`, kind: 'container', group: isTest ? 'test-containers' : 'docker',
      name: c.compose ? `${c.compose.service}` : c.name, detail: c.image,
      ports: c.ports, localOnly: c.localOnly, pid: null, containerId: c.id,
      cwd: dir, repo: g.repo ?? (c.compose?.project ?? null), branch: g.branch, worktree: null,
      host: null, tty: null, background: true, claudePid: null, memoryMB: 0, cpu: 0,
      uptimeSec: c.ageSec, project: c.compose?.project ?? (c.testSession ? `testcontainers ${c.testSession}` : null),
      suspended: c.state === 'paused', orphan, protected: false,
    });
  }

  const order: ServerGroup[] = ['dev', 'tests', 'test-containers', 'docker', 'claude', 'apps', 'system'];
  return out.sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group) || (a.ports[0] ?? 0) - (b.ports[0] ?? 0));
}

// ---------------------------------------------------------------------------------------------- signals

export type SignalAction = 'stop' | 'kill' | 'suspend' | 'resume';
export const SIGNAL_ACTIONS: SignalAction[] = ['stop', 'kill', 'suspend', 'resume'];
const SIGNALS: Record<SignalAction, NodeJS.Signals> = { stop: 'SIGTERM', kill: 'SIGKILL', suspend: 'SIGSTOP', resume: 'SIGCONT' };

export type SignalResult =
  | { ok: true; signalled: number[] }
  | { ok: false; error: 'not_found' | 'protected' | 'changed' | 'not_permitted' };

/**
 * Signal a process (and by default its whole tree, children first; resume goes parents first).
 * `expectArgs` guards against pid reuse: when given, the current command line must match.
 * Protected descendants are skipped, never signalled.
 */
export function signalProcess(
  pid: number, action: SignalAction, procs: ProcessUsage[],
  opts: { kill: KillFn; tree?: boolean; expectArgs?: string; selfPid?: number },
): SignalResult {
  const p = procs.find((x) => x.pid === pid);
  if (!p) return { ok: false, error: 'not_found' };
  if (opts.expectArgs !== undefined && opts.expectArgs !== p.args) return { ok: false, error: 'changed' };
  if (isProtected(p, opts.selfPid)) return { ok: false, error: 'protected' };
  let targets = opts.tree === false ? [p] : treeDeepestFirst(pid, procs).filter((x) => !isProtected(x, opts.selfPid));
  if (action === 'resume') targets = [...targets].reverse();
  const signalled: number[] = [];
  for (const t of targets) {
    try {
      opts.kill(t.pid, SIGNALS[action]);
      signalled.push(t.pid);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ESRCH') continue;
      if (code === 'EPERM') { if (t.pid === pid) return { ok: false, error: 'not_permitted' }; continue; }
      throw err;
    }
  }
  return { ok: true, signalled };
}

export type ContainerAction = 'stop' | 'restart' | 'kill' | 'remove';
export const CONTAINER_ACTIONS: ContainerAction[] = ['stop', 'restart', 'kill', 'remove'];
export const containerArgs = (action: ContainerAction, id: string): string[] =>
  action === 'remove' ? ['rm', '-f', id] : [action, id];

// ---------------------------------------------------------------------------------------------- scanner

const DOCKER_CANDIDATES = [
  '/usr/local/bin/docker', '/opt/homebrew/bin/docker', join(homedir(), '.docker', 'bin', 'docker'),
  '/Applications/Docker.app/Contents/Resources/bin/docker', join(homedir(), '.kiri', 'bin', 'docker'),
];

/** launchd's PATH has no docker; find the CLI once. */
export function findDocker(exists: (p: string) => boolean = existsSync): string | null {
  return DOCKER_CANDIDATES.find(exists) ?? null;
}

/** Periodic port / container / cwd / git scan (lsof + ps + docker ps per scan; git results cached). */
export class ServerScanner {
  private readonly exec: ExecLoose;
  private readonly now: () => number;
  private readonly intervalMs: number;
  private readonly docker: string | null;
  private readonly gitTtlMs: number;
  private readonly gitCache = new Map<string, { at: number; info: GitInfo }>();
  private listen: ReturnType<typeof parseLsofListen> = new Map();
  private detail: ReturnType<typeof parsePsDetail> = new Map();
  private containers: Container[] = [];
  private cwd = new Map<number, string>();
  private scanning = false;
  private lastScan: number | null = null;

  constructor(opts: { exec: ExecLoose; now?: () => number; intervalMs?: number; docker?: string | null; gitTtlMs?: number }) {
    this.exec = opts.exec;
    this.now = opts.now ?? Date.now;
    this.intervalMs = opts.intervalMs ?? 10_000;
    this.docker = opts.docker === undefined ? findDocker() : opts.docker;
    this.gitTtlMs = opts.gitTtlMs ?? 30_000;
  }

  /** Scan when due. `force` scans now (after an action, so the list reflects it). */
  async maybeScan(procs: ProcessUsage[], force = false): Promise<void> {
    const now = this.now();
    if (this.scanning || (!force && this.lastScan !== null && now - this.lastScan < this.intervalMs)) return;
    this.scanning = true;
    try {
      const engineUp = procs.some((p) => p.family === 'docker' || p.family === 'kiri');
      const [lsof, ps, dps] = await Promise.all([
        this.exec('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-Fpcn']).catch(() => ''),
        this.exec('ps', ['-axo', 'pid=,pcpu=,stat=,tty=,etime=']).catch(() => ''),
        engineUp && this.docker ? this.exec(this.docker, ['ps', '--no-trunc', '--format', '{{json .}}']).catch(() => '') : Promise.resolve(''),
      ]);
      this.listen = parseLsofListen(lsof);
      this.detail = parsePsDetail(ps);
      this.containers = parseDockerPs(dps, now);
      const pids = [...this.listen.keys()];
      this.cwd = pids.length
        ? parseLsofCwd(await this.exec('lsof', ['-a', '-d', 'cwd', '-Fn', '-p', pids.join(',')]).catch(() => ''))
        : new Map();
      const dirs = new Set([...this.cwd.values(), ...this.containers.flatMap((c) => (c.compose?.workingDir ? [c.compose.workingDir] : []))]);
      for (const dir of dirs) await this.refreshGit(dir, now);
      this.lastScan = now;
    } finally {
      this.scanning = false;
    }
  }

  current(procs: ProcessUsage[]): ServerEntry[] {
    return buildServers({
      procs, listen: this.listen, detail: this.detail, containers: this.containers, cwd: this.cwd,
      git: (d) => this.gitCache.get(d)?.info ?? { repo: null, branch: null },
      testsRunning: procs.some((p) => p.family === 'tests'),
    });
  }

  /** Per-pid cpu / tty / uptime from the last scan, for other screens. */
  details(): ReturnType<typeof parsePsDetail> { return this.detail; }

  containerIds(): string[] { return this.containers.map((c) => c.id); }

  dockerPath(): string | null { return this.docker; }

  lastScanAt(): number | null { return this.lastScan; }

  /** Git info for any folders (cached like the scan's own lookups). */
  async gitFor(dirs: string[]): Promise<Map<string, GitInfo>> {
    const now = this.now();
    for (const d of new Set(dirs)) await this.refreshGit(d, now);
    return new Map([...new Set(dirs)].map((d) => [d, this.gitCache.get(d)?.info ?? { repo: null, branch: null, root: null }]));
  }

  private async refreshGit(dir: string, now: number): Promise<void> {
    const hit = this.gitCache.get(dir);
    if (hit && now - hit.at < this.gitTtlMs) return;
    const [common, branch, top] = await Promise.all([
      this.exec('git', ['-C', dir, 'rev-parse', '--path-format=absolute', '--git-common-dir']).catch(() => ''),
      this.exec('git', ['-C', dir, 'rev-parse', '--abbrev-ref', 'HEAD']).catch(() => ''),
      this.exec('git', ['-C', dir, 'rev-parse', '--show-toplevel']).catch(() => ''),
    ]);
    const c = common.trim();
    const b = branch.trim();
    this.gitCache.set(dir, { at: now, info: {
      repo: c ? basename(dirname(c)) : null, branch: c && b ? (b === 'HEAD' ? 'detached' : b) : null, root: c ? top.trim() || null : null,
    } });
  }
}
