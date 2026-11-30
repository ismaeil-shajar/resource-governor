import { describe, it, expect } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from './helpers.js';
import { Features } from '../src/features.js';
import { Profiles } from '../src/profiles.js';
import { TestDbPool, type TestDbBackend } from '../src/testdb.js';

const backend: TestDbBackend = {
  start: async () => ({ pg: { port: 54329, user: 'postgres', password: 'pw' }, redis: { port: 63799, password: 'rp' } }),
  stop: async () => {},
  status: async () => ({ installed: { postgres: '18', redis: 'installed' }, postgres: { running: true, port: 54329 }, redis: { running: true, port: 63799 } }),
  listDatabases: async () => [], createTemplate: async () => {}, clone: async () => {}, drop: async () => {}, flushRedis: async () => {},
};

async function setup(on = true) {
  const cwd = mkdtempSync(join(tmpdir(), 'wt-'));
  writeFileSync(join(cwd, 'seed.sql'), 'select 1;');
  const features = new Features(new Profiles(':memory:'));
  features.set({ testdb: on });
  const pool = new TestDbPool({
    backend, isAlive: () => true, load: () => undefined, save: () => {},
    detect: () => ({ postgres: true, redis: true, seeds: ['seed.sql'], scripts: ['test:e2e'], configs: [] }),
  });
  return { cwd, pool, ...(await startServer({ features, testdb: { pool, backend } })) };
}

describe('/v1/testdb', () => {
  it('leases, lists (without secrets) and releases', async () => {
    const { call, cwd } = await setup();
    const r = await call('POST', '/v1/testdb/lease', { repo: 'svc', cwd, pid: process.pid, command: 'pnpm test:e2e' });
    expect(r.status).toBe(200);
    const { lease, profile } = await r.json();
    expect(lease.env.DB_PASSWORD).toBe('pw');
    expect(profile.scripts).toEqual(['test:e2e']);

    const list = await (await call('GET', '/v1/testdb')).json();
    expect(list.enabled).toBe(true);
    expect(list.leases).toHaveLength(1);
    expect(list.leases[0].env).toBeUndefined();
    expect(list.status.postgres.running).toBe(true);

    expect((await call('POST', '/v1/testdb/release', { id: lease.id })).status).toBe(200);
    expect((await (await call('GET', '/v1/testdb')).json()).leases).toEqual([]);
    expect((await call('POST', '/v1/testdb/release', { id: lease.id })).status).toBe(404);
  });

  it('answers lease:null for other commands and when the feature is off', async () => {
    const a = await setup();
    expect(await (await a.call('POST', '/v1/testdb/lease', { repo: 'svc', cwd: a.cwd, pid: 1, command: 'pnpm test' })).json()).toEqual({ lease: null });
    const b = await setup(false);
    expect(await (await b.call('POST', '/v1/testdb/lease', { repo: 'svc', cwd: b.cwd, pid: 1, command: 'pnpm test:e2e' })).json()).toEqual({ lease: null, reason: 'off' });
  });

  it('switches a repo off and on', async () => {
    const { call, cwd } = await setup();
    await call('POST', '/v1/testdb/repo', { repo: 'svc', enabled: false });
    expect((await (await call('GET', '/v1/testdb')).json()).disabledRepos).toEqual(['svc']);
    expect((await (await call('POST', '/v1/testdb/lease', { repo: 'svc', cwd, pid: 1, command: 'pnpm test:e2e' })).json()).lease).toBeNull();
  });

  it('rejects bad bodies', async () => {
    const { call } = await setup();
    expect((await call('POST', '/v1/testdb/lease', { repo: 'svc' })).status).toBe(400);
  });
});
