import type http from 'node:http';
import { BadRequest, json, readJson } from './http-util.js';
import type { JobQueue } from './jobs.js';
import type { Profiles } from './profiles.js';
import type { History } from './history.js';
import { buildApps, buildTopApps } from './apps.js';
import { engineStatus } from './engines.js';
import type { Features } from './features.js';
import { readBridgeStatus, type BridgeActions } from './bridge-runtime.js';

export interface BridgeDeps {
  confDir?: string;
  runner: { start(): void; stop(): Promise<void> };
  actions: BridgeActions;
}
import { TAB_ACTIONS, type BrowserHub, type BrowserId, type TabAction } from './browsers.js';
import { findTestRuns, stopTestRun, type KillFn } from './tests.js';
import { homedir } from 'node:os';
import type { Snapshot } from './types.js';
import type { SessionScanner } from './sessions.js';
import type { ProcessUsage } from './types.js';
import { HOOK_PREFIXES, interceptedByHook, matchRule, signature, type HeavyRule } from './heavy.js';
import { RuleError, type RulesStore } from './heavy-rules.js';
import {
  CONTAINER_ACTIONS, containerArgs, hostOf, signalProcess, SIGNAL_ACTIONS,
  type ContainerAction, type ServerScanner, type SignalAction,
} from './servers.js';

import type { ClaudeUsage } from './claude-usage.js';
import type { DiskScanner } from './disk.js';
import { buildWorkspaces, type Workspace } from './workspaces.js';
import { HOSTS, hostInfo, isInstalled } from './hosts.js';
import { isClaudeBinary } from './classify.js';
import { basename as baseName } from 'node:path';

/** Servers screen + generic process actions. */
export interface ServerControl {
  scanner: ServerScanner;
  kill: KillFn;
  /** Runs the docker CLI; rejects on failure. */
  docker: (args: string[]) => Promise<string>;
}

export interface UiDeps {
  jobs: JobQueue; profiles: Profiles; history?: History; rules?: RulesStore;
  processes?: () => ProcessUsage[];
  sessions?: SessionScanner;
  latest?: () => Snapshot | null;
  testControl?: TestControl;
  browsers?: { hub: BrowserHub; key: string };
  features?: Features;
  bridge?: BridgeDeps;
  servers?: ServerControl;
  claude?: ClaudeUsage;
  disk?: DiskScanner;
}

export interface TestControl {
  kill: KillFn;
  cwdOf: (pids: number[]) => Promise<Map<number, string>>;
  repoOf: (cwd: string) => string | null | Promise<string | null>;
}

function intParam(url: URL, key: string, def: number, min: number, max: number): number {
  const v = parseInt(url.searchParams.get(key) ?? '', 10);
  return Math.min(max, Math.max(min, Number.isNaN(v) ? def : v));
}

const MOVES = new Set(['up', 'down', 'top']);

