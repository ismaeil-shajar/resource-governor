// DeskBridge Mac side, wired to the real machine: ssh, pbcopy/pbpaste, launchd, Mac apps.
import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { LineDecoder, MAX_CLIP, runSession, URL_RE, type RemoteInfo, type SessionDeps, type Tunnel } from './bridge.js';

export const DEFAULT_CONF_DIR = process.env.DESKBRIDGE_HOME ?? join(homedir(), '.config', 'deskbridge');
const HOST_RE = /^[A-Za-z0-9._@-]+$/;
const SSH_BASE = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=6'];
// launchd starts us with a minimal locale; keep Arabic and other non-ASCII text intact in pbcopy/pbpaste.
const UTF8_ENV = { ...process.env, LANG: 'en_US.UTF-8', LC_CTYPE: 'UTF-8', PATH: `${process.env.PATH ?? ''}:/opt/homebrew/bin:/usr/local/bin` };

interface Config { host?: string; socks_port?: number }

function readJson<T>(path: string): T | Record<string, never> {
  try { return JSON.parse(readFileSync(path, 'utf8')) as T; } catch { return {}; }
}

function writeJson(dir: string, name: string, obj: unknown): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = join(dir, `${name}.tmp`);
  writeFileSync(tmp, JSON.stringify(obj));
  renameSync(tmp, join(dir, name));
}

const config = (dir: string): Config => readJson<Config>(join(dir, 'config.json'));
const socksPort = (c: Config) => (typeof c.socks_port === 'number' ? c.socks_port : 1080);

export interface BridgeStatus {
  host: string; connected: boolean; error: string; time: number | null; paused: boolean; socksPort: number;
}

export function readBridgeStatus(dir = DEFAULT_CONF_DIR): BridgeStatus {
  const st = readJson<{ connected?: boolean; host?: string; error?: string; time?: number }>(join(dir, 'status.json'));
  const c = config(dir);
  return {
    host: c.host ?? st.host ?? '', connected: st.connected === true, error: st.error ?? '', time: st.time ?? null,
    paused: existsSync(join(dir, 'paused')), socksPort: socksPort(c),
  };
}

function writeStatus(dir: string, connected: boolean, host: string, error: string): void {
  writeJson(dir, 'status.json', { connected, host, error, time: Math.floor(Date.now() / 1000) });
}

/** Real machine dependencies for one session. */
export function macDeps(dir: string, onTunnel: (t: Tunnel) => void): SessionDeps {
  return {
    localSocket: join(dir, 'local.sock'),
    info: (host) => new Promise<RemoteInfo>((resolve, reject) => {
      execFile('ssh', [...SSH_BASE, host, 'deskbridge info'], { timeout: 20_000, env: UTF8_ENV }, (err, stdout, stderr) => {
        if (err) return reject(new Error(`cannot reach ${host}: ${String(stderr).trim().slice(-200) || err.message}`));
        try {
          const info = JSON.parse(stdout) as RemoteInfo;
          writeJson(dir, 'remote.json', info);
          resolve(info);
        } catch { reject(new Error(`unexpected answer from ${host}`)); }
      });
    }),
    openTunnel: (host, localSocket, remoteSock, port) => {
      try { unlinkSync(localSocket); } catch { /* not there */ }
      const args = [...SSH_BASE, '-N', '-o', 'ExitOnForwardFailure=yes', '-o', 'ServerAliveInterval=10',
        '-o', 'ServerAliveCountMax=3', '-o', 'StreamLocalBindUnlink=yes', '-o', 'StreamLocalBindMask=0177',
        '-L', `${localSocket}:${remoteSock}`, ...(port ? ['-D', `127.0.0.1:${port}`] : []), host];
      const p = spawn('ssh', args, { stdio: ['ignore', 'ignore', 'pipe'], env: UTF8_ENV });
      let stderr = '';
      p.stderr.on('data', (c: Buffer) => { stderr = (stderr + c.toString()).slice(-2000); });
      const t: Tunnel = {
        exited: new Promise((r) => { p.on('exit', () => r(stderr.trim() || 'ssh exited')); p.on('error', (e) => r(e.message)); }),
        kill: () => { if (p.exitCode === null) p.kill('SIGTERM'); },
      };
      onTunnel(t);
      return t;
    },
    getClipboard: () => new Promise((resolve) => {
      execFile('pbpaste', [], { timeout: 3000, env: UTF8_ENV, maxBuffer: 8 * 1024 * 1024 }, (err, out) => resolve(err ? null : out));
    }),
    setClipboard: (text) => new Promise((resolve) => {
      if (!text || text.length > MAX_CLIP) return resolve();
      const p = spawn('pbcopy', [], { env: UTF8_ENV, stdio: ['pipe', 'ignore', 'ignore'] });
      p.on('close', () => resolve());
      p.on('error', () => resolve());
      p.stdin.end(text);
    }),
    openUrl: (url) => { if (URL_RE.test(url)) execFile('open', [url], () => {}); },
    isPaused: () => existsSync(join(dir, 'paused')),
    writeStatus: () => { /* replaced by the runner, which knows the host */ },
  };
}

