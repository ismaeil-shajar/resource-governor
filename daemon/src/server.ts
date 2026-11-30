import http from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { JobStateError, NotAdmittedError, type JobQueue } from './jobs.js';
import type { Limits, Profiles } from './profiles.js';
import type { Sampler } from './sampler.js';
import { BadRequest, json, readJson, str } from './http-util.js';
import type { ClaudeUsage } from './claude-usage.js';
import type { DiskScanner } from './disk.js';
import { testdbRoutes, type TestDbDeps } from './routes-testdb.js';
import { uiRoutes, type BridgeDeps, type ServerControl, type TestControl } from './routes-ui.js';
import type { History } from './history.js';
import type { RulesStore } from './heavy-rules.js';
import type { Features } from './features.js';
import type { BrowserHub, BrowserId, ReportedTab } from './browsers.js';
import type { SessionScanner } from './sessions.js';

export const VERSION = '0.1.0';
const PING_MS = 15_000;

type SamplerView = Pick<Sampler, 'latest' | 'history' | 'on'> & Partial<Pick<Sampler, 'latestProcesses'>>;


/** Requests must be addressed to this machine by a loopback name (no Host header is fine for raw clients). */
export function localHost(host: string | undefined): boolean {
  if (host === undefined) return true;
  const name = host.replace(/:\d+$/, '').toLowerCase();
  return name === '127.0.0.1' || name === 'localhost' || name === '[::1]';
}

function authorized(req: http.IncomingMessage, token: string): boolean {
  const got = Buffer.from(req.headers.authorization ?? '');
  const want = Buffer.from(`Bearer ${token}`);
  return got.length === want.length && timingSafeEqual(got, want);
}

/** Browser add-on origins that may call the tab-report endpoint cross-origin (Firefox sends a CORS preflight). */
const ADDON_ORIGIN = /^(moz-extension|chrome-extension):\/\/[a-z0-9-]+$/i;

function addonOrigin(req: http.IncomingMessage): string | null {
  const o = req.headers.origin;
  return typeof o === 'string' && ADDON_ORIGIN.test(o) ? o : null;
}

const BROWSER_IDS = new Set<BrowserId>(['firefox', 'brave', 'chrome', 'safari']);
const MAX_TABS = 2000;
const REPORT_MAX_BYTES = 12 * 1024 * 1024;

