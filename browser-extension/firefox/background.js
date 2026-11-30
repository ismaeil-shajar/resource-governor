// Governor Tabs: reports tabs to the local Resource Governor, sleeps idle tabs, runs sleep commands from the app.
import { nextStatus, pickAutoSleep, retryDelayMs, toReportTab } from './core.js';

const api = globalThis.browser ?? globalThis.chrome;
const ENDPOINT = 'http://127.0.0.1:47800/v1/browser/report';
const COMMANDS = 'http://127.0.0.1:47800/v1/browser/commands';
const BROWSER = navigator.userAgent.includes('Firefox') ? 'firefox' : 'brave';
let settings = { autoSleepMinutes: 5, neverSleep: [] };
let timer = null;
let retry = null;

async function setStatus(ok, error) {
  const { status } = await api.storage.local.get('status');
  const next = nextStatus(status, ok, Date.now(), error);
  await api.storage.local.set({ status: next });
  // After a failure (e.g. the governor restarting) try again soon instead of waiting for the 30 s alarm.
  clearTimeout(retry);
  if (!ok && retryDelayMs(next.failures) < 30_000) retry = setTimeout(sync, retryDelayMs(next.failures));
}

async function containerNames() {
  if (!api.contextualIdentities) return new Map();
  try {
    return new Map((await api.contextualIdentities.query({})).map((c) => [c.cookieStoreId, c.name]));
  } catch { return new Map(); }
}

/** Chromium builds without tab.lastAccessed: remember when each tab was last active ourselves. */
async function withLastAccessed(tabs) {
  if (tabs.every((t) => typeof t.lastAccessed === 'number')) return tabs;
  const { seen = {} } = await api.storage.local.get('seen');
  const now = Date.now();
  for (const t of tabs) if (t.active || !seen[t.id]) seen[t.id] = now;
  await api.storage.local.set({ seen });
  return tabs.map((t) => ({ ...t, lastAccessed: t.lastAccessed ?? seen[t.id] }));
}

async function discard(ids) {
  for (const id of ids) {
    try { await api.tabs.discard(id); } catch { /* tab closed or can't be discarded */ }
  }
}

/** Run commands from the app: sleep, close, reload, focus. Returns true when something changed. */
async function runCommands(commands) {
  let changed = false;
  for (const c of commands ?? []) {
    const ids = Array.isArray(c.tabIds) ? c.tabIds.filter((id) => Number.isInteger(id)) : [];
    if (!ids.length) continue;
    changed = true;
    try {
      if (c.action === 'sleep') await discard(ids);
      else if (c.action === 'close') await api.tabs.remove(ids);
      else if (c.action === 'reload') for (const id of ids) await api.tabs.reload(id);
      else if (c.action === 'focus') {
        const tab = await api.tabs.update(ids[0], { active: true });
        if (tab?.windowId !== undefined) await api.windows.update(tab.windowId, { focused: true });
      }
    } catch { /* tab already gone */ }
  }
  return changed;
}

/** Light check for commands between reports, so Focus / Close from the app feel immediate. */
async function poll() {
  const { key } = await api.storage.local.get('key');
  if (!key) return;
  try {
    const res = await fetch(`${COMMANDS}?browser=${BROWSER}`, { headers: { Authorization: `Bearer ${key}` } });
    if (res.ok && await runCommands((await res.json()).commands)) soon();
  } catch { /* governor not running */ }
}

async function sync() {
  const { key } = await api.storage.local.get('key');
  const tabs = await withLastAccessed(await api.tabs.query({}));
  if (key) {
    try {
      const names = await containerNames();
      const res = await fetch(ENDPOINT, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        body: JSON.stringify({ browser: BROWSER, tabs: tabs.map((t) => toReportTab(t, names)) }),
      });
      if (res.ok) {
        const body = await res.json();
        settings = body.settings ?? settings;
        const changed = await runCommands(body.commands);
        await setStatus(true);
        // Report the result right away so the app shows the change within seconds.
        if (changed) soon();
      } else {
        await setStatus(false, `governor answered ${res.status}`);
      }
    } catch {
      // Governor not running: keep auto-sleeping with the last known settings.
      await setStatus(false, 'governor not reachable');
    }
  }
  await discard(pickAutoSleep(tabs, Date.now(), settings));
}

function soon() {
  clearTimeout(timer);
  timer = setTimeout(sync, 1000);
}

// Runs while the background page / service worker is alive (tab events and the alarm keep waking it).
setInterval(poll, 2000);

api.alarms.create('sync', { periodInMinutes: 0.5 });
api.alarms.onAlarm.addListener((a) => { if (a.name === 'sync') sync(); });
for (const ev of [api.tabs.onActivated, api.tabs.onUpdated, api.tabs.onRemoved, api.tabs.onCreated]) ev.addListener(soon);
api.runtime.onMessage?.addListener((msg) => { if (msg === 'sync-now') sync(); });
sync();
