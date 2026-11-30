// Governor's own Postgres + Redis for shared test databases: native Homebrew binaries (no Docker VM),
// private data folder, private ports, bound to 127.0.0.1, passwords kept in a 0600 file.
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BackendStatus, ServerInfo, TestDbBackend } from './testdb.js';

export interface NativeOptions {
  dir: string;
  pgPort?: number;
  redisPort?: number;
  /** Override binary lookup (tests). */
  pgBin?: string | null;
  redisBin?: string | null;
}

const SAFE_NAME = /^[a-z0-9_]{1,63}$/;

function run(cmd: string, args: string[], opts: { timeoutMs?: number; env?: NodeJS.ProcessEnv } = {}): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: opts.timeoutMs ?? 60_000, maxBuffer: 16 * 1024 * 1024, env: opts.env ?? process.env },
      (err, stdout, stderr) => (err ? reject(Object.assign(err, { stderr })) : resolve({ stdout, stderr })));
  });
}

/** Newest Homebrew postgresql@N bin folder, or a plain `postgresql` install. */
export function findPgBin(roots = ['/opt/homebrew/opt', '/usr/local/opt']): string | null {
  for (const root of roots) {
    let names: string[] = [];
    try { names = readdirSync(root); } catch { continue; }
    const versioned = names.map((n) => /^postgresql@(\d+)$/.exec(n)).filter((m): m is RegExpExecArray => !!m)
      .sort((a, b) => Number(b[1]) - Number(a[1])).map((m) => m[0]);
    for (const n of [...versioned, 'postgresql']) {
      const bin = join(root, n, 'bin');
      if (existsSync(join(bin, 'pg_ctl'))) return bin;
    }
  }
  return null;
}

export function findRedisBin(paths = ['/opt/homebrew/bin', '/usr/local/bin']): string | null {
  return paths.find((p) => existsSync(join(p, 'redis-server'))) ?? null;
}

export class NativeBackend implements TestDbBackend {
  private readonly dir: string;
  private readonly pgData: string;
  private readonly pgPort: number;
  private readonly redisPort: number;
  private readonly pgBin: string | null;
  private readonly redisBin: string | null;
  private starting: Promise<ServerInfo> | null = null;

  constructor(o: NativeOptions) {
    this.dir = o.dir;
    this.pgData = join(o.dir, 'pg');
    this.pgPort = o.pgPort ?? 54329;
    this.redisPort = o.redisPort ?? 63799;
    this.pgBin = o.pgBin === undefined ? findPgBin() : o.pgBin;
    this.redisBin = o.redisBin === undefined ? findRedisBin() : o.redisBin;
  }

  private secrets(): { pg: string; redis: string } {
    const file = join(this.dir, 'secrets.json');
    if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'));
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const s = { pg: randomBytes(18).toString('base64url'), redis: randomBytes(18).toString('base64url') };
    writeFileSync(file, JSON.stringify(s), { mode: 0o600 });
    chmodSync(file, 0o600);
    return s;
  }

  private info(): ServerInfo {
    const s = this.secrets();
    return { pg: { port: this.pgPort, user: 'postgres', password: s.pg }, redis: { port: this.redisPort, password: s.redis } };
  }

  /** psql over the private unix socket (trusted locally); SQL errors reject. */
  private psql(args: string[], timeoutMs?: number) {
    if (!this.pgBin) throw new Error('postgres_not_installed');
    return run(join(this.pgBin, 'psql'), ['-X', '-q', '-h', this.dir, '-p', String(this.pgPort), '-U', 'postgres', ...args], { timeoutMs });
  }

  private redisCli(args: string[]) {
    if (!this.redisBin) throw new Error('redis_not_installed');
    return run(join(this.redisBin, 'redis-cli'), ['-p', String(this.redisPort), '-a', this.secrets().redis, '--no-auth-warning', ...args], { timeoutMs: 10_000 });
  }

  private async pgRunning(): Promise<boolean> {
    if (!this.pgBin || !existsSync(join(this.pgData, 'PG_VERSION'))) return false;
    return run(join(this.pgBin, 'pg_ctl'), ['status', '-D', this.pgData], { timeoutMs: 5000 }).then(() => true, () => false);
  }

  private async redisRunning(): Promise<boolean> {
    if (!this.redisBin) return false;
    return this.redisCli(['ping']).then((r) => r.stdout.trim() === 'PONG', () => false);
  }

  start(): Promise<ServerInfo> {
    this.starting ??= this.doStart().finally(() => { this.starting = null; });
    return this.starting;
  }

