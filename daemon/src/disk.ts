import { existsSync } from 'node:fs';
import { lstat, mkdir, readdir, rename, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, sep } from 'node:path';
import type { ExecLoose } from './sessions.js';

/**
 * Disk view for development leftovers: build/dependency folders in projects (node_modules, .venv, .next,
 * target…), tool caches (npm, pnpm, uv, pip, Playwright, Homebrew, Docker), old Node versions, and Claude Code
 * storage. Folders are moved to the Trash (recoverable); caches are cleared with the tool's own command.
 */

export type DiskKind = 'artifact' | 'cache' | 'claude' | 'runtime';

export interface DiskItem {
  /** Stable id: `<kind>:<path>` (or `cache:<name>`). Actions refer to it; the daemon only acts on scanned ids. */
  id: string;
  kind: DiskKind;
  /** What it is: "node_modules", "Python venv", "npm cache", "Claude transcripts"… */
  label: string;
  path: string;
  /** Project / repo folder name, or the tool. */
  owner: string;
  sizeMB: number;
  /** Last time the owning project (or the item itself) was changed, epoch ms. */
  lastUsedAt: number | null;
  /** A running process works inside it right now. */
  inUse: boolean;
  /** Unused for longer than the stale threshold and not in use. */
  stale: boolean;
  /** How it can be freed: move to Trash, or a command. Null = show only. */
  action: { type: 'trash' } | { type: 'command'; command: string; note: string } | null;
  /** Caveat shown before acting. */
  note: string | null;
}

export interface DiskView {
  scannedAt: number | null;
  scanning: boolean;
  scanMs: number | null;
  volume: { totalMB: number; freeMB: number } | null;
  items: DiskItem[];
  roots: string[];
  staleDays: number;
}

/** Folder name → label. Only dependency / build output that a reinstall or rebuild recreates. */
const ARTIFACTS: Record<string, string> = {
  node_modules: 'node_modules', '.venv': 'Python venv', venv: 'Python venv', '.next': 'Next.js build',
  '.turbo': 'Turborepo cache', '.nuxt': 'Nuxt build', '.svelte-kit': 'SvelteKit build', '.parcel-cache': 'Parcel cache',
  '.pytest_cache': 'pytest cache', '.mypy_cache': 'mypy cache', '.ruff_cache': 'ruff cache', '.tox': 'tox envs',
  '.gradle': 'Gradle cache', target: 'Rust/Java build', 'Pods': 'CocoaPods', '.dart_tool': 'Dart tool cache',
};
/** `target` only counts when it sits next to Cargo.toml / pom.xml; `venv` only with pyvenv.cfg inside. */
const NEEDS_SIBLING: Record<string, string[]> = { target: ['Cargo.toml', 'pom.xml', 'build.gradle'], Pods: ['Podfile'] };
const SKIP_DIRS = new Set(['.git', 'Library', '.Trash', 'Applications', 'Movies', 'Music', 'Pictures']);
const MAX_DEPTH = 7;

export interface Walker {
  readdir: (dir: string) => Promise<Array<{ name: string; isDir: boolean }>>;
  exists: (p: string) => boolean;
}

const fsWalker: Walker = {
  readdir: async (dir) => (await readdir(dir, { withFileTypes: true }).catch(() => []))
    .map((d) => ({ name: d.name, isDir: d.isDirectory() && !d.isSymbolicLink() })),
  exists: existsSync,
};

/** Artifact folders under `roots` (never descends into one it found). */
export async function findArtifacts(roots: string[], w: Walker = fsWalker): Promise<Array<{ path: string; label: string; project: string }>> {
  const out: Array<{ path: string; label: string; project: string }> = [];
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > MAX_DEPTH) return;
    const entries = await w.readdir(dir);
    const names = new Set(entries.map((e) => e.name));
    for (const e of entries) {
      if (!e.isDir || SKIP_DIRS.has(e.name)) continue;
      const p = join(dir, e.name);
      const label = ARTIFACTS[e.name];
      const siblingOk = !NEEDS_SIBLING[e.name] || NEEDS_SIBLING[e.name].some((s) => names.has(s));
      const venvOk = e.name !== 'venv' || w.exists(join(p, 'pyvenv.cfg'));
      if (label && siblingOk && venvOk) { out.push({ path: p, label, project: dir }); continue; }
      if (e.name.startsWith('.') && e.name !== '.github') continue;
      await walk(p, depth + 1);
    }
  };
  for (const r of roots) await walk(r, 0);
  return out;
}

/** `du -sk a b c` → path → MB. */
export function parseDu(raw: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const line of raw.split('\n')) {
    const m = /^(\d+)\t(.+)$/.exec(line);
    if (m) out.set(m[2], parseInt(m[1], 10) / 1024);
  }
  return out;
}

