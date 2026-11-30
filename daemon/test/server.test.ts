import { describe, it, expect, afterEach } from 'vitest';
import { mkdtemp, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import type http from 'node:http';
import { createServer } from '../src/server.js';
import { ensureToken } from '../src/token.js';
import type { Snapshot } from '../src/types.js';

const TOKEN = 'a'.repeat(64);
const snap = (ts: number): Snapshot => ({
  ts, totalRamMB: 18432, pressure: 'warn', swapUsedMB: 1024, swapTotalMB: 2048, freeMB: 432,
  compressorMB: 2000, usedMB: 12000, families: [], top: [], claudeSessions: 3,
});

function fakeSampler() {
  let latest: Snapshot | null = null;
  const listeners: Array<(s: Snapshot) => void> = [];
  const historyCalls: number[] = [];
  return {
    historyCalls,
    set(s: Snapshot) { latest = s; },
    emit(s: Snapshot) { latest = s; listeners.forEach((l) => l(s)); },
    latest: () => latest,
    history: (m: number) => { historyCalls.push(m); return latest ? [{ ts: latest.ts, pressure: latest.pressure, usedMB: latest.usedMB, swapUsedMB: latest.swapUsedMB }] : []; },
    on: (_e: 'snapshot', fn: (s: Snapshot) => void) => { listeners.push(fn); },
  };
}

let server: http.Server | null = null;
async function start(s = fakeSampler(), now = () => 0) {
  server = createServer({ sampler: s, token: TOKEN, now, staleAfterMs: 15_000 });
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { s, base };
}
const auth = { Authorization: `Bearer ${TOKEN}` };
afterEach(() => { server?.closeAllConnections(); server?.close(); server = null; });

describe('server', () => {
  it('health needs no token', async () => {
    const { base } = await start();
    const r = await fetch(`${base}/v1/health`);
    expect(r.status).toBe(200);
    expect((await r.json()).ok).toBe(true);
  });

  it('rejects missing or wrong token with 401', async () => {
    const { base } = await start();
    for (const headers of [{}, { Authorization: 'Bearer nope' }]) {
      const r = await fetch(`${base}/v1/snapshot`, { headers });
      expect(r.status).toBe(401);
      expect(await r.json()).toEqual({ error: 'unauthorized' });
    }
  });

  it('snapshot is 503 before first sample, then 200', async () => {
    const { s, base } = await start();
    expect((await fetch(`${base}/v1/snapshot`, { headers: auth })).status).toBe(503);
    s.set(snap(0));
    const r = await fetch(`${base}/v1/snapshot`, { headers: auth });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual(snap(0));
  });

  it('history clamps minutes to 1..60 and maps points', async () => {
    const { s, base } = await start();
    s.set(snap(7));
    const r = await fetch(`${base}/v1/history?minutes=999`, { headers: auth });
    expect(s.historyCalls).toEqual([60]);
    expect(await r.json()).toEqual({ points: [{ ts: 7, pressure: 'warn', usedMB: 12000, swapUsedMB: 1024 }] });
  });

  it('snapshot older than staleAfterMs is 503 stale', async () => {
    const { s, base } = await start(fakeSampler(), () => 20_000);
    s.set(snap(1_000));
    const r = await fetch(`${base}/v1/snapshot`, { headers: auth });
    expect(r.status).toBe(503);
    expect(await r.json()).toEqual({ error: 'stale' });
  });

  it('unknown route is 404', async () => {
    const { base } = await start();
    const r = await fetch(`${base}/v1/nope`, { headers: auth });
    expect(r.status).toBe(404);
    expect(await r.json()).toEqual({ error: 'not_found' });
  });

  it('streams snapshots over SSE', async () => {
    const { s, base } = await start();
    const r = await fetch(`${base}/v1/events`, { headers: auth });
    expect(r.headers.get('content-type')).toContain('text/event-stream');
    const reader = r.body!.getReader();
    setTimeout(() => s.emit(snap(42)), 20);
    let text = '';
    while (!/event: snapshot\ndata: .*\n\n/.test(text)) text += new TextDecoder().decode((await reader.read()).value);
    expect(text).toContain('event: snapshot');
    expect(text).toContain('"ts":42');
    await reader.cancel();
  });
});

describe('ensureToken', () => {
  it('creates a 0600 64-hex token once and reuses it', async () => {
    const dir = join(await mkdtemp(join(tmpdir(), 'gov-')), 'nested');
    const t1 = await ensureToken(dir);
    expect(t1).toMatch(/^[0-9a-f]{64}$/);
    expect((await stat(join(dir, 'token'))).mode & 0o777).toBe(0o600);
    expect(await ensureToken(dir)).toBe(t1);
  });
});

import { JobQueue } from '../src/jobs.js';
import { Profiles } from '../src/profiles.js';

describe('job routes', () => {
  async function startJobs() {
    const profiles = new Profiles(':memory:');
    const jobs = new JobQueue({ profiles });
    server = createServer({ sampler: fakeSampler(), token: TOKEN, jobs, profiles });
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
    return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, jobs, profiles };
  }
  const post = (base: string, path: string, body?: unknown, method = 'POST') =>
    fetch(`${base}${path}`, { method, headers: { ...auth, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });

  it('submit then get roundtrip', async () => {
    const { base } = await startJobs();
    const r = await post(base, '/v1/jobs', { session: 's', cwd: '/w', repo: 'repo', command: 'pnpm test' });
    expect(r.status).toBe(201);
    const job = await r.json();
    expect(job).toMatchObject({ signature: 'repo::pnpm test', state: 'queued' });
    const g = await fetch(`${base}/v1/jobs/${job.id}`, { headers: auth });
    expect((await g.json()).id).toBe(job.id);
  });

  it('started / finished / detach / cancel transitions', async () => {
    const { base, jobs } = await startJobs();
    const job = await (await post(base, '/v1/jobs', { session: 's', cwd: '/w', repo: 'r', command: 'pnpm test' })).json();
    jobs.onSample(new Map(), { ...snap(0), families: [] }); // admits it
    expect((await (await post(base, `/v1/jobs/${job.id}/started`, { pid: 123 })).json()).state).toBe('running');
    expect((await (await post(base, `/v1/jobs/${job.id}/finished`, { exitCode: 0 })).json()).state).toBe('done');
    const j2 = await (await post(base, '/v1/jobs', { session: 's', cwd: '/w', repo: 'r', command: 'pnpm build' })).json();
    expect((await (await post(base, `/v1/jobs/${j2.id}/detach`)).json()).state).toBe('reserved');
    expect((await (await post(base, `/v1/jobs/${j2.id}`, undefined, 'DELETE')).json()).state).toBe('cancelled');
  });

  it('started on a non-admitted job is 409', async () => {
    const { base } = await startJobs();
    const job = await (await post(base, '/v1/jobs', { session: 's', cwd: '/w', repo: 'r', command: 'pnpm test', pid: 1 })).json();
    await post(base, `/v1/jobs/${job.id}`, undefined, 'DELETE');
    const r = await post(base, `/v1/jobs/${job.id}/started`, { pid: 1 });
    expect(r.status).toBe(409);
    expect(await r.json()).toEqual({ error: 'not_admitted' });
  });

  it('400 on missing command or bad JSON', async () => {
    const { base } = await startJobs();
    expect((await post(base, '/v1/jobs', { session: 's', cwd: '/w', repo: 'r' })).status).toBe(400);
    const bad = await fetch(`${base}/v1/jobs`, { method: 'POST', headers: auth, body: '{nope' });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ error: 'bad_request' });
  });

  it('unknown job is 404', async () => {
    const { base } = await startJobs();
    expect((await fetch(`${base}/v1/jobs/nope`, { headers: auth })).status).toBe(404);
    expect((await post(base, '/v1/jobs/nope/started', { pid: 1 })).status).toBe(404);
  });

  it('PATCH limits paused shows in queue', async () => {
    const { base } = await startJobs();
    const l = await post(base, '/v1/limits', { paused: true }, 'PATCH');
    expect((await l.json()).paused).toBe(true);
    const q = await (await fetch(`${base}/v1/queue`, { headers: auth })).json();
    expect(q).toEqual({ running: [], waiting: [], externalHeavy: 0, external: [], headroomMB: 0, paused: true });
    expect((await (await fetch(`${base}/v1/limits`, { headers: auth })).json()).capNormal).toBe(2);
  });

  it('profiles list and pin', async () => {
    const { base, profiles } = await startJobs();
    profiles.recordRun({ signature: 'r::pnpm test', cwd: '/w', startedAt: 0, endedAt: 10, peakMB: 500, dockerPeakMB: 0, exitCode: 0 });
    await post(base, '/v1/profiles/pin', { signature: 'r::pnpm test', pinned: true });
    const list = await (await fetch(`${base}/v1/profiles`, { headers: auth })).json();
    expect(list).toMatchObject([{ signature: 'r::pnpm test', p90MB: 500, runs: 1, lastSeen: 10, avgDurationMs: 10, pinned: true, lastPeakMB: 500, trendPct: null }]);
  });

  it('new routes need the token', async () => {
    const { base } = await startJobs();
    expect((await fetch(`${base}/v1/queue`)).status).toBe(401);
  });
});

