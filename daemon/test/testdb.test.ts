import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TestDbPool, type TestDbBackend, type TestDbState } from '../src/testdb.js';
import type { RepoProfile } from '../src/testdb-detect.js';

function fakeBackend() {
  const dbs = new Set<string>();
  const calls: string[] = [];
  let running = false;
  const b: TestDbBackend & { calls: string[]; dbs: Set<string> } = {
    calls, dbs,
    async start() { if (!running) calls.push('start'); running = true; return { pg: { port: 54329, user: 'postgres', password: 'pw' }, redis: { port: 63799, password: 'rp' } }; },
    async stop() { calls.push('stop'); running = false; },
    async status() { return { installed: { postgres: '18', redis: '7' }, postgres: { running, port: 54329 }, redis: { running, port: 63799 } }; },
    async listDatabases(prefix) { return [...dbs].filter((d) => d.startsWith(prefix)); },
    async createTemplate(name, files) { calls.push(`template ${name} ${files.length}`); await new Promise((r) => setTimeout(r, 10)); dbs.add(name); },
    async clone(name, tpl) { calls.push(`clone ${name} ${tpl.slice(0, 8)}`); dbs.add(name); },
    async drop(name) { calls.push(`drop ${name}`); dbs.delete(name); },
    async flushRedis(i) { calls.push(`flush ${i}`); },
  };
  return b;
}

const PROFILE: RepoProfile = { postgres: true, redis: true, seeds: ['seed.sql'], scripts: ['test:e2e'], configs: [] };

function setup(opts: { alive?: Set<number>; now?: { t: number }; state?: TestDbState } = {}) {
  const cwd = mkdtempSync(join(tmpdir(), 'wt-'));
  mkdirSync(cwd, { recursive: true });
  writeFileSync(join(cwd, 'seed.sql'), 'create table t();');
  const backend = fakeBackend();
  const alive = opts.alive ?? new Set([100, 200]);
  const clock = opts.now ?? { t: 1000 };
  let saved: TestDbState | undefined = opts.state;
  const pool = new TestDbPool({
    backend, isAlive: (p) => alive.has(p), load: () => saved, save: (s) => { saved = structuredClone(s); },
    now: () => clock.t, detect: () => PROFILE,
  });
  return { pool, backend, cwd, alive, clock, saved: () => saved };
}

describe('TestDbPool', () => {
  it('leases a cloned database and a Redis number with env pointing at them', async () => {
    const { pool, backend, cwd } = setup();
    const r = (await pool.lease({ repo: 'svc', cwd, pid: 100, command: 'pnpm test:e2e' }))!;
    expect(r.lease.database).toMatch(/^gov_lease_[0-9a-f]{10}$/);
    expect(r.lease.redisIndex).toBe(1);
    expect(r.lease.env.DB_NAME).toBe(r.lease.database);
    expect(r.lease.env.REDIS_QUEUE_URL).toBe('redis://:rp@127.0.0.1:63799/1');
    expect(backend.calls.filter((c) => c.startsWith('template'))).toHaveLength(1);
  });

  it('does nothing for commands that do not start containers, or repos switched off', async () => {
    const { pool, backend, cwd } = setup();
    expect(await pool.lease({ repo: 'svc', cwd, pid: 100, command: 'pnpm test' })).toBeNull();
    pool.setRepoEnabled('svc', false);
    expect(await pool.lease({ repo: 'svc', cwd, pid: 100, command: 'pnpm test:e2e' })).toBeNull();
    expect(backend.calls).toEqual([]);
  });

  it('builds a template once even when runs start together, and gives each its own Redis number', async () => {
    const { pool, backend, cwd } = setup();
    const [a, b] = await Promise.all([
      pool.lease({ repo: 'svc', cwd, pid: 100, command: 'pnpm test:e2e' }),
      pool.lease({ repo: 'svc', cwd, pid: 200, command: 'pnpm test:e2e' }),
    ]);
    expect(backend.calls.filter((c) => c.startsWith('template'))).toHaveLength(1);
    expect(a!.lease.database).not.toBe(b!.lease.database);
    expect(new Set([a!.lease.redisIndex, b!.lease.redisIndex]).size).toBe(2);
  });

  it('a changed seed gets a new template', async () => {
    const { pool, backend, cwd } = setup();
    await pool.lease({ repo: 'svc', cwd, pid: 100, command: 'pnpm test:e2e' });
    writeFileSync(join(cwd, 'seed.sql'), 'create table t2();');
    await pool.lease({ repo: 'svc', cwd, pid: 200, command: 'pnpm test:e2e' });
    expect(backend.calls.filter((c) => c.startsWith('template'))).toHaveLength(2);
  });

  it('release drops the database, flushes Redis and frees the number', async () => {
    const { pool, backend, cwd } = setup();
    const a = (await pool.lease({ repo: 'svc', cwd, pid: 100, command: 'pnpm test:e2e' }))!;
    expect(await pool.release(a.lease.id)).toBe(true);
    expect(backend.calls).toContain(`drop ${a.lease.database}`);
    expect(backend.calls).toContain('flush 1');
    const b = (await pool.lease({ repo: 'svc', cwd, pid: 200, command: 'pnpm test:e2e' }))!;
    expect(b.lease.redisIndex).toBe(1);
    expect(await pool.release('nope')).toBe(false);
  });

  it('tick frees leases of ended processes and stops idle servers', async () => {
    const clock = { t: 1000 };
    const { pool, backend, cwd, alive } = setup({ now: clock });
    const a = (await pool.lease({ repo: 'svc', cwd, pid: 100, command: 'pnpm test:e2e' }))!;
    alive.delete(100);
    await pool.tick();
    expect(pool.leases()).toEqual([]);
    expect(backend.calls).toContain(`drop ${a.lease.database}`);
    clock.t += 31 * 60_000;
    await pool.tick();
    expect(backend.calls).toContain('stop');
  });

  it('cleanOrphans drops lease databases left from before a restart, keeps held ones', async () => {
    const { pool, backend, cwd } = setup();
    const a = (await pool.lease({ repo: 'svc', cwd, pid: 100, command: 'pnpm test:e2e' }))!;
    backend.dbs.add('gov_lease_deadbeef00');
    expect(await pool.cleanOrphans()).toBe(1);
    expect(backend.dbs.has(a.lease.database!)).toBe(true);
    expect(backend.dbs.has('gov_lease_deadbeef00')).toBe(false);
  });

  it('keeps leases across restarts (state is saved)', async () => {
    const first = setup();
    await first.pool.lease({ repo: 'svc', cwd: first.cwd, pid: 100, command: 'pnpm test:e2e' });
    const again = new TestDbPool({
      backend: fakeBackend(), isAlive: () => true, load: () => first.saved(), save: () => {}, detect: () => PROFILE,
    });
    expect(again.leases()).toHaveLength(1);
    expect(again.templates()).toHaveLength(1);
  });
});
