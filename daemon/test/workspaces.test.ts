import { describe, it, expect } from 'vitest';
import { buildWorkspaces } from '../src/workspaces.js';

const session = (pid: number, cwd: string, mb: number) => ({ pid, source: 'orca' as const, cwd, repo: null, worktree: null,
  selfMB: mb, mcpMB: 0, jobsMB: 0, otherMB: 0, totalMB: mb, idleSec: 5, tty: 'ttys001', host: 'Orca' });
const server = (pid: number, cwd: string, over: Record<string, unknown> = {}) => ({
  id: `p:${pid}`, kind: 'process', group: 'dev', name: 'node vite', detail: '', ports: [5173], localOnly: true, pid, containerId: null,
  cwd, repo: null, branch: null, worktree: null, host: null, tty: null, background: true, claudePid: null, memoryMB: 200, cpu: 0,
  uptimeSec: 1, project: null, suspended: false, orphan: null, protected: false, ...over,
}) as never;

describe('buildWorkspaces', () => {
  it('groups sessions, servers, containers and tests by worktree root, with memory, disk and spend', () => {
    const ws = buildWorkspaces({
      sessions: [session(1, '/o/svc/feat-x/src', 400), session(2, '/p/web', 300)],
      usage: [{ sessionId: 's1', pid: 1, cwd: null, model: 'Opus', contextPct: 72, contextSize: null, costUsd: 3.5, linesAdded: 0, linesRemoved: 0,
        agents: [{ id: 'a', type: 'x', startedAt: 0 }], compactions: 0, lastCompactAt: null, updatedAt: 0, suggestion: null }],
      servers: [
        server(10, '/o/svc/feat-x'),
        server(11, '/o/svc/feat-x', { claudePid: 1 }),                    // started by the session: memory not counted twice
        server(12, '/o/svc/feat-x', { kind: 'container', pid: null, containerId: 'abc', name: 'redis', memoryMB: 0 }),
        server(13, '/Applications', { group: 'apps' }),                   // apps are not workspaces
      ],
      tests: [{ pid: 20, command: 'pnpm test', source: 'orca', worktree: null, claudePid: null, cwd: '/o/svc/feat-x', repo: null, memoryMB: 900, processCount: 3 }],
      git: new Map([
        ['/o/svc/feat-x/src', { repo: 'svc', branch: 'feat/x', root: '/o/svc/feat-x' }],
        ['/o/svc/feat-x', { repo: 'svc', branch: 'feat/x', root: '/o/svc/feat-x' }],
        ['/p/web', { repo: 'web', branch: 'main', root: '/p/web' }],
      ]),
      disk: [{ id: 'a', kind: 'artifact', label: 'node_modules', path: '/o/svc/feat-x/node_modules', owner: '', sizeMB: 800, lastUsedAt: null,
        inUse: true, stale: false, action: null, note: null }],
    });
    expect(ws.map((w) => w.root)).toEqual(['/o/svc/feat-x', '/p/web']);
    expect(ws[0]).toMatchObject({ repo: 'svc', branch: 'feat/x', worktree: 'feat-x', memoryMB: 400 + 200 + 900, diskMB: 800, costUsd: 3.5, maxContextPct: 72 });
    expect(ws[0].sessions[0]).toMatchObject({ pid: 1, agents: 1, contextPct: 72, host: 'Orca' });
    expect(ws[0].servers.map((s) => s.pid)).toEqual([10, 11]);
    expect(ws[0].containers.map((s) => s.name)).toEqual(['redis']);
    expect(ws[0].tests[0].pid).toBe(20);
    expect(ws[1]).toMatchObject({ repo: 'web', worktree: null, memoryMB: 300 });
  });
});
