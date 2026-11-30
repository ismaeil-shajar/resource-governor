import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { detectProfile, buildEnv, injectJestSetup, commandMatcher } from '../src/testdb-detect.js';

function repo(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'repo-'));
  for (const [p, body] of Object.entries(files)) {
    mkdirSync(join(dir, p, '..'), { recursive: true });
    writeFileSync(join(dir, p), body);
  }
  return dir;
}

const SETUP = `
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { RedisContainer } from '@testcontainers/redis';
const sqlPath = join(__dirname, 'test/seeding/data.sql');
`;

describe('detectProfile', () => {
  it('finds container setups, their scripts and the seed file', () => {
    const dir = repo({
      'package.json': JSON.stringify({ scripts: {
        test: 'jest --config ./test/jest-no-containers.json',
        'test:e2e': 'jest --config ./test/jest-e2e.json',
        'test:ci': 'jest --ci -i --config ./test/jest-e2e.json --forceExit',
        'test:all': 'jest --config ./test/jest-all.json',
      } }),
      'test/jest-e2e.json': JSON.stringify({ rootDir: '..', globalSetup: './jest.globalSetup.ts' }),
      'test/jest-all.json': JSON.stringify({ rootDir: '..', globalSetup: '<rootDir>/jest.globalSetup.ts' }),
      'test/jest-no-containers.json': JSON.stringify({ rootDir: '..' }),
      'jest.globalSetup.ts': SETUP,
      'test/seeding/data.sql': 'select 1;',
    });
    const p = detectProfile(dir)!;
    expect(p.postgres).toBe(true);
    expect(p.redis).toBe(true);
    expect(p.seeds).toEqual(['test/seeding/data.sql']);
    expect(p.scripts.sort()).toEqual(['test:all', 'test:ci', 'test:e2e']);
    expect(p.configs.sort()).toEqual(['test/jest-all.json', 'test/jest-e2e.json']);
  });

  it('returns null when no jest setup starts containers', () => {
    const dir = repo({
      'package.json': JSON.stringify({ scripts: { test: 'jest' } }),
      'jest.config.json': JSON.stringify({}),
    });
    expect(detectProfile(dir)).toBeNull();
  });
});

describe('commandMatcher + injectJestSetup', () => {
  const p = { scripts: ['test:e2e', 'test:ci'], configs: ['test/jest-e2e.json'] };
  const m = commandMatcher(p);
  const S = '/gov/noop.cjs';

  it.each([
    ['pnpm test:e2e', `pnpm test:e2e --globalSetup '${S}' --globalTeardown '${S}'`],
    ['pnpm run test:ci foo.e2e-spec.ts', `pnpm run test:ci foo.e2e-spec.ts --globalSetup '${S}' --globalTeardown '${S}'`],
    ['cd x && npm run test:e2e 2>&1 | tail -20', `cd x && npm run test:e2e 2>&1 --globalSetup '${S}' --globalTeardown '${S}' | tail -20`],
    ['npx jest --config ./test/jest-e2e.json -t x', `npx jest --config ./test/jest-e2e.json -t x --globalSetup '${S}' --globalTeardown '${S}'`],
    ['timeout 600 pnpm test:e2e', `timeout 600 pnpm test:e2e --globalSetup '${S}' --globalTeardown '${S}'`],
  ])('%s', (cmd, want) => expect(injectJestSetup(cmd, m, S)).toBe(want));

  it.each(['pnpm test', 'pnpm test:e2e-ish', 'git status', 'pnpm lint && echo test:e2e'])('leaves %s alone', (cmd) => {
    expect(injectJestSetup(cmd, m, S)).toBeNull();
  });
});

describe('buildEnv', () => {
  it('points every database and Redis variable at the lease', () => {
    const env = buildEnv({ host: '127.0.0.1', port: 54329, user: 'postgres', password: 'p w', database: 'gov_lease_ab12' },
      { port: 63799, password: 'r', index: 7 });
    expect(env).toMatchObject({
      DATABASE_URL: 'postgresql://postgres:p%20w@127.0.0.1:54329/gov_lease_ab12',
      DB_HOST: '127.0.0.1', DB_PORT: '54329', DB_NAME: 'gov_lease_ab12', DB_USERNAME: 'postgres', DB_PASSWORD: 'p w', DB_SSL: 'false',
      REDIS_URL: 'redis://:r@127.0.0.1:63799/7', REDIS_CACHE_URL: 'redis://:r@127.0.0.1:63799/7', REDIS_QUEUE_URL: 'redis://:r@127.0.0.1:63799/7',
      GOV_TESTDB: '1',
    });
  });
});

import { effectiveCwd } from '../src/testdb-detect.js';
import { homedir } from 'node:os';

describe('effectiveCwd', () => {
  it.each([
    ['pnpm test:e2e', '/a', '/a'],
    ['cd /w/svc && pnpm test:e2e', '/a', '/w/svc'],
    ['cd svc; cd test && pnpm test:e2e', '/w', '/w/svc/test'],
    ['cd ~/p/svc && pnpm test:e2e', '/a', `${homedir()}/p/svc`],
    ['cd "/w/my repo" && pnpm test:e2e', '/a', '/w/my repo'],
    ['cd $DIR && pnpm test:e2e', '/a', '/a'],
    ['pnpm i && cd /x && pnpm test:e2e', '/a', '/a'],
  ])('%s from %s → %s', (cmd, cwd, want) => expect(effectiveCwd(cmd, cwd)).toBe(want));
});
