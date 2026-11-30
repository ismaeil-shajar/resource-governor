// Real Postgres + Redis (Homebrew). Runs only with TESTDB_NATIVE=1 — it starts servers on spare ports.
import { describe, it, expect, afterAll } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { NativeBackend, findPgBin, findRedisBin } from '../src/testdb-native.js';

const enabled = process.env.TESTDB_NATIVE === '1' && findPgBin() && findRedisBin();

describe.skipIf(!enabled)('NativeBackend (real servers)', () => {
  // Short path: unix socket paths are limited to ~103 characters.
  const dir = mkdtempSync('/tmp/gtdb-');
  const b = new NativeBackend({ dir, pgPort: 54391, redisPort: 63791 });
  afterAll(async () => { await b.stop(); });

  it('starts, builds a template, clones, isolates Redis numbers, blocks FLUSHALL, drops', async () => {
    const info = await b.start();
    const seed = join(mkdtempSync(join(tmpdir(), 'seed-')), 'seed.sql');
    writeFileSync(seed, 'CREATE TABLE public.users(id int); INSERT INTO public.users VALUES (1),(2);');
    await b.createTemplate('gov_tpl_t_1', [seed]);
    await b.clone('gov_lease_a', 'gov_tpl_t_1');
    await b.clone('gov_lease_b', 'gov_tpl_t_1');
    expect((await b.listDatabases('gov_lease_')).sort()).toEqual(['gov_lease_a', 'gov_lease_b']);

    const psql = (db: string, sql: string) => execFileSync(join(findPgBin()!, 'psql'), ['-X', '-At', '-h', '127.0.0.1', '-p', String(info.pg.port), '-U', 'postgres', '-d', db, '-c', sql],
      { env: { ...process.env, PGPASSWORD: info.pg.password }, encoding: 'utf8' }).trim();
    psql('gov_lease_a', 'DELETE FROM public.users');
    expect(psql('gov_lease_a', 'SELECT count(*) FROM public.users')).toBe('0');
    expect(psql('gov_lease_b', 'SELECT count(*) FROM public.users')).toBe('2');

    const cli = (...a: string[]) => execFileSync(join(findRedisBin()!, 'redis-cli'), ['-p', String(info.redis.port), '-a', info.redis.password, '--no-auth-warning', ...a], { encoding: 'utf8' }).trim();
    cli('-n', '1', 'set', 'k', 'one');
    cli('-n', '2', 'set', 'k', 'two');
    expect(cli('-n', '1', 'get', 'k')).toBe('one');
    expect(cli('flushall')).toMatch(/unknown command/i);
    await b.flushRedis(1);
    expect(cli('-n', '1', 'get', 'k')).toBe('');
    expect(cli('-n', '2', 'get', 'k')).toBe('two');

    await b.drop('gov_lease_a');
    expect(await b.listDatabases('gov_lease_')).toEqual(['gov_lease_b']);
  }, 120_000);
});
