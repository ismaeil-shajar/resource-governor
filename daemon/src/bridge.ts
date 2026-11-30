// DeskBridge, Mac side: the same protocol as deskbridge.py's mac role, so the Linux agent is unchanged.
import { createHash } from 'node:crypto';
import net from 'node:net';

export const MAX_CLIP = 1_000_000;          // characters; larger clipboards are not synced
export const MAX_LINE = 8 * 1024 * 1024;    // bytes per protocol line
export const URL_RE = /^https?:\/\/[^\s"'<>]+$/i;

const sha = (t: string) => createHash('sha256').update(t).digest('hex');

/** Decides when the Mac clipboard has new text worth sending (never what was there at start or what Linux just sent). */
export class ClipWatcher {
  private last: string | null;

  constructor(initial: string | null) {
    this.last = initial ? sha(initial) : null;
  }

  poll(text: string | null): string | null {
    if (!text || text.length > MAX_CLIP) return null;
    const h = sha(text);
    if (h === this.last) return null;
    this.last = h;
    return text;
  }

  /** Text we put on the clipboard ourselves — don't send it back. */
  applied(text: string): void {
    this.last = sha(text);
  }
}

/** Newline-delimited JSON objects; bad lines and over-long lines are dropped. */
export class LineDecoder {
  private buf = '';

  push(chunk: Buffer): Array<Record<string, unknown>> {
    this.buf += chunk.toString('utf8');
    if (this.buf.length > MAX_LINE && !this.buf.includes('\n')) this.buf = '';
    const lines = this.buf.split('\n');
    this.buf = lines.pop() ?? '';
    const out: Array<Record<string, unknown>> = [];
    for (const line of lines) {
      try {
        const m = JSON.parse(line);
        if (m && typeof m === 'object' && !Array.isArray(m)) out.push(m);
      } catch { /* skip */ }
    }
    return out;
  }
}

export interface RemoteInfo { sock: string; home: string; version: string }
export interface Tunnel { exited: Promise<string>; kill(): void }

export interface SessionDeps {
  /** `ssh host deskbridge info` */
  info(host: string): Promise<RemoteInfo>;
  /** ssh -N -L localSocket:remoteSock [-D 127.0.0.1:port] host; `exited` resolves with ssh's stderr when it ends. */
  openTunnel(host: string, localSocket: string, remoteSock: string, socksPort: number): Tunnel;
  localSocket: string;
  getClipboard(): Promise<string | null>;
  setClipboard(text: string): Promise<void>;
  openUrl(url: string): void;
  isPaused(): boolean;
  writeStatus(connected: boolean, error: string): void;
  pollMs?: number;
  pingMs?: number;
  connectTimeoutMs?: number;
}

function connect(path: string): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const s = net.createConnection(path);
    s.once('connect', () => resolve(s));
    s.once('error', reject);
  });
}

/** One connected session. Never resolves: rejects with the reason it ended. */
export async function runSession(host: string, socksPort: number, d: SessionDeps): Promise<never> {
  const info = await d.info(host);
  const tunnel = d.openTunnel(host, d.localSocket, info.sock, socksPort);
  let tunnelErr: string | null = null;
  void tunnel.exited.then((e) => { tunnelErr = e || 'ssh exited'; });
  const timers: NodeJS.Timeout[] = [];
  let sock: net.Socket | null = null;
  try {
    const deadline = Date.now() + (d.connectTimeoutMs ?? 12_000);
    while (!sock) {
      await new Promise((r) => setImmediate(r));
      if (tunnelErr !== null) throw new Error(`ssh tunnel failed: ${String(tunnelErr).slice(-300)}`);
      try {
        sock = await connect(d.localSocket);
      } catch {
        if (Date.now() > deadline) throw new Error('tunnel did not come up');
        await new Promise((r) => setTimeout(r, 200));
      }
    }
    const s = sock;
    const send = (o: object) => { if (!s.destroyed) s.write(`${JSON.stringify(o)}\n`); };
    send({ t: 'hello' });
    const watcher = new ClipWatcher(await d.getClipboard());
    d.writeStatus(true, '');

    return await new Promise<never>((_, reject) => {
      const dec = new LineDecoder();
      s.on('data', (chunk: Buffer) => {
        for (const m of dec.push(chunk)) {
          if (m.t === 'clip' && typeof m.text === 'string' && !d.isPaused() && m.text.length <= MAX_CLIP) {
            watcher.applied(m.text);
            void d.setClipboard(m.text);
          } else if (m.t === 'url' && typeof m.url === 'string' && URL_RE.test(m.url)) {
            d.openUrl(m.url);
          }
        }
      });
      s.on('close', () => reject(new Error('connection closed')));
      s.on('error', () => { /* close follows */ });
      void tunnel.exited.then((e) => reject(new Error(`ssh tunnel ended: ${String(e).slice(-300)}`)));

      let polling = false;
      timers.push(setInterval(async () => {
        if (polling || d.isPaused()) return;
        polling = true;
        try {
          const text = watcher.poll(await d.getClipboard());
          if (text) send({ t: 'clip', text });
        } finally { polling = false; }
      }, d.pollMs ?? 600));
      timers.push(setInterval(() => send({ t: 'ping' }), d.pingMs ?? 10_000));
    });
  } finally {
    timers.forEach(clearInterval);
    sock?.destroy();
    tunnel.kill();
  }
}