/** `df -k <path>` → total / free MB. */
export function parseDf(raw: string): { totalMB: number; freeMB: number } | null {
  const line = raw.trim().split('\n')[1];
  const parts = line?.trim().split(/\s+/);
  if (!parts || parts.length < 4) return null;
  return { totalMB: parseInt(parts[1], 10) / 1024, freeMB: parseInt(parts[3], 10) / 1024 };
}

/** True when `dir` is `root` or inside it. */
export const isInside = (dir: string, root: string) => dir === root || dir.startsWith(root.endsWith(sep) ? root : root + sep);

export interface CacheSpec { name: string; label: string; path: string; command: string | null; note: string }

export function cacheSpecs(home = homedir()): CacheSpec[] {
  return [
    { name: 'npm', label: 'npm cache', path: join(home, '.npm', '_cacache'), command: 'npm cache clean --force', note: 'Packages download again on the next install.' },
    { name: 'pnpm-store', label: 'pnpm store', path: join(home, 'Library', 'pnpm', 'store'), command: 'pnpm store prune', note: 'Removes only packages no project references.' },
    { name: 'pnpm-cache', label: 'pnpm metadata cache', path: join(home, 'Library', 'Caches', 'pnpm'), command: 'pnpm cache delete', note: 'Metadata downloads again.' },
    { name: 'uv', label: 'uv cache', path: join(home, '.cache', 'uv'), command: 'uv cache prune', note: 'Removes unused entries only.' },
    { name: 'pip', label: 'pip cache', path: join(home, 'Library', 'Caches', 'pip'), command: 'pip3 cache purge', note: 'Wheels download again.' },
    { name: 'playwright', label: 'Playwright browsers', path: join(home, 'Library', 'Caches', 'ms-playwright'), command: null, note: 'Old browser versions; npx playwright install restores.' },
    { name: 'homebrew', label: 'Homebrew downloads', path: join(home, 'Library', 'Caches', 'Homebrew'), command: 'brew cleanup --prune=all', note: 'Old bottles and downloads.' },
    { name: 'xcode', label: 'Xcode DerivedData', path: join(home, 'Library', 'Developer', 'Xcode', 'DerivedData'), command: null, note: 'Rebuilt on the next build.' },
    { name: 'yarn', label: 'Yarn cache', path: join(home, 'Library', 'Caches', 'Yarn'), command: 'yarn cache clean', note: 'Packages download again.' },
    { name: 'bun', label: 'Bun cache', path: join(home, '.bun', 'install', 'cache'), command: 'bun pm cache rm', note: 'Packages download again.' },
    { name: 'docker', label: 'Docker (images, build cache, volumes)', path: join(home, 'Library', 'Containers', 'com.docker.docker'), command: 'docker builder prune -af && docker image prune -af', note: 'Removes build cache and images no container uses. Volumes are kept. The VM disk file shrinks only after Docker compacts it.' },
  ];
}

/** Recursive newest mtime under a folder (bounded; for Claude transcript folders). */
async function newestMtime(dir: string, limit = 2000): Promise<number | null> {
  let newest: number | null = null;
  let seen = 0;
  const walk = async (d: string): Promise<void> => {
    for (const e of await readdir(d, { withFileTypes: true }).catch(() => [])) {
      if (++seen > limit) return;
      const p = join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else {
        const s = await lstat(p).catch(() => null);
        if (s && (newest === null || s.mtimeMs > newest)) newest = s.mtimeMs;
      }
    }
  };
  await walk(dir);
  return newest;
}

/** Last activity of a project: newest of .git/index (or worktree .git file), lockfiles and manifests. */
async function projectActivity(dir: string): Promise<number | null> {
  let newest: number | null = null;
  for (const f of ['.git/index', '.git', 'package.json', 'pnpm-lock.yaml', 'package-lock.json', 'yarn.lock', 'pyproject.toml', 'uv.lock', 'requirements.txt', 'Cargo.toml']) {
    const s = await stat(join(dir, f)).catch(() => null);
    if (s && (newest === null || s.mtimeMs > newest)) newest = s.mtimeMs;
  }
  return newest;
}

/** Claude's project folder name: cwd with every non-alphanumeric character turned into "-". */
export const claudeFolderFor = (cwd: string) => cwd.replace(/[^a-zA-Z0-9]/g, '-');

export interface DiskScannerOpts {
  exec: ExecLoose;
  /** cwd of every running process (for "in use"). */
  cwds: () => Promise<string[]>;
  roots?: string[];
  staleDays?: number;
  home?: string;
  now?: () => number;
  /** Last scan result, kept across daemon restarts. */
  load?: () => DiskView | undefined;
  save?: (v: DiskView) => void;
}

