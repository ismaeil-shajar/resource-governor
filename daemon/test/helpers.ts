import { afterEach } from 'vitest';
import type { AddressInfo } from 'node:net';
import type http from 'node:http';
import { createServer } from '../src/server.js';
import { JobQueue } from '../src/jobs.js';
import { Profiles } from '../src/profiles.js';
import type { Snapshot } from '../src/types.js';

export const TOKEN = 'b'.repeat(64);
export const auth = { Authorization: `Bearer ${TOKEN}` };
export const snap = (over: Partial<Snapshot> = {}): Snapshot => ({
  ts: 0, totalRamMB: 18432, pressure: 'warn', swapUsedMB: 0, swapTotalMB: 0, freeMB: 500, compressorMB: 0,
  usedMB: 8000, families: [], top: [], claudeSessions: 0, ...over,
});
const sampler = { latest: () => null, history: () => [], on: () => {} } as any;

let server: http.Server | null = null;
afterEach(() => { server?.closeAllConnections(); server?.close(); server = null; });

export async function startServer(extra: Record<string, unknown> = {}) {
  const profiles = new Profiles(':memory:');
  const jobs = new JobQueue({ profiles });
  server = createServer({ sampler, token: TOKEN, jobs, profiles, ...extra });
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = (method: string, path: string, body?: unknown, headers: Record<string, string> = auth) =>
    fetch(`${base}${path}`, { method, headers: { ...headers, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { base, jobs, profiles, call };
}

