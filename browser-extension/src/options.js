const api = globalThis.browser ?? globalThis.chrome;
const $ = (id) => document.getElementById(id);

async function show() {
  const { key, status } = await api.storage.local.get(['key', 'status']);
  $('key').value = key ?? '';
  if (!key) { $('status').textContent = 'Not paired yet.'; $('status').className = 'bad'; return; }
  if (!status) { $('status').textContent = 'Paired — waiting for the first sync…'; $('status').className = ''; return; }
  const when = new Date(status.lastOk ?? status.at).toLocaleTimeString();
  const text = {
    connected: `Connected · last sync ${when}`,
    reconnecting: `Reconnecting… (last sync ${when})`,
    problem: `Problem: ${status.error} — last good sync ${status.lastOk ? when : 'never'}`,
  };
  $('status').textContent = text[status.state] ?? 'Waiting for the first sync…';
  $('status').className = status.state === 'connected' ? 'ok' : status.state === 'problem' ? 'bad' : 'warn';
}

$('save').addEventListener('click', async () => {
  const key = $('key').value.trim();
  if (!/^[0-9a-f]{64}$/.test(key)) { $('status').textContent = 'That is not a browser key (64 hex characters).'; $('status').className = 'bad'; return; }
  await api.storage.local.set({ key, status: null });  // fresh pairing: forget old failures
  api.runtime.sendMessage('sync-now');
  setTimeout(show, 2500);
});
show();
setInterval(show, 5000);
