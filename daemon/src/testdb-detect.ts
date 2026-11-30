// Shared test databases: which repo commands start Postgres/Redis containers, and how to point them at a lease instead.
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';

/** What a repo's e2e setup needs, found by reading its jest configs (nothing in the repo changes). */
export interface RepoProfile {
  postgres: boolean;
  redis: boolean;
  /** SQL files the setup loads into a fresh database, relative to the repo root. */
  seeds: string[];
  /** package.json scripts that run a container setup (test:e2e, test:ci…). */
  scripts: string[];
  /** Jest config files with that setup, relative to the repo root. */
  configs: string[];
}

const read = (p: string): string | null => { try { return readFileSync(p, 'utf8'); } catch { return null; } };

function globalSetupOf(configPath: string): string | null {
  const text = read(configPath);
  if (text === null) return null;
  let rootDir = dirname(configPath);
  let setup: string | undefined;
  try {
    const c = JSON.parse(text) as { rootDir?: string; globalSetup?: string };
    if (c.rootDir) rootDir = resolve(dirname(configPath), c.rootDir);
    setup = c.globalSetup;
  } catch {
    setup = /globalSetup\s*:\s*['"`]([^'"`]+)['"`]/.exec(text)?.[1];
  }
  if (!setup) return null;
  return resolve(rootDir, setup.replace('<rootDir>', '.'));
}

export function detectProfile(repoDir: string): RepoProfile | null {
  let scripts: Record<string, string> = {};
  try { scripts = (JSON.parse(read(join(repoDir, 'package.json')) ?? '{}') as { scripts?: Record<string, string> }).scripts ?? {}; } catch { /* none */ }
  const configsByScript = new Map<string, string>();
  for (const [name, body] of Object.entries(scripts)) {
    const cfg = /--config[= ]+(\S+)/.exec(body)?.[1];
    if (cfg) configsByScript.set(name, resolve(repoDir, cfg));
  }
  const candidates = new Set([...configsByScript.values(),
    ...['jest.config.json', 'jest.config.js', 'jest.config.ts'].map((f) => join(repoDir, f))]);

  const profile: RepoProfile = { postgres: false, redis: false, seeds: [], scripts: [], configs: [] };
  const containerConfigs = new Set<string>();
  for (const cfg of candidates) {
    const setupPath = globalSetupOf(cfg);
    const setup = setupPath ? read(setupPath) : null;
    if (!setup || !setupPath) continue;
    const pg = /PostgreSqlContainer|['"`]postgres:\d/.test(setup);
    const rd = /RedisContainer|['"`]redis:\d/.test(setup);
    if (!pg && !rd) continue;
    profile.postgres ||= pg;
    profile.redis ||= rd;
    containerConfigs.add(cfg);
    profile.configs.push(relative(repoDir, cfg));
    for (const m of setup.matchAll(/['"`]([^'"`\s]+\.sql)['"`]/g)) {
      const abs = [resolve(dirname(setupPath), m[1]), resolve(repoDir, m[1])].find((p) => existsSync(p));
      const rel = abs && relative(repoDir, abs);
      if (rel && !profile.seeds.includes(rel)) profile.seeds.push(rel);
    }
  }
  if (containerConfigs.size === 0) return null;
  profile.scripts = [...configsByScript].filter(([, c]) => containerConfigs.has(c)).map(([s]) => s);
  return profile;
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Does one shell segment run one of the profile's container test commands? */
export function commandMatcher(p: Pick<RepoProfile, 'scripts' | 'configs'>): (segment: string) => boolean {
  const script = p.scripts.length
    ? new RegExp(`(^|\\s)(pnpm|npm|yarn|bun)\\s+(run\\s+)?(${p.scripts.map(esc).join('|')})(\\s|$)`) : null;
  const config = p.configs.length
    ? new RegExp(`\\bjest\\b.*--config[= ]+(\\./)?(${p.configs.map((c) => esc(c.replace(/^\.\//, ''))).join('|')})(\\s|$)`) : null;
  return (seg) => Boolean(script?.test(seg) || config?.test(seg));
}

const SEPARATORS = /(\n|&&|\|\||;|\|)/;

/**
 * Adds `--globalSetup/--globalTeardown <noop>` to the segment that runs the container tests, so jest skips
 * the repo's own container setup and uses the leased database from the environment. null = nothing to change.
 */
export function injectJestSetup(command: string, matches: (segment: string) => boolean, setupFile: string): string | null {
  const parts = command.split(SEPARATORS);
  let changed = false;
  const flags = ` --globalSetup '${setupFile}' --globalTeardown '${setupFile}'`;
  for (let i = 0; i < parts.length; i += 2) {
    if (!matches(parts[i].trim())) continue;
    const trailing = /\s*$/.exec(parts[i])![0];
    parts[i] = parts[i].trimEnd() + flags + trailing;
    changed = true;
  }
  return changed ? parts.join('') : null;
}

export interface PgTarget { host: string; port: number; user: string; password: string; database: string }
export interface RedisTarget { port: number; password: string; index: number }

/** Every variable the usual e2e setups read, pointed at the lease. */
export function buildEnv(pg: PgTarget | null, redis: RedisTarget | null): Record<string, string> {
  const env: Record<string, string> = { GOV_TESTDB: '1' };
  if (pg) {
    Object.assign(env, {
      DATABASE_URL: `postgresql://${encodeURIComponent(pg.user)}:${encodeURIComponent(pg.password)}@${pg.host}:${pg.port}/${pg.database}`,
      DB_HOST: pg.host, DB_PORT: String(pg.port), DB_NAME: pg.database,
      DB_USERNAME: pg.user, DB_PASSWORD: pg.password, DB_SSL: 'false',
    });
  }
  if (redis) {
    const url = `redis://:${encodeURIComponent(redis.password)}@127.0.0.1:${redis.port}/${redis.index}`;
    Object.assign(env, { REDIS_URL: url, REDIS_CACHE_URL: url, REDIS_QUEUE_URL: url });
  }
  return env;
}

/** Folder the command really runs in: follows leading `cd <dir> &&` / `cd <dir>;` steps (no variables). */
export function effectiveCwd(command: string, cwd: string): string {
  let dir = cwd;
  for (const seg of command.split(/&&|;|\n/)) {
    const m = /^\s*cd\s+("([^"]*)"|'([^']*)'|(\S+))\s*$/.exec(seg);
    if (!m) break;
    const target = m[2] ?? m[3] ?? m[4];
    if (/[$`*?]/.test(target)) return cwd;
    dir = target.startsWith('~') ? join(homedir(), target.slice(1)) : resolve(dir, target);
  }
  return dir;
}
