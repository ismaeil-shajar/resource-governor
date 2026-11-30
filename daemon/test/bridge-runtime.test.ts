import { describe, it, expect, afterEach } from 'vitest';
import net from 'node:net';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BridgeRunner, BridgeActions, readBridgeStatus } from '../src/bridge-runtime.js';
import { LineDecoder } from '../src/bridge.js';

const conf = () => mkdtempSync(join(tmpdir(), 'dbconf-'));
let server: net.Server | null = null;
afterEach(() => { server?.close(); server = null; });

describe('BridgeRunner', () => {
  it('writes "not set up" without a host, retries after failures, stops on request', async () => {
    const dir = conf();
    const sleeps: number[] = [];
    let attempts = 0;
    let seen: Record<string, unknown> = {};
    const r = new BridgeRunner({
      confDir: dir,
      session: async () => { attempts++; throw new Error('cannot reach u@h: refused'); },
      sleep: async (ms) => { sleeps.push(ms); seen = JSON.parse(readFileSync(join(dir, 'status.json'), 'utf8')); void r.stop(); },
    });
    await r.run();
    expect(sleeps).toEqual([10_000]);
    expect(seen).toMatchObject({ connected: false, host: '', error: expect.stringContaining('not set up') });
    expect(readBridgeStatus(dir).error).toBe('turned off in Governor');
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ host: 'u@h', socks_port: 1080 }));
    sleeps.length = 0;
    let seen2 = readBridgeStatus(dir);
    const r2 = new BridgeRunner({ confDir: dir, session: async () => { attempts++; throw new Error('cannot reach u@h: refused'); },
      sleep: async (ms) => { sleeps.push(ms); seen2 = readBridgeStatus(dir); if (sleeps.length >= 2) void r2.stop(); } });
    await r2.run();
    expect(attempts).toBe(2);
    expect(sleeps).toEqual([4000, 4000]);
    expect(seen2).toMatchObject({ host: 'u@h', connected: false, error: 'cannot reach u@h: refused', socksPort: 1080, paused: false });
  });
});

describe('BridgeActions', () => {
  it('send-url asks Linux over the local socket and reports the answer', async () => {
    const dir = conf();
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ host: 'u@h' }));
    await new Promise<void>((res) => {
      server = net.createServer((s) => {
        const dec = new LineDecoder();
        s.on('data', (c) => { for (const m of dec.push(c)) if (m.t === 'url') s.end(JSON.stringify({ t: 'ok', opened: m.url === 'https://x.com' }) + '\n'); });
      }).listen(join(dir, 'local.sock'), () => res());
    });
    const a = new BridgeActions({ confDir: dir, run: () => {}, clipboard: async () => 'https://x.com' });
    expect(await a.sendUrl()).toEqual({ ok: true, message: 'Link opened on Linux.' });
    expect(await a.sendUrl('ftp://nope')).toEqual({ ok: false, message: 'No http(s) link given or found in the clipboard.' });
  });

  it('send-url when not connected says so', async () => {
    const a = new BridgeActions({ confDir: conf(), run: () => {}, clipboard: async () => 'https://x.com' });
    expect(await a.sendUrl()).toEqual({ ok: false, message: 'DeskBridge is not connected.' });
  });

  it('pause/resume use the same paused file as the CLI; setup validates the host', async () => {
    const dir = conf();
    const a = new BridgeActions({ confDir: dir, run: () => {}, clipboard: async () => null });
    expect((await a.pause(true)).ok).toBe(true);
    expect(existsSync(join(dir, 'paused'))).toBe(true);
    await a.pause(false);
    expect(existsSync(join(dir, 'paused'))).toBe(false);
    expect((await a.setup('bad host; rm -rf')).ok).toBe(false);
    expect((await a.setup('dev@192.168.1.50')).ok).toBe(true);
    expect(JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8'))).toEqual({ host: 'dev@192.168.1.50', socks_port: 1080 });
  });

  it('terminal / code / browser launch the right Mac apps', async () => {
    const dir = conf();
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ host: 'u@h', socks_port: 1081 }));
    writeFileSync(join(dir, 'remote.json'), JSON.stringify({ home: '/home/u' }));
    const runs: string[][] = [];
    const a = new BridgeActions({ confDir: dir, run: (cmd, args) => runs.push([cmd, ...args]), clipboard: async () => null,
      exists: (p) => p.includes('Visual Studio Code') || p.includes('Brave Browser') });
    await a.terminal();
    await a.code();
    await a.browser();
    expect(runs[0][0]).toBe('osascript');
    expect(runs[0].join(' ')).toContain('ssh u@h');
    expect(runs[1]).toEqual(['/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code', '--remote', 'ssh-remote+u@h', '/home/u']);
    expect(runs[2]).toEqual(expect.arrayContaining(['open', '-na', 'Brave Browser', '--proxy-server=socks5://127.0.0.1:1081']));
  });
});

import { startServer } from './helpers.js';
import { Features } from '../src/features.js';
import { Profiles } from '../src/profiles.js';

describe('/v1/bridge routes', () => {
  async function ctx() {
    const dir = conf();
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ host: 'u@h', socks_port: 1080 }));
    const features = new Features(new Profiles(':memory:'));
    const runs: string[][] = [];
    const runner = { started: 0, stopped: 0, start() { this.started++; }, async stop() { this.stopped++; } };
    const bridge = {
      confDir: dir, runner,
      actions: new BridgeActions({ confDir: dir, run: (c, a) => runs.push([c, ...a]), clipboard: async () => null, exists: () => true }),
    };
    features.onChange((f) => (f.deskbridge ? runner.start() : void runner.stop()));
    return { ...(await startServer({ features, bridge })), runner, runs, features };
  }

  it('status includes the feature switch; there is no switching back to another Mac app', async () => {
    const { call } = await ctx();
    const st = await (await call('GET', '/v1/bridge')).json();
    expect(st).toMatchObject({ host: 'u@h', enabled: false, socksPort: 1080 });
    expect(st).not.toHaveProperty('legacyRunning');
    for (const a of ['takeover', 'handback']) expect((await call('POST', `/v1/bridge/${a}`, {})).status).toBe(404);
  });

  it('actions run; unknown action 404', async () => {
    const { call, runs } = await ctx();
    expect(await (await call('POST', '/v1/bridge/terminal', {})).json()).toEqual({ ok: true, message: 'Opening a terminal on Linux' });
    expect(runs[0][0]).toBe('osascript');
    expect((await call('POST', '/v1/bridge/teleport', {})).status).toBe(404);
  });

});
