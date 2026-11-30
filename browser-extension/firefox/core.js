// Pure logic for the Governor Tabs add-on (shared by Firefox and Brave; tested with vitest).

/** Lower-cased host of a URL, the URL itself for browser pages (about:, chrome:), or "?" if unparsable. */
export function hostOf(url) {
  if (typeof url !== 'string') return '?';
  if (/^(about|chrome|brave|moz-extension|chrome-extension|edge):/i.test(url)) return url.split(/[?#]/)[0];
  try { return new URL(url).hostname.toLowerCase() || '?'; } catch { return '?'; }
}

/** Favicon worth sending: an http(s) icon URL or a small inline image; anything else (or huge) is dropped. */
export function safeFavIcon(url) {
  if (typeof url !== 'string') return null;
  if (/^https?:\/\//i.test(url) && url.length <= 512) return url;
  if (/^data:image\/(png|x-icon|vnd\.microsoft\.icon|svg\+xml|gif|jpeg|webp);/i.test(url) && url.length <= 4096) return url;
  return null;
}

/** What the governor receives for a tab: host, container name and favicon — never the page URL. */
export function toReportTab(tab, containerNames) {
  return {
    id: tab.id, windowId: tab.windowId, title: (tab.title || '').slice(0, 300), host: hostOf(tab.url),
    favIcon: safeFavIcon(tab.favIconUrl),
    container: (tab.cookieStoreId && containerNames.get(tab.cookieStoreId)) || null,
    active: !!tab.active, pinned: !!tab.pinned, audible: !!tab.audible, discarded: !!tab.discarded,
    lastAccessed: typeof tab.lastAccessed === 'number' ? tab.lastAccessed : 0,
  };
}

/** Tab ids to put to sleep: unused for autoSleepMinutes, not visible/pinned/playing, not a never-sleep site. */
export function pickAutoSleep(tabs, now, settings) {
  const idleMs = settings.autoSleepMinutes * 60_000;
  const never = new Set(settings.neverSleep || []);
  return tabs.filter((t) => {
    if (t.active || t.pinned || t.audible || t.discarded) return false;
    if (!t.lastAccessed || now - t.lastAccessed < idleMs) return false;
    const host = hostOf(t.url);
    if (host === '?' || host.includes(':') || never.has(host)) return false;
    return true;
  }).map((t) => t.id);
}

const PROBLEM_AFTER = 3;

/** Connection status after a sync: a lone failure (e.g. the governor restarting) is "reconnecting", not a problem. */
export function nextStatus(prev, ok, now, error) {
  if (ok) return { state: 'connected', failures: 0, lastOk: now, at: now };
  const failures = (prev?.failures ?? 0) + 1;
  return { state: failures >= PROBLEM_AFTER ? 'problem' : 'reconnecting', failures, lastOk: prev?.lastOk ?? null, at: now, error };
}

/** Next sync delay: quick retries after a failure, otherwise the normal 30 s. */
export function retryDelayMs(failures) {
  return failures >= 1 && failures <= PROBLEM_AFTER ? 5_000 : 30_000;
}