const DAY = 86_400_000;

export class DiskScanner {
  private view: DiskView;
  private readonly opts: Required<Omit<DiskScannerOpts, 'roots' | 'staleDays' | 'load' | 'save'>> & { roots: string[]; staleDays: number };
  private readonly save: (v: DiskView) => void;

  constructor(o: DiskScannerOpts) {
    const home = o.home ?? homedir();
    const roots = (o.roots ?? ['projects', 'orca', 'CascadeProjects', 'Documents/GitHub', 'code', 'src', 'dev', 'work'].map((r) => join(home, r)))
      .filter((r) => existsSync(r));
    this.opts = { exec: o.exec, cwds: o.cwds, home, now: o.now ?? Date.now, roots, staleDays: o.staleDays ?? 30 };
    this.save = o.save ?? (() => {});
    const saved = o.load?.();
    this.view = saved?.scannedAt ? { ...saved, scanning: false, roots, staleDays: this.opts.staleDays }
      : { scannedAt: null, scanning: false, scanMs: null, volume: null, items: [], roots, staleDays: this.opts.staleDays };
  }

  current(): DiskView { return this.view; }

  /** Full scan (tens of seconds on a large tree). Concurrent calls share one scan. */
  private inflight: Promise<DiskView> | null = null;
  scan(): Promise<DiskView> {
    this.inflight ??= this.doScan().finally(() => { this.inflight = null; });
    return this.inflight;
  }