/** Phase-4 GUI routes. Returns false when the path isn't one of them. Errors propagate to server.ts. */
export async function uiRoutes(
  req: http.IncomingMessage, res: http.ServerResponse, path: string, url: URL, deps: UiDeps,
): Promise<boolean> {
  const m = /^\/v1\/jobs\/([^/]+)\/(run-now|move|cancel)$/.exec(path);
  if (m && req.method === 'POST') {
    const [, id, action] = m;
    if (!deps.jobs.get(id)) { json(res, 404, { error: 'not_found' }); return true; }
    if (action === 'run-now') {
      json(res, 200, deps.jobs.runNow(id));
    } else if (action === 'cancel') {
      json(res, 200, deps.jobs.cancelWaiting(id));
    } else {
      const to = (await readJson(req)).to;
      if (typeof to !== 'string' || !MOVES.has(to)) throw new BadRequest();
      json(res, 200, deps.jobs.move(id, to as 'up' | 'down' | 'top'));
    }
    return true;
  }
  if (path === '/v1/apps/top' && req.method === 'GET' && deps.processes) {
    const procs = deps.processes();
    const detail = deps.servers?.scanner.details();
    if (!procs.length) json(res, 503, { error: 'warming_up' });
    else json(res, 200, { apps: buildTopApps(procs, (pid) => detail?.get(pid)?.cpu ?? 0) });
    return true;
  }
  if (path === '/v1/apps' && req.method === 'GET' && deps.processes) {
    const procs = deps.processes();
    if (!procs.length) json(res, 503, { error: 'warming_up' });
    else json(res, 200, { families: buildApps(procs) });
    return true;
  }
  if (deps.bridge && deps.features && path.startsWith('/v1/bridge')) {
    const { bridge, features } = deps;
    if (path === '/v1/bridge' && req.method === 'GET') {
      json(res, 200, { ...readBridgeStatus(bridge.confDir), enabled: features.get().deskbridge });
      return true;
    }
    const m = /^\/v1\/bridge\/([a-z-]+)$/.exec(path);
    if (m && req.method === 'POST') {
      const b = await readJson(req);
      const arg = (k: string) => (typeof b[k] === 'string' ? (b[k] as string) : undefined);
      const a = bridge.actions;
      const run: Record<string, () => Promise<unknown>> = {
        'send-url': () => a.sendUrl(arg('url')),
        pause: () => a.pause(true),
        resume: () => a.pause(false),
        'toggle-pause': () => a.pause(!readBridgeStatus(bridge.confDir).paused),
        setup: () => a.setup(arg('host') ?? ''),
        code: () => a.code(arg('path')),
        files: () => a.files(),
        browser: () => a.browser(arg('url')),
        terminal: () => a.terminal(),
      };
      const fn = run[m[1]];
      if (!fn) { json(res, 404, { error: 'not_found' }); return true; }
      json(res, 200, await fn());
      return true;
    }
  }
  if (path === '/v1/features' && deps.features) {
    if (req.method === 'GET') { json(res, 200, deps.features.get()); return true; }
    if (req.method === 'PATCH') {
      try { json(res, 200, deps.features.set(await readJson(req) as never)); }
      catch (e) { if (!(e instanceof RangeError)) throw e; json(res, 400, { error: 'bad_feature', field: e.message }); }
      return true;
    }
  }
  if (deps.browsers && (path.startsWith('/v1/browser') )) {
    const { hub, key } = deps.browsers;
    if (path === '/v1/browsers' && req.method === 'GET') { json(res, 200, hub.view(deps.processes?.() ?? [])); return true; }
    if (path === '/v1/browser-key' && req.method === 'GET') { json(res, 200, { key }); return true; }
    if (path === '/v1/browser-settings' && req.method === 'PATCH') {
      const b = await readJson(req);
      try {
        json(res, 200, hub.setSettings({
          ...(b.autoSleepMinutes !== undefined ? { autoSleepMinutes: b.autoSleepMinutes as number } : {}),
          ...(b.neverSleep !== undefined ? { neverSleep: b.neverSleep as string[] } : {}),
        }));
      } catch (e) {
        if (!(e instanceof RangeError)) throw e;
        json(res, 400, { error: 'out_of_range', field: e.message });
      }
      return true;
    }
    const tm = /^\/v1\/browsers\/(firefox|brave|chrome|safari)\/tabs$/.exec(path);
    if (tm && req.method === 'POST') {
      const b = await readJson(req);
      if (typeof b.action !== 'string' || !TAB_ACTIONS.includes(b.action as TabAction)) throw new BadRequest();
      if (!Array.isArray(b.tabIds) || !b.tabIds.every((x) => Number.isInteger(x)) || b.tabIds.length > 500) throw new BadRequest();
      json(res, 200, { queued: hub.requestTabs(tm[1] as BrowserId, b.action as TabAction, b.tabIds as number[]) });
      return true;
    }
    const m = /^\/v1\/browsers\/(firefox|brave|chrome|safari)\/sleep$/.exec(path);
    if (m && req.method === 'POST') {
      const b = await readJson(req);
      const target = b.inactive === true ? { inactive: true as const }
        : typeof b.host === 'string' ? { host: b.host, container: typeof b.container === 'string' ? b.container : null } : null;
      if (!target) throw new BadRequest();
      json(res, 200, { queued: hub.requestSleep(m[1] as BrowserId, target) });
      return true;
    }
  }
  if (path.startsWith('/v1/tests') && deps.testControl && deps.processes) {
    const tc = deps.testControl;
    const procs = deps.processes();
    if (path === '/v1/tests' && req.method === 'GET') {
      const roots = findTestRuns(procs, new Map(), () => null).map((r) => r.pid);
      const cwd = roots.length ? await tc.cwdOf(roots) : new Map<number, string>();
      const repos = new Map<string, string | null>();
      for (const d of new Set(cwd.values())) repos.set(d, await tc.repoOf(d));
      json(res, 200, { runs: findTestRuns(procs, cwd, (d) => repos.get(d) ?? null) });
      return true;
    }
    const force = req.method === 'POST' ? (await readJson(req)).force === true : false;
    if (path === '/v1/tests/stop-all' && req.method === 'POST') {
      const stopped = findTestRuns(procs, new Map(), () => null)
        .filter((r) => stopTestRun(r.pid, procs, { force, kill: tc.kill }) === 'ok').map((r) => r.pid);
      json(res, 200, { stopped });
      return true;
    }
    const m = /^\/v1\/tests\/(\d+)\/stop$/.exec(path);
    if (m && req.method === 'POST') {
      const r = stopTestRun(Number(m[1]), procs, { force, kill: tc.kill });
      if (r === 'ok') json(res, 200, { ok: true }); else json(res, 409, { error: r });
      return true;
    }
  }
  if (deps.servers && deps.processes && (path === '/v1/servers' || path.startsWith('/v1/processes/')
      || path.startsWith('/v1/containers/') || path.startsWith('/v1/ports/'))) {
    const sc = deps.servers;
    const procs = deps.processes();
    if (path === '/v1/servers' && req.method === 'GET' && !procs.length) { json(res, 503, { error: 'warming_up' }); return true; }
    if (path === '/v1/servers' && req.method === 'GET') {
      if (url.searchParams.get('fresh') === '1' || sc.scanner.lastScanAt() === null) await sc.scanner.maybeScan(procs, true);
      json(res, 200, { servers: sc.scanner.current(procs), scannedAt: sc.scanner.lastScanAt(), docker: sc.scanner.dockerPath() !== null });
      return true;
    }
    if (req.method !== 'POST') return false;
    const rescan = () => void sc.scanner.maybeScan(deps.processes!(), true).catch(() => {});
    const pm = /^\/v1\/processes\/(\d+)\/([a-z]+)$/.exec(path);
    if (pm && SIGNAL_ACTIONS.includes(pm[2] as SignalAction)) {
      const b = await readJson(req);
      const r = signalProcess(Number(pm[1]), pm[2] as SignalAction, procs, {
        kill: sc.kill, tree: b.tree !== false, expectArgs: typeof b.expectArgs === 'string' ? b.expectArgs : undefined,
      });
      if (r.ok) { json(res, 200, r); rescan(); }
      else json(res, r.error === 'not_found' ? 404 : r.error === 'not_permitted' || r.error === 'protected' ? 403 : 409, { error: r.error });
      return true;
    }
    const cm = /^\/v1\/containers\/([0-9a-f]{12})\/([a-z]+)$/.exec(path);
    if (cm && CONTAINER_ACTIONS.includes(cm[2] as ContainerAction)) {
      if (!sc.scanner.containerIds().includes(cm[1])) { json(res, 404, { error: 'not_found' }); return true; }
      try { await sc.docker(containerArgs(cm[2] as ContainerAction, cm[1])); }
      catch (e) { json(res, 409, { error: 'docker_failed', field: String((e as Error).message).slice(0, 200) }); return true; }
      json(res, 200, { ok: true }); rescan();
      return true;
    }
    const portm = /^\/v1\/ports\/(\d+)\/stop$/.exec(path);
    if (portm) {
      const port = Number(portm[1]);
      const force = (await readJson(req)).force === true;
      const owners = sc.scanner.current(procs).filter((s) => s.ports.includes(port));
      if (!owners.length) { json(res, 404, { error: 'not_found' }); return true; }
      const done: string[] = [];
      for (const o of owners) {
        if (o.containerId) {
          await sc.docker(containerArgs(force ? 'kill' : 'stop', o.containerId)).then(() => done.push(o.id)).catch(() => {});
        } else if (o.pid !== null) {
          const r = signalProcess(o.pid, force ? 'kill' : 'stop', procs, { kill: sc.kill });
          if (r.ok) done.push(o.id);
          else if (owners.length === 1) { json(res, r.error === 'protected' || r.error === 'not_permitted' ? 403 : 409, { error: r.error }); return true; }
        }
      }
      json(res, 200, { stopped: done }); rescan();
      return true;
    }
  }
  if (deps.claude && path.startsWith('/v1/claude')) {
    if (path === '/v1/claude' && req.method === 'GET') {
      const procs = deps.processes?.() ?? [];
      const pids = new Set(procs.map((p) => p.pid));
      json(res, 200, deps.claude.view(procs.length ? (pid) => pids.has(pid) : undefined));
      return true;
    }
    if ((path === '/v1/claude/status' || path === '/v1/claude/event') && req.method === 'POST') {
      const b = await readJson(req);
      const payload = b.payload && typeof b.payload === 'object' && !Array.isArray(b.payload) ? b.payload as Record<string, unknown> : null;
      const pid = typeof b.pid === 'number' && Number.isInteger(b.pid) && b.pid > 1 ? b.pid : null;
      if (!payload) throw new BadRequest();
      const ok = path === '/v1/claude/status' ? deps.claude.status(payload, pid) : deps.claude.event(payload, pid);
      if (!ok) throw new BadRequest();
      json(res, 200, { ok: true });
      return true;
    }
  }
  if (deps.disk && path.startsWith('/v1/disk')) {
    const disk = deps.disk;
    if (path === '/v1/disk' && req.method === 'GET') { json(res, 200, disk.current()); return true; }
    if (path === '/v1/disk/scan' && req.method === 'POST') {
      void disk.scan().catch((e) => console.error(`disk scan failed: ${(e as Error).message}`));
      json(res, 200, { ...disk.current(), scanning: true });
      return true;
    }
    if (path === '/v1/disk/free' && req.method === 'POST') {
      const id = (await readJson(req)).id;
      if (typeof id !== 'string') throw new BadRequest();
      const r = await disk.free(id);
      if (r.ok) json(res, 200, r);
      else json(res, r.error === 'not_found' ? 404 : 409, { error: r.error, field: r.message });
      return true;
    }
  }
  if (path.startsWith('/v1/workspaces') && deps.sessions && deps.processes && deps.servers) {
    const procs = deps.processes();
    if (!procs.length) { json(res, 503, { error: 'warming_up' }); return true; }
    const sc = deps.servers;
    const build = async (): Promise<Workspace[]> => {
      const byPid = new Map(procs.map((p) => [p.pid, p]));
      const detail = sc.scanner.details();
      const sessions = deps.sessions!.current(procs).map((x) => ({ ...x, tty: detail.get(x.pid)?.tty ?? null, host: hostOf(x.pid, byPid) }));
      const servers = sc.scanner.current(procs);
      const roots = findTestRuns(procs, new Map(), () => null).map((r) => r.pid);
      const tcwd = roots.length && deps.testControl ? await deps.testControl.cwdOf(roots) : new Map<number, string>();
      const tests = findTestRuns(procs, tcwd, () => null);
      const dirs = [...sessions.map((x) => x.cwd), ...servers.map((x) => x.cwd), ...tests.map((x) => x.cwd)].filter((d): d is string => !!d);
      return buildWorkspaces({
        sessions, servers, tests, git: await sc.scanner.gitFor(dirs),
        usage: deps.claude?.view().sessions ?? [], disk: deps.disk?.current().items ?? [],
      });
    };
    if (path === '/v1/workspaces' && req.method === 'GET') { json(res, 200, { workspaces: await build() }); return true; }
    if (path === '/v1/workspaces/stop' && req.method === 'POST') {
      const b = await readJson(req);
      if (typeof b.root !== 'string') throw new BadRequest();
      const w = (await build()).find((x) => x.root === b.root);
      if (!w) { json(res, 404, { error: 'not_found' }); return true; }
      const stopped: string[] = [];
      for (const t of w.tests) if (stopTestRun(t.pid, procs, { force: false, kill: sc.kill }) === 'ok') stopped.push(`test ${t.pid}`);
      for (const x of w.servers) if (x.pid !== null && signalProcess(x.pid, 'stop', procs, { kill: sc.kill }).ok) stopped.push(`${x.name} ${x.pid}`);
      for (const c of w.containers) if (c.containerId) await sc.docker(containerArgs('stop', c.containerId)).then(() => stopped.push(`container ${c.name}`)).catch(() => {});
      if (b.sessions === true) for (const x of w.sessions) if (signalProcess(x.pid, 'stop', procs, { kill: sc.kill, tree: false }).ok) stopped.push(`claude ${x.pid}`);
      json(res, 200, { stopped });
      void sc.scanner.maybeScan(deps.processes(), true).catch(() => {});
      return true;
    }
  }
  if (path === '/v1/hosts') {
    type Prefs = { selected: string[] | null };
    const prefs = (): Prefs => deps.profiles.getSetting<Prefs>('hostPrefs') ?? { selected: null };
    if (req.method === 'PATCH') {
      const sel = (await readJson(req)).selected;
      if (!Array.isArray(sel) || !sel.every((x) => typeof x === 'string' && HOSTS.some((h) => h.id === x))) throw new BadRequest();
      deps.profiles.setSetting('hostPrefs', { selected: [...new Set(sel as string[])] });
    } else if (req.method !== 'GET') return false;
    const procs = deps.processes?.() ?? [];
    const byPid = new Map(procs.map((p) => [p.pid, p]));
    const sessionHosts = new Map<string, number>();
    for (const p of procs) {
      if ((p.family === 'claude-cli' || p.family === 'claude-vscode') && isClaudeBinary(p.args)) {
        const id = hostInfo(p.pid, byPid).id ?? 'other';
        sessionHosts.set(id, (sessionHosts.get(id) ?? 0) + 1);
      }
    }
    const running = new Set(procs.flatMap((p) => HOSTS.filter((h) => h.re.test(p.args)).map((h) => h.id)));
    json(res, 200, {
      hosts: HOSTS.map((h) => ({ id: h.id, name: h.name, kind: h.kind, bundleId: h.bundleId, reveal: h.reveal,
        installed: isInstalled(h), running: running.has(h.id), sessions: sessionHosts.get(h.id) ?? 0 })),
      otherSessions: sessionHosts.get('other') ?? 0,
      selected: prefs().selected,
    });
    return true;
  }
  if (path === '/v1/engines' && req.method === 'GET' && deps.latest) {
    const s = deps.latest();
    if (!s) json(res, 503, { error: 'warming_up' });
    else json(res, 200, engineStatus(homedir(), s.families));
    return true;
  }
  if (path === '/v1/sessions' && req.method === 'GET' && deps.sessions && deps.processes) {
    const procs = deps.processes();
    const byPid = new Map(procs.map((p) => [p.pid, p]));
    const detail = deps.servers?.scanner.details();
    const base = deps.sessions.current(procs);
    const git = deps.servers ? await deps.servers.scanner.gitFor(base.map((s) => s.cwd).filter((d): d is string => !!d)) : new Map();
    const sessions = base.map((s) => {
      const h = hostInfo(s.pid, byPid);
      const g = s.cwd ? git.get(s.cwd) : undefined;
      // Any git worktree whose folder name differs from the repo (Orca, `git worktree add`, Conductor…).
      const wt = g?.root && g.repo ? (baseName(g.root) !== g.repo ? baseName(g.root) : null) : s.worktree;
      return { ...s, repo: s.repo ?? g?.repo ?? null, worktree: wt, branch: g?.branch ?? null,
        tty: detail?.get(s.pid)?.tty ?? null, host: h.name, hostId: h.id, hostKind: h.kind, via: h.via };
    });
    json(res, 200, { sessions, scannedAt: deps.sessions.lastScanAt() });
    return true;
  }
  if (deps.rules && path.startsWith('/v1/heavy-rules')) {
    const store = deps.rules;
    if (path === '/v1/heavy-rules' && req.method === 'GET') {
      json(res, 200, { rules: store.rules(), hookPrefixes: HOOK_PREFIXES });
      return true;
    }
    if (path === '/v1/heavy-rules' && req.method === 'PUT') {
      const rules = (await readJson(req)).rules;
      if (!Array.isArray(rules)) throw new BadRequest();
      try {
        json(res, 200, { rules: store.replace(rules as HeavyRule[]) });
      } catch (e) {
        if (!(e instanceof RuleError)) throw e;
        json(res, 400, { error: e.code, id: e.id });
      }
      return true;
    }
    if (path === '/v1/heavy-rules/test' && req.method === 'POST') {
      const command = (await readJson(req)).command;
      if (typeof command !== 'string') throw new BadRequest();
      const rule = matchRule(command, store.rules());
      json(res, 200, {
        heavy: !!rule, ruleId: rule?.id ?? null, signature: signature(command, '<repo>', store.compiled()),
        interceptedByHook: interceptedByHook(command),
      });
      return true;
    }
  }
  if (req.method === 'GET' && deps.history && (path === '/v1/timeline' || path === '/v1/job-events')) {
    const since = deps.history.clock() - intParam(url, 'hours', 24, 1, 168) * 3_600_000;
    if (path === '/v1/timeline') json(res, 200, { points: deps.history.timeline(since) });
    else json(res, 200, { events: deps.history.jobEvents(since, intParam(url, 'limit', 500, 1, 2000)) });
    return true;
  }
  return false;
}
