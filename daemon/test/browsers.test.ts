import { describe, it, expect } from 'vitest';
import { BrowserHub, browserOf, type ReportedTab } from '../src/browsers.js';
import { Profiles } from '../src/profiles.js';
import type { ProcessUsage } from '../src/types.js';

const tab = (id: number, host: string, over: Partial<ReportedTab> = {}): ReportedTab => ({
  id, windowId: 1, title: `t${id}`, host, container: null, active: false, pinned: false, audible: false,
  discarded: false, lastAccessed: 0, ...over,
});
const proc = (pid: number, args: string, mb: number): ProcessUsage =>
  ({ pid, ppid: 1, args, footprintMB: mb, compressedMB: 0, family: 'browsers' });

describe('browserOf', () => {
  it('tells Firefox, Brave and others apart', () => {
    expect(browserOf('/Applications/Firefox.app/Contents/MacOS/plugin-container.app/Contents/MacOS/plugin-container')).toBe('firefox');
    expect(browserOf('/Applications/Brave Browser.app/Contents/Frameworks/Brave Browser Framework.framework/Helpers/Brave Browser Helper (Renderer).app')).toBe('brave');
    expect(browserOf('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')).toBe('chrome');
    expect(browserOf('/usr/libexec/trustd')).toBeNull();
    // WebKit helpers also serve Mail and other apps — not Safari's
    expect(browserOf('/System/Library/Frameworks/WebKit.framework/Versions/A/XPCServices/com.apple.WebKit.WebContent.xpc')).toBeNull();
  });
});

describe('BrowserHub', () => {
  const mk = (now = () => 100_000) => new BrowserHub({ profiles: new Profiles(':memory:'), now });

  it('summarises tabs per browser and per site (host + container)', () => {
    const hub = mk();
    hub.report('firefox', [
      tab(1, 'console.aws.amazon.com', { container: 'acme-prod', active: true }),
      tab(2, 'console.aws.amazon.com', { container: 'acme-prod' }),
      tab(3, 'console.aws.amazon.com', { container: 'acme-prod', discarded: true }),
      tab(4, 'mail.google.com', { container: 'acme-dev' }),
    ]);
    const v = hub.view([proc(5, '/Applications/Firefox.app/Contents/MacOS/firefox', 600), proc(6, '/Applications/Firefox.app/Contents/MacOS/plugin-container.app/x', 1500)]);
    const ff = v.browsers.find((b) => b.id === 'firefox')!;
    expect(ff).toMatchObject({ connected: true, memoryMB: 2100, processCount: 2, tabs: 4, awake: 3, asleep: 1 });
    expect(ff.sites[0]).toMatchObject({ host: 'console.aws.amazon.com', container: 'acme-prod', tabs: 3, awake: 2 });
    expect(ff.sites.map((s) => s.host)).toEqual(['console.aws.amazon.com', 'mail.google.com']);
  });

  it('a browser running without the add-on shows memory but not connected', () => {
    const v = mk().view([proc(9, '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', 900)]);
    expect(v.browsers).toEqual([expect.objectContaining({ id: 'brave', connected: false, memoryMB: 900, tabs: 0 })]);
  });

  it('a browser using almost no memory and without the add-on is hidden', () => {
    const v = mk().view([proc(9, '/Applications/Safari.app/Contents/MacOS/SafariLaunchAgent', 0.4)]);
    expect(v.browsers).toEqual([]);
  });

  it('a restarted service still knows recent reports (no false disconnect)', () => {
    let t = 1_000;
    const profiles = new Profiles(':memory:');
    new BrowserHub({ profiles, now: () => t }).report('brave', [tab(1, 'a.com'), tab(2, 'b.com', { discarded: true })]);
    t = 31_000;
    const restarted = new BrowserHub({ profiles, now: () => t });
    expect(restarted.view([]).browsers[0]).toMatchObject({ id: 'brave', connected: true, tabs: 2, asleep: 1 });
  });

  it('reports older than 90 s count as disconnected', () => {
    let t = 0;
    const hub = mk(() => t);
    hub.report('firefox', [tab(1, 'a.com')]);
    t = 91_000;
    expect(hub.view([]).browsers[0].connected).toBe(false);
  });

  it('sleep commands are delivered once, with the next report', () => {
    const hub = mk();
    hub.report('firefox', [tab(1, 'a.com', { active: true }), tab(2, 'a.com'), tab(3, 'b.com'), tab(4, 'b.com', { pinned: true }), tab(5, 'c.com', { audible: true })]);
    hub.requestSleep('firefox', { inactive: true });
    const r = hub.report('firefox', []);
    expect(r.commands).toEqual([{ action: 'sleep', tabIds: [2, 3] }]);
    expect(hub.report('firefox', []).commands).toEqual([]);
  });

  it('sleep by site only targets that site and container', () => {
    const hub = mk();
    hub.report('firefox', [tab(1, 'aws.com', { container: 'prod' }), tab(2, 'aws.com', { container: 'dev' }), tab(3, 'gmail.com')]);
    hub.requestSleep('firefox', { host: 'aws.com', container: 'prod' });
    expect(hub.report('firefox', []).commands).toEqual([{ action: 'sleep', tabIds: [1] }]);
  });

  it('settings: defaults, update, never-sleep hosts excluded from inactive sleep', () => {
    const hub = mk();
    expect(hub.settings()).toEqual({ autoSleepMinutes: 5, neverSleep: [] });
    hub.setSettings({ neverSleep: ['mail.google.com'], autoSleepMinutes: 10 });
    hub.report('brave', [tab(1, 'mail.google.com'), tab(2, 'x.com')]);
    hub.requestSleep('brave', { inactive: true });
    const r = hub.report('brave', []);
    expect(r.commands).toEqual([{ action: 'sleep', tabIds: [2] }]);
    expect(r.settings).toEqual({ autoSleepMinutes: 10, neverSleep: ['mail.google.com'] });
  });

  it('rejects out-of-range settings', () => {
    expect(() => mk().setSettings({ autoSleepMinutes: 0 })).toThrow();
    expect(() => mk().setSettings({ autoSleepMinutes: 241 })).toThrow();
  });
});

