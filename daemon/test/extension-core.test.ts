import { describe, it, expect } from 'vitest';
// @ts-expect-error plain JS module shipped in the add-on
import { hostOf, safeFavIcon, toReportTab, pickAutoSleep, nextStatus, retryDelayMs } from '../../browser-extension/src/core.js';

const MIN = 60_000;
const t = (id: number, over: Record<string, unknown> = {}) =>
  ({ id, windowId: 1, title: `t${id}`, url: `https://site${id}.com/x`, active: false, pinned: false, audible: false, discarded: false, lastAccessed: 0, ...over });

describe('add-on core', () => {
  it('hostOf handles normal, internal and broken URLs', () => {
    expect(hostOf('https://Console.AWS.amazon.com/rds/home?x=1')).toBe('console.aws.amazon.com');
    expect(hostOf('about:newtab')).toBe('about:newtab');
    expect(hostOf('not a url')).toBe('?');
    expect(hostOf(undefined)).toBe('?');
  });

  it('report tabs carry host and container name, never the full URL', () => {
    const r = toReportTab(t(1, { url: 'https://mail.google.com/mail/u/0/#inbox/SECRET', cookieStoreId: 'firefox-container-2' }),
      new Map([['firefox-container-2', 'acme-dev']]));
    expect(r).toEqual({ id: 1, windowId: 1, title: 't1', host: 'mail.google.com', container: 'acme-dev', favIcon: null,
      active: false, pinned: false, audible: false, discarded: false, lastAccessed: 0 });
    expect(JSON.stringify(r)).not.toContain('SECRET');
  });

  it('favicons: http(s) URLs and small inline images only', () => {
    expect(safeFavIcon('https://mail.google.com/favicon.ico')).toBe('https://mail.google.com/favicon.ico');
    expect(safeFavIcon('data:image/png;base64,AAAA')).toBe('data:image/png;base64,AAAA');
    expect(safeFavIcon(`data:image/png;base64,${'A'.repeat(5000)}`)).toBeNull();
    expect(safeFavIcon('chrome://favicon/x')).toBeNull();
    expect(safeFavIcon('data:text/html,<script>')).toBeNull();
    expect(safeFavIcon(undefined)).toBeNull();
  });

  it('auto-sleep picks idle tabs only', () => {
    const now = 100 * MIN;
    const tabs = [
      t(1, { lastAccessed: now - 10 * MIN }),                       // idle → sleep
      t(2, { lastAccessed: now - 2 * MIN }),                        // recent → keep
      t(3, { lastAccessed: now - 10 * MIN, active: true }),         // visible → keep
      t(4, { lastAccessed: now - 10 * MIN, pinned: true }),         // pinned → keep
      t(5, { lastAccessed: now - 10 * MIN, audible: true }),        // playing → keep
      t(6, { lastAccessed: now - 10 * MIN, discarded: true }),      // already asleep
      t(7, { lastAccessed: now - 10 * MIN, url: 'https://mail.google.com/' }), // never-sleep host
      t(8, { lastAccessed: now - 10 * MIN, url: 'about:preferences' }),        // browser pages can't be discarded
      t(9, { lastAccessed: 0 }),                                    // unknown last use → keep
    ];
    expect(pickAutoSleep(tabs, now, { autoSleepMinutes: 5, neverSleep: ['mail.google.com'] })).toEqual([1]);
  });
});

describe('connection status', () => {
  it('one or two failed syncs are "reconnecting", three in a row a problem; success resets', () => {
    let st = nextStatus(null, true, 1);
    expect(st).toMatchObject({ state: 'connected', failures: 0, lastOk: 1 });
    st = nextStatus(st, false, 2, 'governor not reachable');
    expect(st).toMatchObject({ state: 'reconnecting', failures: 1, lastOk: 1 });
    st = nextStatus(st, false, 3, 'governor not reachable');
    expect(st.state).toBe('reconnecting');
    st = nextStatus(st, false, 4, 'governor not reachable');
    expect(st).toMatchObject({ state: 'problem', failures: 3, error: 'governor not reachable' });
    expect(nextStatus(st, true, 5)).toMatchObject({ state: 'connected', failures: 0, lastOk: 5 });
  });

  it('retries quickly after a failure, then falls back to the normal 30 s', () => {
    expect([0, 1, 2, 3, 4].map(retryDelayMs)).toEqual([30_000, 5_000, 5_000, 5_000, 30_000]);
  });
});
