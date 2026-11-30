import { describe, it, expect } from 'vitest';
import { snap, startServer } from './helpers.js';

describe('queue action routes', () => {
  async function twoWaiting() {
    const ctx = await startServer();
    ctx.jobs.onSample(new Map(), snap());
    const ids: string[] = [];
    for (const cwd of ['/a', '/b', '/c']) {
      ids.push((await (await ctx.call('POST', '/v1/jobs', { session: 's', cwd, repo: 'r', command: 'pnpm test' })).json()).id);
    }
    return { ...ctx, ids };
  }

  it('run-now admits a waiting job', async () => {
    const { call, ids } = await twoWaiting();
    const r = await call('POST', `/v1/jobs/${ids[2]}/run-now`);
    expect(r.status).toBe(200);
    expect((await r.json()).state).toBe('admitted');
  });

  it('run-now on a job that is no longer waiting is 409', async () => {
    const { call, ids } = await twoWaiting();
    const r = await call('POST', `/v1/jobs/${ids[0]}/run-now`);
    expect(r.status).toBe(409);
    expect(await r.json()).toEqual({ error: 'not_waiting' });
  });

  it('move validates direction and reorders', async () => {
    const { call, ids } = await twoWaiting();
    expect((await call('POST', `/v1/jobs/${ids[2]}/move`, { to: 'sideways' })).status).toBe(400);
    const r = await call('POST', `/v1/jobs/${ids[2]}/move`, { to: 'up' });
    expect((await r.json()).position).toBe(1);
  });

  it('cancel from the app is 409 for a job that already started', async () => {
    const { call, ids } = await twoWaiting();
    const r = await call('POST', `/v1/jobs/${ids[0]}/cancel`);
    expect(r.status).toBe(409);
    expect(await r.json()).toEqual({ error: 'not_waiting' });
    expect((await (await call('POST', `/v1/jobs/${ids[1]}/cancel`)).json()).state).toBe('cancelled');
  });

  it('PUT heavy-rules with a malformed rule is 400 invalid', async () => {
    const { RulesStore } = await import('../src/heavy-rules.js');
    const { mkdtemp } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const ctx = await startServer({ rules: new RulesStore(join(await mkdtemp(join(tmpdir(), 'r-')), 'r.json')) });
    const r = await ctx.call('PUT', '/v1/heavy-rules', { rules: [null] });
    expect(r.status).toBe(400);
    expect((await r.json()).error).toBe('invalid');
  });

  it('unknown job 404, no token 401', async () => {
    const { call } = await twoWaiting();
    expect((await call('POST', '/v1/jobs/nope/run-now')).status).toBe(404);
    expect((await call('POST', '/v1/jobs/nope/run-now', undefined, {})).status).toBe(401);
  });
});