import { startServer, auth, TOKEN } from './helpers.js';

describe('tab actions and tab list', () => {
  const mk = () => new BrowserHub({ profiles: new Profiles(':memory:'), now: () => 100_000 });
  it('per-site tab items with favicon, most recent first', () => {
    const hub = mk();
    hub.report('brave', [tab(1, 'a.com', { lastAccessed: 5, favIcon: 'https://a.com/f.ico' }), tab(2, 'a.com', { lastAccessed: 9 })]);
    const site = hub.view([]).browsers[0].sites[0];
    expect(site.favIcon).toBe('https://a.com/f.ico');
    expect(site.items.map((t) => t.id)).toEqual([2, 1]);
  });
  it('queues close / reload / focus for known tabs only, delivered once in order', () => {
    const hub = mk();
    hub.report('brave', [tab(1, 'a.com'), tab(2, 'b.com'), tab(3, 'c.com')]);
    expect(hub.requestTabs('brave', 'close', [1, 2, 99])).toBe(2);
    expect(hub.requestTabs('brave', 'focus', [3, 1])).toBe(1);
    expect(hub.requestTabs('brave', 'sleep', [3])).toBe(1);
    expect(hub.requestTabs('brave', 'reload', [99])).toBe(0);
    expect(hub.takeCommands('brave')).toEqual([
      { action: 'sleep', tabIds: [3] }, { action: 'close', tabIds: [1, 2] }, { action: 'focus', tabIds: [3] },
    ]);
    expect(hub.takeCommands('brave')).toEqual([]);
  });
  it('saved reports leave out favicons', () => {
    const profiles = new Profiles(':memory:');
    new BrowserHub({ profiles }).report('brave', [tab(1, 'a.com', { favIcon: 'data:image/png;base64,AAAA' })]);
    expect(JSON.stringify(profiles.getSetting('browser-reports'))).not.toContain('data:image');
  });
});