/** Validate an add-on report; throws BadRequest on anything malformed. */
function parseReport(b: Record<string, unknown>): { browser: BrowserId; tabs: ReportedTab[] } {
  if (typeof b.browser !== 'string' || !BROWSER_IDS.has(b.browser as BrowserId)) throw new BadRequest();
  if (!Array.isArray(b.tabs) || b.tabs.length > MAX_TABS) throw new BadRequest();
  const tabs = b.tabs.map((t: Record<string, unknown>) => {
    if (!t || typeof t.id !== 'number' || typeof t.host !== 'string') throw new BadRequest();
    return {
      id: t.id, windowId: typeof t.windowId === 'number' ? t.windowId : 0,
      title: typeof t.title === 'string' ? t.title.slice(0, 300) : '', host: t.host.slice(0, 253).toLowerCase(),
      container: typeof t.container === 'string' ? t.container.slice(0, 100) : null,
      active: t.active === true, pinned: t.pinned === true, audible: t.audible === true, discarded: t.discarded === true,
      lastAccessed: typeof t.lastAccessed === 'number' ? t.lastAccessed : 0,
      favIcon: typeof t.favIcon === 'string' && (/^https?:\/\//.test(t.favIcon) ? t.favIcon.length <= 512 : /^data:image\//.test(t.favIcon) && t.favIcon.length <= 4096)
        ? t.favIcon : null,
    };
  });
  return { browser: b.browser as BrowserId, tabs };
}

const LIMIT_KEYS: Array<keyof Limits> = ['paused', 'capNormal', 'capPressured', 'safetyMB', 'defaultEstimateMB', 'maxWaitSec'];

/** Allowed ranges; caps and maxWaitSec must be integers. maxWaitSec ≤ 540 fits Claude's 10-min Bash ceiling. */
const LIMIT_RANGES: Record<Exclude<keyof Limits, 'paused'>, [number, number, boolean]> = {
  capNormal: [1, 8, true], capPressured: [1, 8, true], safetyMB: [0, 8192, false],
  defaultEstimateMB: [128, 16384, false], maxWaitSec: [60, 540, true],
};

class OutOfRange extends Error {
  constructor(public field: string) { super(field); }
}

function limitsPatch(body: Record<string, unknown>, current: Limits): Partial<Limits> {
  const out: Record<string, unknown> = {};
  for (const k of LIMIT_KEYS) {
    if (!(k in body)) continue;
    const v = body[k];
    if (k === 'paused' ? typeof v !== 'boolean' : typeof v !== 'number') throw new BadRequest();
    out[k] = v;
  }
  const merged = { ...current, ...out } as Limits;
  for (const [field, [min, max, int]] of Object.entries(LIMIT_RANGES)) {
    const v = merged[field as keyof typeof LIMIT_RANGES];
    if (!(v >= min && v <= max) || (int && !Number.isInteger(v))) throw new OutOfRange(field);
  }
  if (merged.capPressured > merged.capNormal) throw new OutOfRange('capPressured');
  return out as Partial<Limits>;
}

/** Job, queue, limits and profile routes. Returns false when the path isn't one of them. */
async function jobRoutes(
  req: http.IncomingMessage, res: http.ServerResponse, path: string, jobs: JobQueue, profiles: Profiles,
): Promise<boolean> {
  const m = req.method;
  if (path === '/v1/jobs' && m === 'POST') {
    const b = await readJson(req);
    if (b.pid !== undefined && typeof b.pid !== 'number') throw new BadRequest();
    json(res, 201, jobs.submit({
      session: str(b, 'session'), cwd: str(b, 'cwd'), repo: str(b, 'repo'), command: str(b, 'command'),
      pid: b.pid as number | undefined,
    }));
    return true;
  }
  const jm = /^\/v1\/jobs\/([^/]+)(?:\/(started|finished|detach))?$/.exec(path);
  if (jm) {
    const [, id, action] = jm;
    if (!jobs.get(id)) { json(res, 404, { error: 'not_found' }); return true; }
    if (!action && m === 'GET') json(res, 200, jobs.get(id));
    else if (!action && m === 'DELETE') json(res, 200, jobs.cancel(id));
    else if (action === 'started' && m === 'POST') {
      const pid = (await readJson(req)).pid;
      if (typeof pid !== 'number') throw new BadRequest();
      json(res, 200, jobs.started(id, pid));
    } else if (action === 'finished' && m === 'POST') {
      const code = (await readJson(req)).exitCode;
      if (code !== null && typeof code !== 'number') throw new BadRequest();
      json(res, 200, jobs.finished(id, code));
    } else if (action === 'detach' && m === 'POST') json(res, 200, jobs.detach(id));
    else json(res, 404, { error: 'not_found' });
    return true;
  }
  if (path === '/v1/queue' && m === 'GET') { json(res, 200, jobs.view()); return true; }
  if (path === '/v1/limits' && m === 'GET') { json(res, 200, profiles.getLimits()); return true; }
  if (path === '/v1/limits' && m === 'PATCH') { json(res, 200, profiles.setLimits(limitsPatch(await readJson(req), profiles.getLimits()))); return true; }
  if (path === '/v1/profiles' && m === 'GET') { json(res, 200, profiles.list()); return true; }
  if (path === '/v1/profiles/pin' && m === 'POST') {
    const b = await readJson(req);
    if (typeof b.pinned !== 'boolean') throw new BadRequest();
    profiles.setPinned(str(b, 'signature'), b.pinned);
    json(res, 200, { ok: true });
    return true;
  }
  return false;
}

/** A snapshot older than this (≈3 sample intervals) means sampling has stalled. */
const STALE_AFTER_MS = 15_000;

export function createServer(opts: {
  sampler: SamplerView; token: string; now?: () => number; staleAfterMs?: number;
  jobs?: JobQueue; profiles?: Profiles; history?: History; rules?: RulesStore; sessions?: SessionScanner; testControl?: TestControl;
  /** Browser add-on hub and its limited key (may only POST /v1/browser/report). */
  browsers?: { hub: BrowserHub; key: string };
  features?: Features;
  bridge?: BridgeDeps;
  servers?: ServerControl;
  claude?: ClaudeUsage;
  disk?: DiskScanner;
  testdb?: TestDbDeps;
}): http.Server {
  const { sampler, token, jobs, profiles, history, rules, sessions, testControl, browsers, features, bridge, servers, claude, disk } = opts;
  const now = opts.now ?? Date.now;
  const staleAfterMs = opts.staleAfterMs ?? STALE_AFTER_MS;
  const streams = new Set<http.ServerResponse>();

  sampler.on('snapshot', (s) => {
    const msg = `event: snapshot\ndata: ${JSON.stringify(s)}\n\n`;
    for (const res of streams) res.write(msg);
  });

  const server = http.createServer(async (req, res) => {
    // DNS-rebinding guard: a web page that points its own hostname at 127.0.0.1 still sends that hostname.
    if (!localHost(req.headers.host)) return json(res, 403, { error: 'bad_host' });
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (req.method === 'GET' && url.pathname === '/v1/health') return json(res, 200, { ok: true, version: VERSION });
    const addonPath = url.pathname === '/v1/browser/report' || url.pathname === '/v1/browser/commands';
    if (browsers && addonPath) {
      const origin = addonOrigin(req);
      if (origin) res.setHeader('Access-Control-Allow-Origin', origin);
      if (req.method === 'OPTIONS' && origin) {
        res.writeHead(204, {
          'Access-Control-Allow-Methods': 'GET, POST',
          'Access-Control-Allow-Headers': 'authorization, content-type',
          'Access-Control-Max-Age': '600',
        });
        return res.end();
      }
    }
    if (browsers && req.method === 'POST' && url.pathname === '/v1/browser/report'
        && (authorized(req, browsers.key) || authorized(req, token))) {
      try {
        // Up to 2000 tabs, each with a favicon of up to 4 KB: far more than the 64 KB other requests get.
        const { browser, tabs } = parseReport(await readJson(req, REPORT_MAX_BYTES));
        return json(res, 200, browsers.hub.report(browser, tabs));
      } catch (err) {
        if (err instanceof BadRequest) return json(res, 400, { error: 'bad_request' });
        throw err;
      }
    }
    if (browsers && req.method === 'GET' && url.pathname === '/v1/browser/commands'
        && (authorized(req, browsers.key) || authorized(req, token))) {
      const b = url.searchParams.get('browser') ?? '';
      if (!BROWSER_IDS.has(b as BrowserId)) return json(res, 400, { error: 'bad_request' });
      return json(res, 200, { commands: browsers.hub.takeCommands(b as BrowserId) });
    }
    if (!authorized(req, token)) return json(res, 401, { error: 'unauthorized' });
    if (opts.testdb) {
      try {
        if (await testdbRoutes(req, res, url.pathname, opts.testdb, opts.features)) return;
      } catch (err) {
        if (err instanceof BadRequest) return json(res, 400, { error: 'bad_request' });
        console.error(`testdb request failed: ${(err as Error).message}`);
        return json(res, 500, { error: 'internal' });
      }
    }
    if (jobs && profiles) {
      try {
        if (await uiRoutes(req, res, url.pathname, url, { jobs, profiles, history, rules, processes: sampler.latestProcesses?.bind(sampler), sessions, latest: () => sampler.latest(), testControl, browsers, features, bridge, servers, claude, disk })) return;
        if (await jobRoutes(req, res, url.pathname, jobs, profiles)) return;
      } catch (err) {
        if (err instanceof BadRequest) return json(res, 400, { error: 'bad_request' });
        if (err instanceof OutOfRange) return json(res, 400, { error: 'out_of_range', field: err.field });
        if (err instanceof NotAdmittedError) return json(res, 409, { error: 'not_admitted' });
        if (err instanceof JobStateError) return json(res, 409, { error: 'not_waiting' });
        console.error(`request failed: ${(err as Error).message}`);
        return json(res, 500, { error: 'internal' });
      }
    }
    if (req.method !== 'GET') return json(res, 404, { error: 'not_found' });

    switch (url.pathname) {
      case '/v1/snapshot': {
        const s = sampler.latest();
        if (!s) return json(res, 503, { error: 'warming_up' });
        if (now() - s.ts > staleAfterMs) return json(res, 503, { error: 'stale' });
        return json(res, 200, s);
      }
      case '/v1/history': {
        const raw = parseInt(url.searchParams.get('minutes') ?? '60', 10);
        const minutes = Math.min(60, Math.max(1, Number.isNaN(raw) ? 60 : raw));
        return json(res, 200, { points: sampler.history(minutes) });
      }
      case '/v1/events': {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
        res.write(': connected\n\n');
        streams.add(res);
        const ping = setInterval(() => res.write(': ping\n\n'), PING_MS);
        req.on('close', () => { clearInterval(ping); streams.delete(res); });
        return;
      }
      default:
        return json(res, 404, { error: 'not_found' });
    }
  });
  return server;
}
