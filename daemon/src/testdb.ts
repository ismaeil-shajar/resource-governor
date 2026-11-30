// Shared test databases: one Governor-owned Postgres + Redis; each e2e run leases a fresh database
// (cloned from a template built from the repo's seed SQL) and its own Redis database number.
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildEnv, commandMatcher, detectProfile, type RepoProfile } from './testdb-detect.js';

export interface ServerInfo { pg: { port: number; user: string; password: string }; redis: { port: number; password: string } }

export interface BackendStatus {
  installed: { postgres: string | null; redis: string | null };
  postgres: { running: boolean; port: number; version?: string };
  redis: { running: boolean; port: number };
}

/** The real servers (testdb-native.ts) or a fake in tests. */
export interface TestDbBackend {
  start(): Promise<ServerInfo>;
  stop(): Promise<void>;
  status(): Promise<BackendStatus>;
  listDatabases(prefix: string): Promise<string[]>;
  /** Creates `name` and loads the SQL files into it, in order. */
  createTemplate(name: string, sqlFiles: string[]): Promise<void>;
  clone(name: string, template: string): Promise<void>;
  drop(name: string): Promise<void>;
  flushRedis(index: number): Promise<void>;
}

export interface Lease {
  id: string;
  repo: string;
  cwd: string;
  /** Process whose exit releases the lease (gov run, or the shell for `gov testdb env`). */
  pid: number;
  command: string;
  database: string | null;
  template: string | null;
  redisIndex: number | null;
  createdAt: number;
  env: Record<string, string>;
}

export interface TemplateInfo { name: string; repo: string; seedHash: string; createdAt: number; lastUsed: number }

export interface TestDbState { leases: Lease[]; templates: TemplateInfo[]; disabledRepos: string[] }

export interface LeaseRequest { repo: string; cwd: string; pid: number; command: string }

export interface PoolOptions {
  backend: TestDbBackend;
  isAlive(pid: number): boolean;
  load(): TestDbState | undefined;
  save(s: TestDbState): void;
  now?: () => number;
  /** Redis database numbers 1…maxRedis are leased (0 is left for anything else). */
  maxRedis?: number;
  /** Stop the servers after this long with no leases. */
  idleStopMs?: number;
  /** Drop templates not used for this long. */
  templateTtlMs?: number;
  detect?: (cwd: string) => RepoProfile | null;
}

export const LEASE_PREFIX = 'gov_lease_';
export const TEMPLATE_PREFIX = 'gov_tpl_';
const DAY = 86_400_000;

export class NoCapacity extends Error {}

function safeRepo(repo: string): string {
  return repo.toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 30) || 'repo';
}

export class TestDbPool {
  private readonly o: Required<Omit<PoolOptions, 'detect'>> & { detect: (cwd: string) => RepoProfile | null };
  private state: TestDbState;
  private building = new Map<string, Promise<void>>();
  private reserved = new Set<number>();
  private idleSince: number | null = null;

  constructor(o: PoolOptions) {
    this.o = {
      now: Date.now, maxRedis: 63, idleStopMs: 30 * 60_000, templateTtlMs: 7 * DAY, detect: detectProfile, ...o,
    } as PoolOptions & typeof this.o;
    this.state = { leases: [], templates: [], disabledRepos: [], ...(o.load() ?? {}) };
    this.idleSince = this.state.leases.length ? null : this.o.now();
  }

  leases(): Lease[] { return [...this.state.leases]; }
  templates(): TemplateInfo[] { return [...this.state.templates]; }
  disabledRepos(): string[] { return [...this.state.disabledRepos]; }

  setRepoEnabled(repo: string, enabled: boolean): void {
    const set = new Set(this.state.disabledRepos);
    if (enabled) set.delete(repo); else set.add(repo);
    this.state.disabledRepos = [...set].sort();
    this.persist();
  }

  /** The repo's container setup, if its command runs one and the repo isn't switched off. */
  profileFor(req: Pick<LeaseRequest, 'repo' | 'cwd' | 'command'>): RepoProfile | null {
    if (this.state.disabledRepos.includes(req.repo)) return null;
    const p = this.o.detect(req.cwd);
    if (!p) return null;
    const matches = commandMatcher(p);
    return req.command.split(/\n|&&|\|\||;|\|/).some((s) => matches(s.trim())) ? p : null;
  }