  private async du(paths: string[]): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    for (let i = 0; i < paths.length; i += 200) {
      const chunk = paths.slice(i, i + 200);
      for (const [k, v] of parseDu(await this.opts.exec('du', ['-sk', ...chunk]).catch(() => ''))) out.set(k, v);
    }
    return out;
  }

  private async doScan(): Promise<DiskView> {
    const { home, now, roots, staleDays } = this.opts;
    const started = now();
    this.view = { ...this.view, scanning: true };
    try {
      const cwds = await this.opts.cwds().catch(() => [] as string[]);
      const used = (dir: string) => cwds.some((c) => isInside(c, dir));
      const items: DiskItem[] = [];
      const staleAfter = staleDays * DAY;

      // 1. project artifacts
      const found = await findArtifacts(roots);
      const sizes = await this.du(found.map((f) => f.path));
      const activity = new Map<string, number | null>();
      for (const f of found) if (!activity.has(f.project)) activity.set(f.project, await projectActivity(f.project));
      for (const f of found) {
        const last = activity.get(f.project) ?? null;
        const inUse = used(f.project);
        const rel = relative(home, f.project);
        items.push({
          id: `artifact:${f.path}`, kind: 'artifact', label: f.label, path: f.path, owner: rel || basename(f.project),
          sizeMB: sizes.get(f.path) ?? 0, lastUsedAt: last, inUse,
          stale: !inUse && last !== null && now() - last > staleAfter,
          action: { type: 'trash' },
          note: f.label === 'node_modules' && existsSync(join(f.project, 'pnpm-lock.yaml'))
            ? 'pnpm hard-links packages from its store: most space comes back after "pnpm store prune".' : null,
        });
      }

      // 2. tool caches
      const specs = cacheSpecs(home).filter((c) => existsSync(c.path));
      const cacheSizes = await this.du(specs.map((c) => c.path));
      for (const c of specs) {
        const s = await stat(c.path).catch(() => null);
        items.push({
          id: `cache:${c.name}`, kind: 'cache', label: c.label, path: c.path, owner: c.name, sizeMB: cacheSizes.get(c.path) ?? 0,
          lastUsedAt: s?.mtimeMs ?? null, inUse: false, stale: false,
          action: c.command ? { type: 'command', command: c.command, note: c.note } : { type: 'trash' }, note: c.note,
        });
      }

      // 3. old Node versions (nvm): all but the newest of each major and the one running Governor
      const nvmDir = join(home, '.nvm', 'versions', 'node');
      const versions = (await readdir(nvmDir).catch(() => [] as string[])).filter((v) => /^v\d+\.\d+\.\d+$/.test(v));
      const newestPerMajor = new Map<string, string>();
      const cmp = (a: string, b: string) => a.slice(1).split('.').map(Number).reduce((r, n, i) => r || n - Number(b.slice(1).split('.')[i]), 0);
      for (const v of versions) { const m = v.split('.')[0]; if (!newestPerMajor.has(m) || cmp(v, newestPerMajor.get(m)!) > 0) newestPerMajor.set(m, v); }
      const old = versions.filter((v) => newestPerMajor.get(v.split('.')[0]) !== v && !process.execPath.includes(`/${v}/`));
      const nodeSizes = await this.du(old.map((v) => join(nvmDir, v)));
      for (const v of old) {
        const p = join(nvmDir, v);
        items.push({ id: `runtime:${p}`, kind: 'runtime', label: `Node ${v}`, path: p, owner: 'nvm', sizeMB: nodeSizes.get(p) ?? 0,
          lastUsedAt: (await stat(p).catch(() => null))?.mtimeMs ?? null, inUse: used(p), stale: true,
          action: { type: 'trash' }, note: `A newer ${v.split('.')[0]} is installed.` });
      }

      // 4. Claude Code storage: transcripts per project, plus other big folders
      const cproj = join(home, '.claude', 'projects');
      const folders = (await readdir(cproj, { withFileTypes: true }).catch(() => [])).filter((d) => d.isDirectory()).map((d) => join(cproj, d.name));
      const csizes = await this.du(folders);
      const live = new Set(cwds.map(claudeFolderFor));
      for (const f of folders) {
        const last = await newestMtime(f);
        const inUse = live.has(basename(f));
        items.push({ id: `claude:${f}`, kind: 'claude', label: 'Claude transcripts', path: f,
          owner: basename(f).replace(/^-Users-[^-]+-/, '~/').replace(/-/g, '/'), sizeMB: csizes.get(f) ?? 0, lastUsedAt: last, inUse,
          stale: !inUse && last !== null && now() - last > staleAfter, action: { type: 'trash' },
          note: 'Sessions here can no longer be resumed (claude --resume), and this project\'s Claude memory notes go with it.' });
      }
      for (const name of ['plugins', 'security', 'file-history', 'debug', 'shell-snapshots', 'paste-cache']) {
        const p = join(home, '.claude', name);
        if (!existsSync(p)) continue;
        const sz = (await this.du([p])).get(p) ?? 0;
        if (sz < 50) continue;
        items.push({ id: `claude:${p}`, kind: 'claude', label: `Claude ${name}`, path: p, owner: '~/.claude', sizeMB: sz,
          lastUsedAt: (await stat(p).catch(() => null))?.mtimeMs ?? null, inUse: true, stale: false, action: null,
          note: name === 'plugins' ? 'Managed by Claude Code (/plugin).' : 'Managed by Claude Code.' });
      }

      const volume = parseDf(await this.opts.exec('df', ['-k', home]).catch(() => ''));
      items.sort((a, b) => b.sizeMB - a.sizeMB);
      this.view = { scannedAt: now(), scanning: false, scanMs: now() - started, volume, items, roots, staleDays };
      this.save(this.view);
      return this.view;
    } catch (err) {
      this.view = { ...this.view, scanning: false };
      throw err;
    }
  }

  /** Free one scanned item. Folders go to ~/.Trash (recoverable); caches run their own command. */
  async free(id: string): Promise<{ ok: true; freedMB: number; message: string } | { ok: false; error: 'not_found' | 'in_use' | 'no_action' | 'failed'; message?: string }> {
    const item = this.view.items.find((i) => i.id === id);
    if (!item) return { ok: false, error: 'not_found' };
    if (!item.action) return { ok: false, error: 'no_action' };
    if (item.inUse && item.kind !== 'cache') return { ok: false, error: 'in_use' };
    try {
      if (item.action.type === 'trash') {
        const trash = join(this.opts.home, '.Trash');
        await mkdir(trash, { recursive: true });
        const name = `${basename(item.path)} (${basename(dirname(item.path))}) ${new Date(this.opts.now()).toISOString().replace(/[:.]/g, '-')}`;
        await rename(item.path, join(trash, name));
        this.view = { ...this.view, items: this.view.items.filter((i) => i.id !== id) };
        return { ok: true, freedMB: item.sizeMB, message: `Moved to Trash: ${name}` };
      }
      // Login shell so nvm / Homebrew / pnpm are on PATH (launchd's PATH has none of them).
      const out = await this.opts.exec('/bin/zsh', ['-lc', item.action.command]);
      const after = (await this.du([item.path])).get(item.path) ?? item.sizeMB;
      this.view = { ...this.view, items: this.view.items.map((i) => (i.id === id ? { ...i, sizeMB: after } : i)) };
      return { ok: true, freedMB: Math.max(0, item.sizeMB - after), message: out.trim().split('\n').slice(-1)[0] ?? 'done' };
    } catch (err) {
      return { ok: false, error: 'failed', message: String((err as Error).message).slice(0, 300) };
    }
  }
}
