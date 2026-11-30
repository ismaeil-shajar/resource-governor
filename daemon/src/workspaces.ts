import { basename } from 'node:path';
import type { ClaudeSessionUsage } from './claude-usage.js';
import type { DiskItem } from './disk.js';
import { isInside } from './disk.js';
import type { GitInfo, ServerEntry } from './servers.js';
import type { Session } from './sessions.js';
import type { TestRun } from './tests.js';

/**
 * One row per repo worktree (or plain folder): every Claude session, server, container and test running there,
 * with memory, disk (dependency/build folders) and Claude spend — and one "stop everything here".
 */

export interface WorkspaceSession {
  pid: number; host: string | null; tty: string | null; memoryMB: number; idleSec: number | null;
  contextPct: number | null; agents: number; costUsd: number | null; model: string | null;
}
export interface WorkspaceServer { id: string; name: string; ports: number[]; pid: number | null; containerId: string | null; memoryMB: number; orphan: string | null }
export interface WorkspaceTest { pid: number; command: string; memoryMB: number }

export interface Workspace {
  /** Worktree root (or the folder itself outside git). */
  root: string;
  repo: string | null;
  branch: string | null;
  /** Worktree folder name when it differs from the repo name (Orca worktrees). */
  worktree: string | null;
  sessions: WorkspaceSession[];
  servers: WorkspaceServer[];
  containers: WorkspaceServer[];
  tests: WorkspaceTest[];
  memoryMB: number;
  diskMB: number;
  costUsd: number;
  /** Highest context % among its Claude sessions. */
  maxContextPct: number | null;
}

export interface WorkspaceInput {
  sessions: Array<Session & { tty?: string | null; host?: string | null }>;
  usage: ClaudeSessionUsage[];
  servers: ServerEntry[];
  tests: TestRun[];
  git: Map<string, GitInfo>;
  disk: DiskItem[];
}

const SKIP_GROUPS = new Set(['apps', 'system', 'claude']);

export function buildWorkspaces(input: WorkspaceInput): Workspace[] {
  const ws = new Map<string, Workspace>();
  const at = (dir: string): Workspace => {
    const g = input.git.get(dir);
    const root = g?.root ?? dir;
    let w = ws.get(root);
    if (!w) {
      const repo = g?.repo ?? null;
      const folder = basename(root);
      w = { root, repo, branch: g?.branch ?? null, worktree: repo && folder !== repo ? folder : null,
        sessions: [], servers: [], containers: [], tests: [], memoryMB: 0, diskMB: 0, costUsd: 0, maxContextPct: null };
      ws.set(root, w);
    }
    return w;
  };
  const usageByPid = new Map(input.usage.filter((u) => u.pid !== null).map((u) => [u.pid!, u]));

  for (const s of input.sessions) {
    if (!s.cwd) continue;
    const w = at(s.cwd);
    const u = usageByPid.get(s.pid);
    w.sessions.push({ pid: s.pid, host: s.host ?? null, tty: s.tty ?? null, memoryMB: s.totalMB, idleSec: s.idleSec,
      contextPct: u?.contextPct ?? null, agents: u?.agents.length ?? 0, costUsd: u?.costUsd ?? null, model: u?.model ?? null });
    w.memoryMB += s.totalMB;
    w.costUsd += u?.costUsd ?? 0;
    if (u?.contextPct != null) w.maxContextPct = Math.max(w.maxContextPct ?? 0, u.contextPct);
  }
  // A session's memory already includes servers / tests it started; only count the rest again.
  const underSession = (pid: number | null) => pid !== null && input.servers.some((x) => x.pid === pid && x.claudePid !== null);
  for (const s of input.servers) {
    if (!s.cwd || SKIP_GROUPS.has(s.group)) continue;
    const w = at(s.cwd);
    const row = { id: s.id, name: s.name, ports: s.ports, pid: s.pid, containerId: s.containerId, memoryMB: s.memoryMB, orphan: s.orphan };
    (s.kind === 'container' ? w.containers : w.servers).push(row);
    if (!underSession(s.pid)) w.memoryMB += s.memoryMB;
  }
  for (const t of input.tests) {
    if (!t.cwd) continue;
    const w = at(t.cwd);
    w.tests.push({ pid: t.pid, command: t.command, memoryMB: t.memoryMB });
    if (t.claudePid === null) w.memoryMB += t.memoryMB;
  }
  for (const w of ws.values()) {
    w.diskMB = input.disk.filter((d) => d.kind === 'artifact' && isInside(d.path, w.root)).reduce((s, d) => s + d.sizeMB, 0);
  }
  return [...ws.values()].sort((a, b) => b.memoryMB - a.memoryMB);
}