describe('browser routes', () => {
  const BKEY = 'c'.repeat(64);
  async function ctx() {
    const profiles = new Profiles(':memory:');
    const hub = new BrowserHub({ profiles });
    const procs = [proc(5, '/Applications/Firefox.app/Contents/MacOS/firefox', 600)];
    const sampler = { latest: () => null, history: () => [], on: () => {}, latestProcesses: () => procs } as any;
    return startServer({ sampler, browsers: { hub, key: BKEY } });
  }
  const bkey = { Authorization: `Bearer ${BKEY}` };

  it('the add-on reports with its own key and gets commands + settings back', async () => {
    const { call } = await ctx();
    const r = await call('POST', '/v1/browser/report', { browser: 'firefox', tabs: [tab(1, 'a.com'), tab(2, 'b.com', { active: true })] }, bkey);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ commands: [], settings: { autoSleepMinutes: 5, neverSleep: [] } });
    const v = await (await call('GET', '/v1/browsers')).json();
    expect(v.browsers[0]).toMatchObject({ id: 'firefox', connected: true, tabs: 2, memoryMB: 600 });
  });

  it('the browser key can do nothing else', async () => {
    const { call } = await ctx();
    for (const [m, p] of [['GET', '/v1/browsers'], ['GET', '/v1/queue'], ['PATCH', '/v1/limits'], ['GET', '/v1/browser-key']] as const) {
      expect((await call(m, p, m === 'PATCH' ? { paused: true } : undefined, bkey)).status, p).toBe(401);
    }
  });

  it('accepts a big report: many tabs with inline favicons (> 64 KB)', async () => {
    const { call } = await ctx();
    const icon = `data:image/png;base64,${'A'.repeat(4000)}`;
    const tabs = Array.from({ length: 300 }, (_, i) => tab(i + 1, `s${i}.com`, { favIcon: icon }));
    const r = await call('POST', '/v1/browser/report', { browser: 'firefox', tabs }, bkey);
    expect(r.status).toBe(200);
  });

  it('rejects malformed reports', async () => {
    const { call } = await ctx();
    expect((await call('POST', '/v1/browser/report', { browser: 'netscape', tabs: [] }, bkey)).status).toBe(400);
    expect((await call('POST', '/v1/browser/report', { browser: 'firefox', tabs: [{ id: 'x' }] }, bkey)).status).toBe(400);
  });

  it('app: sleep inactive / by site, settings, and the key to pair the add-on', async () => {
    const { call } = await ctx();
    await call('POST', '/v1/browser/report', { browser: 'firefox', tabs: [tab(1, 'a.com'), tab(2, 'b.com')] }, bkey);
    expect(await (await call('POST', '/v1/browsers/firefox/sleep', { host: 'b.com', container: null })).json()).toEqual({ queued: 1 });
    expect((await (await call('POST', '/v1/browser/report', { browser: 'firefox', tabs: [] }, bkey)).json()).commands)
      .toEqual([{ action: 'sleep', tabIds: [2] }]);
    expect((await call('PATCH', '/v1/browser-settings', { autoSleepMinutes: 0 })).status).toBe(400);
    expect(await (await call('PATCH', '/v1/browser-settings', { neverSleep: ['Mail.Google.com'] })).json())
      .toEqual({ autoSleepMinutes: 5, neverSleep: ['mail.google.com'] });
    expect(await (await call('GET', '/v1/browser-key')).json()).toEqual({ key: BKEY });
    void TOKEN; void auth;
  });

  it('app queues tab actions; the add-on picks them up with its key', async () => {
    const { call } = await ctx();
    await call('POST', '/v1/browser/report', { browser: 'firefox', tabs: [tab(1, 'a.com', { favIcon: 'javascript:alert(1)' } as never), tab(2, 'b.com')] }, bkey);
    const v = await (await call('GET', '/v1/browsers')).json();
    expect(v.browsers[0].sites.flatMap((s: { items: Array<{ favIcon: unknown }> }) => s.items.map((t) => t.favIcon))).toEqual([null, null]);
    expect(await (await call('POST', '/v1/browsers/firefox/tabs', { action: 'close', tabIds: [2] })).json()).toEqual({ queued: 1 });
    expect((await call('POST', '/v1/browsers/firefox/tabs', { action: 'explode', tabIds: [2] })).status).toBe(400);
    expect((await call('GET', '/v1/browser/commands?browser=firefox', undefined, {})).status).toBe(401);
    expect(await (await call('GET', '/v1/browser/commands?browser=firefox', undefined, bkey)).json())
      .toEqual({ commands: [{ action: 'close', tabIds: [2] }] });
    expect((await call('GET', '/v1/browser/commands?browser=netscape', undefined, bkey)).status).toBe(400);
  });
});

describe('add-on CORS (Firefox preflight)', () => {
  const BKEY = 'c'.repeat(64);
  async function ctx() {
    const hub = new BrowserHub({ profiles: new Profiles(':memory:') });
    const sampler = { latest: () => null, history: () => [], on: () => {}, latestProcesses: () => [] } as any;
    return startServer({ sampler, browsers: { hub, key: BKEY } });
  }
  const origin = 'moz-extension://1b2c3d4e-0000-4000-8000-123456789abc';

  it('answers the preflight for the report endpoint from an add-on origin', async () => {
    const { base } = await ctx();
    const r = await fetch(`${base}/v1/browser/report`, { method: 'OPTIONS', headers: {
      Origin: origin, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'authorization,content-type' } });
    expect(r.status).toBe(204);
    expect(r.headers.get('access-control-allow-origin')).toBe(origin);
    expect(r.headers.get('access-control-allow-headers')?.toLowerCase()).toContain('authorization');
  });

  it('the report response carries the allow-origin header for add-ons', async () => {
    const { call } = await ctx();
    const r = await call('POST', '/v1/browser/report', { browser: 'firefox', tabs: [] }, { Authorization: `Bearer ${BKEY}`, Origin: origin });
    expect(r.status).toBe(200);
    expect(r.headers.get('access-control-allow-origin')).toBe(origin);
  });

  it('no CORS for web pages or for any other endpoint', async () => {
    const { base } = await ctx();
    const web = await fetch(`${base}/v1/browser/report`, { method: 'OPTIONS', headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'POST' } });
    expect(web.headers.get('access-control-allow-origin')).toBeNull();
    const other = await fetch(`${base}/v1/queue`, { method: 'OPTIONS', headers: { Origin: origin, 'Access-Control-Request-Method': 'GET' } });
    expect(other.headers.get('access-control-allow-origin')).toBeNull();
  });
});
