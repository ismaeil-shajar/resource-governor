import { describe, it, expect, afterEach } from 'vitest';
import net from 'node:net';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ClipWatcher, LineDecoder, runSession, type SessionDeps } from '../src/bridge.js';

describe('ClipWatcher', () => {
  it('skips what was there at start, dedupes, ignores what it just applied, caps size', () => {
    const w = new ClipWatcher('old');
    expect(w.poll('old')).toBeNull();
    expect(w.poll('new')).toBe('new');
    expect(w.poll('new')).toBeNull();
    w.applied('from linux');
    expect(w.poll('from linux')).toBeNull();
    expect(w.poll('x'.repeat(1_000_001))).toBeNull();
    expect(w.poll('')).toBeNull();
    expect(w.poll(null)).toBeNull();
  });
});

describe('LineDecoder', () => {
  it('splits JSON lines across chunks, skips bad JSON and non-objects', () => {
    const d = new LineDecoder();
    expect(d.push(Buffer.from('{"t":"cl'))).toEqual([]);
    expect(d.push(Buffer.from('ip","text":"مرحبا"}\nnot json\n[1]\n{"t":"url"}\n'))).toEqual([{ t: 'clip', text: 'مرحبا' }, { t: 'url' }]);
  });
});

// ---- a fake Linux agent: real Unix socket, same protocol as deskbridge.py's linux role
let server: net.Server | null = null;
afterEach(() => { server?.close(); server = null; });

function fakeLinux() {
  const dir = mkdtempSync(join(tmpdir(), 'db-'));
  const path = join(dir, 'linux.sock');
  const got: Array<Record<string, unknown>> = [];
  let peer: net.Socket | null = null;
  server = net.createServer((s) => {
    peer = s;
    const dec = new LineDecoder();
    s.on('data', (c) => { for (const m of dec.push(c)) { got.push(m); if (m.t === 'hello') s.write('{"t":"hello","version":"1.0.0"}\n'); } });
  });
  return new Promise<{ path: string; got: typeof got; send: (o: object) => void; drop: () => void }>((r) =>
    server!.listen(path, () => r({ path, got, send: (o) => peer!.write(JSON.stringify(o) + '\n'), drop: () => peer!.destroy() })));
}

function deps(sockPath: string, over: Partial<SessionDeps> = {}) {
  let clip = 'before start';
  const opened: string[] = [];
  const status: Array<{ connected: boolean; error: string }> = [];
  let paused = false;
  const d: SessionDeps = {
    info: async () => ({ sock: '/run/user/1000/deskbridge.sock', home: '/home/u', version: '1.0.0' }),
    openTunnel: () => ({ exited: new Promise(() => {}), kill: () => {} }),
    localSocket: sockPath,
    getClipboard: async () => clip,
    setClipboard: async (t) => { clip = t; },
    openUrl: (u) => { opened.push(u); },
    isPaused: () => paused,
    writeStatus: (connected, error) => { status.push({ connected, error }); },
    pollMs: 20, pingMs: 60,
    ...over,
  };
  return { d, opened, status, setClip: (t: string) => { clip = t; }, getClip: () => clip, pause: (p: boolean) => { paused = p; } };
}
const until = async (f: () => boolean, ms = 2000) => { const t = Date.now(); while (!f()) { if (Date.now() - t > ms) throw new Error('timeout'); await new Promise((r) => setTimeout(r, 10)); } };

describe('runSession against a fake Linux agent', () => {
  it('says hello, syncs clipboard both ways, opens only http(s) links, pings, honours pause', async () => {
    const linux = await fakeLinux();
    const h = deps(linux.path);
    const session = runSession('u@linux', 1080, h.d);
    await until(() => linux.got.some((m) => m.t === 'hello'));
    await until(() => h.status.some((s) => s.connected));
    expect(linux.got.some((m) => m.t === 'clip')).toBe(false);          // content from before start is never pushed

    linux.send({ t: 'clip', text: 'from linux' });
    await until(() => h.getClip() === 'from linux');
    h.setClip('from mac');
    await until(() => linux.got.some((m) => m.t === 'clip' && m.text === 'from mac'));
    expect(linux.got.filter((m) => m.t === 'clip' && m.text === 'from linux')).toEqual([]); // no echo back

    linux.send({ t: 'url', url: 'https://example.com/a' });
    linux.send({ t: 'url', url: 'file:///etc/passwd' });
    await until(() => h.opened.length === 1);
    await new Promise((r) => setTimeout(r, 50));
    expect(h.opened).toEqual(['https://example.com/a']);

    await until(() => linux.got.some((m) => m.t === 'ping'));

    h.pause(true);
    h.setClip('secret');
    linux.send({ t: 'clip', text: 'ignored while paused' });
    await new Promise((r) => setTimeout(r, 100));
    expect(linux.got.some((m) => m.text === 'secret')).toBe(false);
    expect(h.getClip()).toBe('secret');

    linux.drop();
    await expect(session).rejects.toThrow(/connection closed/);
  });

  it('fails clearly when the Linux side cannot be reached', async () => {
    const h = deps('/nonexistent.sock', { info: async () => { throw new Error('cannot reach u@linux: Connection refused'); } });
    await expect(runSession('u@linux', 1080, h.d)).rejects.toThrow(/Connection refused/);
  });

  it('fails when the tunnel exits', async () => {
    const h = deps('/nonexistent.sock', { openTunnel: () => ({ exited: Promise.resolve('ssh: bind 127.0.0.1:1080: Address already in use'), kill: () => {} }) });
    await expect(runSession('u@linux', 1080, h.d)).rejects.toThrow(/Address already in use/);
  });
});