  /** null = this command doesn't start test containers (nothing leased). */
  async lease(req: LeaseRequest): Promise<{ lease: Lease; profile: RepoProfile } | null> {
    const profile = this.profileFor(req);
    if (!profile) return null;
    // Reserve the Redis number before any await, so runs starting together never share one.
    const redisIndex = profile.redis ? this.freeRedisIndex() : null;
    if (redisIndex !== null) this.reserved.add(redisIndex);
    this.idleSince = null;
    const id = randomBytes(5).toString('hex');
    let database: string | null = null;
    let template: string | null = null;
    let server: ServerInfo;
    try {
      server = await this.o.backend.start();
      if (profile.postgres) {
        template = await this.ensureTemplate(req.repo, profile.seeds.map((s) => join(req.cwd, s)));
        database = `${LEASE_PREFIX}${id}`;
        await this.o.backend.clone(database, template);
      }
    } finally {
      if (redisIndex !== null) this.reserved.delete(redisIndex);
    }
    const env = buildEnv(
      database ? { host: '127.0.0.1', port: server.pg.port, user: server.pg.user, password: server.pg.password, database } : null,
      redisIndex !== null ? { port: server.redis.port, password: server.redis.password, index: redisIndex } : null,
    );
    const lease: Lease = { id, repo: req.repo, cwd: req.cwd, pid: req.pid, command: req.command, database, template, redisIndex, createdAt: this.o.now(), env };
    this.state.leases.push(lease);
    this.persist();
    return { lease, profile };
  }

  async release(id: string): Promise<boolean> {
    const lease = this.state.leases.find((l) => l.id === id);
    if (!lease) return false;
    this.state.leases = this.state.leases.filter((l) => l.id !== id);
    this.persist();
    if (lease.database) await this.o.backend.drop(lease.database).catch((e) => console.error(`testdb: drop ${lease.database}: ${(e as Error).message}`));
    if (lease.redisIndex !== null) await this.o.backend.flushRedis(lease.redisIndex).catch(() => {});
    if (!this.state.leases.length) this.idleSince = this.o.now();
    return true;
  }

  /** Every 30 s: free leases whose process ended, drop old templates, stop idle servers. */
  async tick(): Promise<void> {
    for (const l of this.state.leases.filter((x) => !this.o.isAlive(x.pid))) await this.release(l.id);
    const now = this.o.now();
    const old = this.state.templates.filter((t) => now - t.lastUsed > this.o.templateTtlMs);
    if (old.length && (await this.o.backend.status()).postgres.running) {
      for (const t of old) {
        await this.o.backend.drop(t.name).catch(() => {});
        this.state.templates = this.state.templates.filter((x) => x.name !== t.name);
      }
      this.persist();
    }
    if (this.idleSince !== null && now - this.idleSince > this.o.idleStopMs) {
      const s = await this.o.backend.status();
      if (s.postgres.running || s.redis.running) await this.o.backend.stop();
      this.idleSince = now;
    }
  }

  /** After a daemon restart: drop lease databases nobody holds any more. */
  async cleanOrphans(): Promise<number> {
    if (!(await this.o.backend.status()).postgres.running) return 0;
    const held = new Set(this.state.leases.map((l) => l.database));
    let n = 0;
    for (const db of await this.o.backend.listDatabases(LEASE_PREFIX)) {
      if (!held.has(db)) { await this.o.backend.drop(db).catch(() => {}); n++; }
    }
    return n;
  }

  /** Rebuild templates next time (e.g. after the seed changed outside git). */
  async resetTemplates(): Promise<void> {
    for (const t of this.state.templates) await this.o.backend.drop(t.name).catch(() => {});
    this.state.templates = [];
    this.persist();
  }

  async stopServers(): Promise<void> {
    for (const l of this.leases()) await this.release(l.id);
    await this.o.backend.stop();
  }

  private freeRedisIndex(): number {
    const used = new Set([...this.state.leases.map((l) => l.redisIndex), ...this.reserved]);
    for (let i = 1; i <= this.o.maxRedis; i++) if (!used.has(i)) return i;
    throw new NoCapacity('all Redis databases are leased');
  }

  private async ensureTemplate(repo: string, seeds: string[]): Promise<string> {
    const h = createHash('sha256');
    for (const f of seeds) h.update(f.split('/').pop() ?? '').update(readFileSync(f));
    const seedHash = h.digest('hex').slice(0, 12);
    const name = `${TEMPLATE_PREFIX}${safeRepo(repo)}_${seedHash}`;
    const known = this.state.templates.find((t) => t.name === name);
    if (known) {
      known.lastUsed = this.o.now();
      this.persist();
      return name;
    }
    // One build per template, even when several runs start at once.
    let building = this.building.get(name);
    if (!building) {
      building = (async () => {
        const existing = await this.o.backend.listDatabases(name);
        if (!existing.includes(name)) await this.o.backend.createTemplate(name, seeds);
        const now = this.o.now();
        this.state.templates.push({ name, repo, seedHash, createdAt: now, lastUsed: now });
        this.persist();
      })().finally(() => this.building.delete(name));
      this.building.set(name, building);
    }
    await building;
    return name;
  }

  private persist(): void { this.o.save(this.state); }
}
