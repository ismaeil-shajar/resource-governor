import type http from 'node:http';
import { BadRequest, json, readJson } from './http-util.js';
import type { Features } from './features.js';
import { NoCapacity, type Lease, type TestDbBackend, type TestDbPool } from './testdb.js';

export interface TestDbDeps { pool: TestDbPool; backend: TestDbBackend }

/** Lease list for the GUI/CLI: no passwords. */
const publicLease = ({ env: _env, ...l }: Lease) => l;

export async function testdbRoutes(
  req: http.IncomingMessage, res: http.ServerResponse, path: string, deps: TestDbDeps, features?: Features,
): Promise<boolean> {
  if (!path.startsWith('/v1/testdb')) return false;
  const { pool, backend } = deps;
  const enabled = features?.get().testdb ?? false;

  if (path === '/v1/testdb' && req.method === 'GET') {
    json(res, 200, {
      enabled, status: await backend.status(), leases: pool.leases().map(publicLease),
      templates: pool.templates(), disabledRepos: pool.disabledRepos(),
    });
    return true;
  }
  if (req.method !== 'POST') return false;
  const body = await readJson(req);

  switch (path) {
    case '/v1/testdb/lease': {
      const { repo, cwd, pid, command } = body;
      if (typeof repo !== 'string' || typeof cwd !== 'string' || typeof command !== 'string' || !Number.isInteger(pid)) throw new BadRequest();
      if (!enabled) { json(res, 200, { lease: null, reason: 'off' }); return true; }
      try {
        const r = await pool.lease({ repo, cwd, pid: pid as number, command });
        json(res, 200, r ?? { lease: null });
      } catch (e) {
        const msg = (e as Error).message;
        json(res, e instanceof NoCapacity ? 409 : 503, { error: e instanceof NoCapacity ? 'no_capacity' : 'unavailable', message: msg.slice(0, 300) });
      }
      return true;
    }
    case '/v1/testdb/release': {
      if (typeof body.id !== 'string') throw new BadRequest();
      const ok = await pool.release(body.id);
      json(res, ok ? 200 : 404, ok ? { ok: true } : { error: 'not_found' });
      return true;
    }
    case '/v1/testdb/repo': {
      if (typeof body.repo !== 'string' || typeof body.enabled !== 'boolean') throw new BadRequest();
      pool.setRepoEnabled(body.repo, body.enabled);
      json(res, 200, { disabledRepos: pool.disabledRepos() });
      return true;
    }
    case '/v1/testdb/stop':
      await pool.stopServers();
      json(res, 200, { ok: true });
      return true;
    case '/v1/testdb/reset-templates':
      await pool.resetTemplates();
      json(res, 200, { ok: true });
      return true;
    default:
      return false;
  }
}