describe('limits validation', () => {
  it('rejects out-of-range values against the merged result', async () => {
    const { startServer } = await import('./helpers.js');
    const { call } = await startServer();
    const r1 = await call('PATCH', '/v1/limits', { maxWaitSec: 600 });
    expect(r1.status).toBe(400);
    expect(await r1.json()).toEqual({ error: 'out_of_range', field: 'maxWaitSec' });
    await call('PATCH', '/v1/limits', { capNormal: 3, capPressured: 2 });
    const r2 = await call('PATCH', '/v1/limits', { capNormal: 1 });
    expect(await r2.json()).toEqual({ error: 'out_of_range', field: 'capPressured' });
    const r3 = await call('PATCH', '/v1/limits', { capNormal: 2.5 });
    expect((await r3.json()).field).toBe('capNormal');
    expect((await call('PATCH', '/v1/limits', { capNormal: 3, capPressured: 2 })).status).toBe(200);
  });
});

describe('DNS-rebinding guard', async () => {
  const { localHost } = await import('../src/server.js');
  it('accepts loopback names only', () => {
    for (const h of ['127.0.0.1:47800', 'localhost:47800', 'LOCALHOST', '[::1]:47800', undefined]) expect(localHost(h), String(h)).toBe(true);
    for (const h of ['evil.example.com', 'evil.example.com:47800', '127.0.0.1.evil.com', '192.168.1.5:47800']) expect(localHost(h), h).toBe(false);
  });
});
