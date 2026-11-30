import { describe, it, expect } from 'vitest';
import { hostInfo, isInstalled, HOSTS } from '../src/hosts.js';
import type { FamilyId, ProcessUsage } from '../src/types.js';
import { startServer } from './helpers.js';

const p = (pid: number, ppid: number, args: string, family: FamilyId = 'other'): ProcessUsage =>
  ({ pid, ppid, args, footprintMB: 10, compressedMB: 0, family });

const procs = [
  p(1, 0, '/sbin/launchd'),
  // Ghostty → zsh → nvim → claude (nvim terminal)
  p(10, 1, '/Applications/Ghostty.app/Contents/MacOS/ghostty'), p(11, 10, '-zsh'), p(12, 11, 'nvim .'), p(13, 12, 'claude', 'claude-cli'),
  // tmux server (parent launchd) → zsh → claude; a tmux client runs in Warp
  p(20, 1, 'tmux new -s work'), p(21, 20, '-zsh'), p(22, 21, '/Users/u/.local/bin/claude', 'claude-cli'),
  p(30, 1, '/Applications/Warp.app/Contents/MacOS/stable'), p(31, 30, '-zsh'), p(32, 31, 'tmux attach -t work'),
  // Claude desktop's embedded Claude Code
  p(40, 1, '/Applications/Claude.app/Contents/MacOS/Claude'),
  p(41, 40, '/Applications/Claude.app/Contents/Helpers/disclaimer --pgroup -- /Users/u/Library/Application Support/Claude/claude-code/2.1/x/claude.app/Contents/MacOS/claude'),
  p(42, 41, '/Users/u/Library/Application Support/Claude/claude-code/2.1/x/claude.app/Contents/MacOS/claude --output-format stream-json', 'claude-cli'),
  // Cursor's extension
  p(50, 1, '/Applications/Cursor.app/Contents/Frameworks/Cursor Helper (Plugin).app/Contents/MacOS/Cursor Helper (Plugin)'),
  p(51, 50, '/Users/u/.cursor/extensions/anthropic.claude-code-2/resources/native-binary/claude', 'claude-cli'),
  // launched by launchd / ssh: no app
  p(60, 1, 'sshd: u@ttys009'), p(61, 60, 'claude', 'claude-cli'),
];
const by = new Map(procs.map((x) => [x.pid, x]));

describe('hostInfo', () => {
  it('finds the app, and what runs in between', () => {
    expect(hostInfo(13, by)).toEqual({ id: 'ghostty', name: 'Ghostty', kind: 'terminal', via: ['Neovim'] });
    expect(hostInfo(22, by)).toEqual({ id: 'warp', name: 'Warp', kind: 'terminal', via: ['tmux'] });
    expect(hostInfo(42, by)).toMatchObject({ id: 'claude-desktop', kind: 'agent' });
    expect(hostInfo(51, by)).toMatchObject({ id: 'cursor', kind: 'editor', via: [] });
    expect(hostInfo(61, by)).toEqual({ id: null, name: null, kind: null, via: [] });
  });
  it('every host has an id, a bundle and a matcher; ids are unique', () => {
    expect(new Set(HOSTS.map((h) => h.id)).size).toBe(HOSTS.length);
    for (const h of HOSTS) expect(h.apps.length && h.bundleId && h.re).toBeTruthy();
    expect(isInstalled(HOSTS.find((h) => h.id === 'zed')!, (path) => path === '/Applications/Zed.app')).toBe(true);
    expect(isInstalled(HOSTS.find((h) => h.id === 'zed')!, () => false)).toBe(false);
  });
});

describe('/v1/hosts', () => {
  it('lists hosts with session counts; saves the selection; rejects unknown ids', async () => {
    const sampler = { latest: () => null, history: () => [], on: () => {}, latestProcesses: () => procs } as any;
    const { call } = await startServer({ sampler });
    const v = await (await call('GET', '/v1/hosts')).json();
    expect(v.selected).toBeNull();
    const count = (id: string) => v.hosts.find((h: { id: string }) => h.id === id).sessions;
    expect([count('ghostty'), count('warp'), count('claude-desktop'), count('cursor')]).toEqual([1, 1, 1, 1]);
    expect(v.otherSessions).toBe(1);
    expect((await (await call('PATCH', '/v1/hosts', { selected: ['ghostty', 'zed'] })).json()).selected).toEqual(['ghostty', 'zed']);
    expect((await call('PATCH', '/v1/hosts', { selected: ['netscape'] })).status).toBe(400);
  });
});