/** Keeps one DeskBridge session alive while enabled; reconnects 4 s after any drop. */
export class BridgeRunner {
  private readonly dir: string;
  private readonly session: (host: string, port: number, onTunnel: (t: Tunnel) => void, status: (c: boolean, e: string) => void) => Promise<never>;
  private readonly sleep: (ms: number) => Promise<void>;
  private running = false;
  private tunnel: Tunnel | null = null;
  private loop: Promise<void> | null = null;

  constructor(opts: {
    confDir?: string;
    session?: (host: string, port: number, onTunnel: (t: Tunnel) => void, status: (c: boolean, e: string) => void) => Promise<never>;
    sleep?: (ms: number) => Promise<void>;
  } = {}) {
    this.dir = opts.confDir ?? DEFAULT_CONF_DIR;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.session = opts.session ?? ((host, port, onTunnel, status) =>
      runSession(host, port, { ...macDeps(this.dir, onTunnel), writeStatus: status }));
  }

  get active(): boolean { return this.running; }

  /** Start in the background (no-op if already running). */
  start(): void {
    if (this.running) return;
    this.loop = this.run();
  }

  /** Run until stop(); exposed for tests. */
  async run(): Promise<void> {
    this.running = true;
    while (this.running) {
      const c = config(this.dir);
      const host = c.host ?? '';
      if (!host) {
        writeStatus(this.dir, false, '', 'not set up - run: gov bridge setup user@linux-host');
        await this.sleep(10_000);
        continue;
      }
      let err = 'connection closed';
      try {
        await this.session(host, socksPort(c), (t) => { this.tunnel = t; },
          (connected, error) => writeStatus(this.dir, connected, host, error));
      } catch (e) { err = (e as Error).message; }
      this.tunnel = null;
      if (!this.running) break;
      writeStatus(this.dir, false, host, err);
      await this.sleep(4000);
    }
  }

  async stop(): Promise<void> {
    this.running = false;
    this.tunnel?.kill();
    writeStatus(this.dir, false, config(this.dir).host ?? '', 'turned off in Governor');
    await Promise.race([this.loop, new Promise((r) => setTimeout(r, 5000))]);
  }
}

export interface ActionResult { ok: boolean; message: string }

/** The Mac-side DeskBridge commands (menu items / `gov bridge <cmd>`). */
export class BridgeActions {
  private readonly dir: string;
  private readonly runCmd: (cmd: string, args: string[]) => void;
  private readonly clipboard: () => Promise<string | null>;
  private readonly exists: (p: string) => boolean;

  constructor(opts: { confDir?: string; run?: (cmd: string, args: string[]) => void; clipboard?: () => Promise<string | null>; exists?: (p: string) => boolean } = {}) {
    this.dir = opts.confDir ?? DEFAULT_CONF_DIR;
    this.runCmd = opts.run ?? ((cmd, args) => { spawn(cmd, args, { detached: true, stdio: 'ignore', env: UTF8_ENV }).unref(); });
    this.clipboard = opts.clipboard ?? macDeps(this.dir, () => {}).getClipboard;
    this.exists = opts.exists ?? existsSync;
  }

  private host(): string | null { return config(this.dir).host ?? null; }

