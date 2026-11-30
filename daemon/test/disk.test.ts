import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claudeFolderFor, DiskScanner, findArtifacts, isInside, parseDf, parseDu } from '../src/disk.js';
import { startServer } from './helpers.js';

const exec = (cmd: string, args: string[]) => new Promise<string>((res, rej) =>
  execFile(cmd, args, (err, out) => (err && !out ? rej(err) : res(out))));

let home: string;
const put = (rel: string, body = 'x'.repeat(4096)) => {
  const p = join(home, rel);
  mkdirSync(join(p, '..'), { recursive: true });
  writeFileSync(p, body);
};
const age = (rel: string, days: number) => {
  const t = (Date.now() - days * 86_400_000) / 1000;
  utimesSync(join(home, rel), t, t);
};

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'gov-disk-'));
  put('projects/web/package.json'); put('projects/web/node_modules/react/index.js');
  put('projects/web/pnpm-lock.yaml');
  put('projects/old/package.json'); put('projects/old/node_modules/lodash/index.js');
  age('projects/old/package.json', 90);
  put('projects/py/pyproject.toml'); put('projects/py/.venv/bin/python');
  put('projects/py/venv-not/venv/file');                       // venv without pyvenv.cfg: not an artifact
  put('projects/rs/Cargo.toml'); put('projects/rs/target/debug/app');
  put('projects/docs/target/notes.md');                        // target without Cargo.toml: not an artifact
  put('projects/web/node_modules/nested/node_modules/x.js');   // inside one already found: not listed twice
  put('.claude/projects/-Users-u-projects-web/s1.jsonl');
  put(`.claude/projects/${claudeFolderFor(join(home, 'projects', 'old'))}/s0.jsonl`);
  age(`.claude/projects/${claudeFolderFor(join(home, 'projects', 'old'))}/s0.jsonl`, 60);
  put('.npm/_cacache/index');
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

describe('parsers', () => {
  it('du and df', () => {
    expect(parseDu('2048\t/a b\n10\t/c\n')).toEqual(new Map([['/a b', 2], ['/c', 10 / 1024]]));
    expect(parseDf('Filesystem 1024-blocks Used Available Capacity\n/dev/disk3s5 482797652 399185812 50590068 89% /x\n'))
      .toEqual({ totalMB: 482797652 / 1024, freeMB: 50590068 / 1024 });
    expect(isInside('/a/b/c', '/a/b')).toBe(true);
    expect(isInside('/a/bc', '/a/b')).toBe(false);
  });
});

describe('findArtifacts', () => {
  it('finds dependency/build folders, needs the right siblings, never descends into one', async () => {
    const found = await findArtifacts([join(home, 'projects')]);
    const rel = found.map((f) => f.path.slice(home.length + 1)).sort();
    expect(rel).toEqual(['projects/old/node_modules', 'projects/py/.venv', 'projects/rs/target', 'projects/web/node_modules']);
  });
});

describe('DiskScanner', () => {
  const scanner = (cwds: string[] = []) => new DiskScanner({ exec, cwds: async () => cwds, home, roots: [join(home, 'projects')], staleDays: 30 });

  it('scans artifacts, caches, Claude storage; flags stale and in-use', async () => {
    const v = await scanner([join(home, 'projects', 'web', 'src')]).scan();
    const by = (suffix: string) => v.items.find((i) => i.path.endsWith(suffix))!;
    expect(by('web/node_modules')).toMatchObject({ kind: 'artifact', label: 'node_modules', owner: 'projects/web', inUse: true, stale: false });
    expect(by('web/node_modules').note).toContain('pnpm');
    expect(by('old/node_modules')).toMatchObject({ inUse: false, stale: true });
    expect(by('web/node_modules').sizeMB).toBeGreaterThan(0);
    expect(v.items.find((i) => i.id === 'cache:npm')).toMatchObject({ kind: 'cache', action: { type: 'command', command: 'npm cache clean --force' } });
    const old = v.items.find((i) => i.kind === 'claude' && i.path.endsWith(claudeFolderFor(join(home, 'projects', 'old'))))!;
    expect(old.stale).toBe(true);
    expect(v.volume?.totalMB).toBeGreaterThan(0);
    expect(v.scanning).toBe(false);
  });

  it('frees by moving to the Trash; refuses in-use and unknown ids', async () => {
    const sc = scanner([join(home, 'projects', 'web')]);
    await sc.scan();
    const old = sc.current().items.find((i) => i.path.endsWith('old/node_modules'))!;
    const r = await sc.free(old.id);
    expect(r.ok).toBe(true);
    expect(existsSync(old.path)).toBe(false);
    expect(readdirSync(join(home, '.Trash')).some((n) => n.startsWith('node_modules (old)'))).toBe(true);
    expect(sc.current().items.some((i) => i.id === old.id)).toBe(false);
    const web = sc.current().items.find((i) => i.path.endsWith('web/node_modules'))!;
    expect(await sc.free(web.id)).toEqual({ ok: false, error: 'in_use' });
    expect(await sc.free('artifact:/etc')).toEqual({ ok: false, error: 'not_found' });
  });

  it('routes', async () => {
    const disk = scanner();
    const { call } = await startServer({ disk });
    expect((await (await call('GET', '/v1/disk')).json()).scannedAt).toBeNull();
    expect((await (await call('POST', '/v1/disk/scan', {})).json()).scanning).toBe(true);
    await disk.scan();
    const v = await (await call('GET', '/v1/disk')).json();
    expect(v.items.length).toBeGreaterThan(3);
    expect((await call('POST', '/v1/disk/free', { id: 'nope' })).status).toBe(404);
    expect((await call('POST', '/v1/disk/free', {})).status).toBe(400);
  });
});

describe('DiskScanner persistence', () => {
  it('the last scan is restored after a restart', async () => {
    let saved: unknown;
    const first = new DiskScanner({ exec, cwds: async () => [], home, roots: [join(home, 'projects')], save: (v) => { saved = v; } });
    await first.scan();
    const second = new DiskScanner({ exec, cwds: async () => [], home, roots: [join(home, 'projects')], load: () => saved as never });
    expect(second.current().items.length).toBe(first.current().items.length);
    expect(second.current().scanning).toBe(false);
  });
});