  private async doStart(): Promise<ServerInfo> {
    if (!this.pgBin) throw new Error('postgres_not_installed');
    if (!this.redisBin) throw new Error('redis_not_installed');
    const secrets = this.secrets();
    if (!existsSync(join(this.pgData, 'PG_VERSION'))) {
      const pw = join(this.dir, '.pw');
      writeFileSync(pw, secrets.pg, { mode: 0o600 });
      try {
        await run(join(this.pgBin, 'initdb'), ['-D', this.pgData, '-U', 'postgres', '-E', 'UTF8', '--locale=C',
          '--auth-local=trust', '--auth-host=scram-sha-256', `--pwfile=${pw}`], { timeoutMs: 120_000 });
      } finally {
        writeFileSync(pw, '');
      }
      // Test data is throwaway: trade durability for speed and a small footprint.
      appendFileSync(join(this.pgData, 'postgresql.conf'), [
        '', '# Resource Governor shared test databases',
        `port = ${this.pgPort}`, "listen_addresses = '127.0.0.1'", `unix_socket_directories = '${this.dir}'`,
        'fsync = off', 'synchronous_commit = off', 'full_page_writes = off',
        'shared_buffers = 128MB', 'max_connections = 300', 'log_min_messages = warning', '',
      ].join('\n'));
    }
    if (!(await this.pgRunning())) {
      await run(join(this.pgBin, 'pg_ctl'), ['start', '-D', this.pgData, '-l', join(this.dir, 'postgres.log'), '-w', '-t', '60'], { timeoutMs: 90_000 });
    }
    if (!(await this.redisRunning())) {
      const redisDir = join(this.dir, 'redis');
      mkdirSync(redisDir, { recursive: true, mode: 0o700 });
      const conf = join(this.dir, 'redis.conf');
      writeFileSync(conf, [
        `port ${this.redisPort}`, 'bind 127.0.0.1', 'protected-mode yes', 'daemonize yes',
        `pidfile ${join(this.dir, 'redis.pid')}`, `logfile ${join(this.dir, 'redis.log')}`, `dir ${redisDir}`,
        'databases 64', 'save ""', 'appendonly no', `requirepass ${secrets.redis}`,
        // One run must not wipe everyone else's data.
        'rename-command FLUSHALL ""',
        'maxmemory 1gb', 'maxmemory-policy noeviction', '',
      ].join('\n'), { mode: 0o600 });
      await run(join(this.redisBin, 'redis-server'), [conf], { timeoutMs: 10_000 });
      for (let i = 0; i < 50 && !(await this.redisRunning()); i++) await new Promise((r) => setTimeout(r, 100));
      if (!(await this.redisRunning())) throw new Error('redis did not start');
    }
    return this.info();
  }

  async stop(): Promise<void> {
    if (await this.redisRunning()) await this.redisCli(['shutdown', 'nosave']).catch(() => {});
    if (await this.pgRunning()) await run(join(this.pgBin!, 'pg_ctl'), ['stop', '-D', this.pgData, '-m', 'fast', '-w'], { timeoutMs: 60_000 }).catch(() => {});
  }

  async status(): Promise<BackendStatus> {
    let version: string | undefined;
    try { version = readFileSync(join(this.pgData, 'PG_VERSION'), 'utf8').trim(); } catch { /* not created yet */ }
    const pgVer = this.pgBin ? /postgresql@(\d+)/.exec(this.pgBin)?.[1] ?? 'installed' : null;
    return {
      installed: { postgres: pgVer, redis: this.redisBin ? 'installed' : null },
      postgres: { running: await this.pgRunning(), port: this.pgPort, version },
      redis: { running: await this.redisRunning(), port: this.redisPort },
    };
  }

  async listDatabases(prefix: string): Promise<string[]> {
    if (!SAFE_NAME.test(prefix)) throw new Error('bad name');
    const r = await this.psql(['-d', 'postgres', '-At', '-c', `SELECT datname FROM pg_database WHERE datname LIKE '${prefix}%'`]);
    return r.stdout.split('\n').map((s) => s.trim()).filter(Boolean);
  }

  async createTemplate(name: string, sqlFiles: string[]): Promise<void> {
    if (!SAFE_NAME.test(name)) throw new Error('bad name');
    await this.psql(['-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-c', `CREATE DATABASE "${name}"`]);
    try {
      for (const f of sqlFiles) {
        // Same as the containers' `psql < seed.sql`: statements that fail are reported, the rest still load.
        const r = await this.psql(['-d', name, '-f', f], 300_000);
        const errors = r.stderr.split('\n').filter((l) => l.includes('ERROR'));
        if (errors.length) console.error(`testdb: ${errors.length} errors loading ${f} into ${name}, first: ${errors[0]}`);
      }
    } catch (e) {
      await this.drop(name).catch(() => {});
      throw e;
    }
  }

  async clone(name: string, template: string): Promise<void> {
    if (!SAFE_NAME.test(name) || !SAFE_NAME.test(template)) throw new Error('bad name');
    await this.psql(['-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-c', `CREATE DATABASE "${name}" TEMPLATE "${template}" STRATEGY FILE_COPY`]);
  }

  async drop(name: string): Promise<void> {
    if (!SAFE_NAME.test(name)) throw new Error('bad name');
    await this.psql(['-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-c', `DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`]);
  }

  async flushRedis(index: number): Promise<void> {
    if (!Number.isInteger(index) || index < 0 || index > 63) throw new Error('bad index');
    await this.redisCli(['-n', String(index), 'flushdb']);
  }
}