  async sendUrl(url?: string): Promise<ActionResult> {
    const u = (url ?? (await this.clipboard()) ?? '').trim();
    if (!URL_RE.test(u)) return { ok: false, message: 'No http(s) link given or found in the clipboard.' };
    try {
      const reply = await new Promise<Record<string, unknown>>((resolve, reject) => {
        const s = net.createConnection(join(this.dir, 'local.sock'));
        const dec = new LineDecoder();
        s.setTimeout(5000, () => { s.destroy(); reject(new Error('timeout')); });
        s.on('connect', () => s.write(`${JSON.stringify({ t: 'url', url: u })}\n`));
        s.on('data', (c: Buffer) => { const m = dec.push(c)[0]; if (m) { resolve(m); s.end(); } });
        s.on('error', reject);
        s.on('close', () => resolve({}));
      });
      return reply.opened ? { ok: true, message: 'Link opened on Linux.' } : { ok: false, message: 'Linux could not open the link.' };
    } catch {
      return { ok: false, message: 'DeskBridge is not connected.' };
    }
  }

  async pause(on: boolean): Promise<ActionResult> {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const p = join(this.dir, 'paused');
    if (on) writeFileSync(p, ''); else if (existsSync(p)) unlinkSync(p);
    return { ok: true, message: on ? 'Clipboard sync paused' : 'Clipboard sync resumed' };
  }

  async setup(host: string): Promise<ActionResult> {
    if (!HOST_RE.test(host)) return { ok: false, message: 'Host may only contain letters, digits, . _ @ -' };
    const c = config(this.dir);
    writeJson(this.dir, 'config.json', { ...c, host, socks_port: socksPort(c) });
    return { ok: true, message: `Saved: ${host}` };
  }

  async code(path?: string): Promise<ActionResult> {
    const host = this.host();
    if (!host) return { ok: false, message: 'Not set up yet.' };
    const code = '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code';
    if (!this.exists(code)) return { ok: false, message: 'VS Code was not found.' };
    const home = readJson<{ home?: string }>(join(this.dir, 'remote.json')).home ?? '/';
    this.runCmd(code, ['--remote', `ssh-remote+${host}`, path ?? home]);
    return { ok: true, message: 'Opening VS Code on Linux' };
  }

  async files(): Promise<ActionResult> {
    const host = this.host();
    if (!host) return { ok: false, message: 'Not set up yet.' };
    const mnt = join(homedir(), 'LinuxFiles');
    const sshfs = ['/opt/homebrew/bin/sshfs', '/usr/local/bin/sshfs'].find((p) => this.exists(p));
    if (!sshfs) {
      await this.code();
      return { ok: false, message: 'Install macFUSE and sshfs to browse Linux files in Finder; opened in VS Code instead.' };
    }
    mkdirSync(mnt, { recursive: true });
    this.runCmd('/bin/sh', ['-c', `mount | grep -q " ${mnt} " || "${sshfs}" "${host}:" "${mnt}" -o reconnect,ServerAliveInterval=15,ServerAliveCountMax=3,volname=Linux; open "${mnt}"`]);
    return { ok: true, message: 'Opening Linux files in Finder' };
  }

  async browser(url?: string): Promise<ActionResult> {
    const port = socksPort(config(this.dir));
    const name = ['Google Chrome', 'Brave Browser', 'Microsoft Edge', 'Chromium'].find((n) => this.exists(`/Applications/${n}.app`));
    if (!name) return { ok: false, message: `No Chrome-family browser found. Set a SOCKS5 proxy to 127.0.0.1:${port} in any browser.` };
    const profile = join(homedir(), 'Library', 'Application Support', 'DeskBridge', 'vpn-browser');
    this.runCmd('open', ['-na', name, '--args', `--user-data-dir=${profile}`, `--proxy-server=socks5://127.0.0.1:${port}`,
      '--no-first-run', ...(url && URL_RE.test(url) ? [url] : [])]);
    return { ok: true, message: `Opening ${name} through the Linux VPN` };
  }

  async terminal(): Promise<ActionResult> {
    const host = this.host();
    if (!host) return { ok: false, message: 'Not set up yet.' };
    this.runCmd('osascript', ['-e', `tell application "Terminal" to do script "ssh ${host}"`, '-e', 'tell application "Terminal" to activate']);
    return { ok: true, message: 'Opening a terminal on Linux' };
  }
}
