import { describe, it, expect, vi } from 'vitest';
import { accountSuggestions, ClaudeUsage, sessionSuggestion, statusLineText, type Limits } from '../src/claude-usage.js';
import { claudeAncestor, parsePsTree } from '../src/claude-report.js';
import { formatUsage, withGovStatusLine } from '../src/cli.js';
import { startServer } from './helpers.js';

const NOW = 1_800_000_000_000;
const status = (over: Record<string, unknown> = {}) => ({
  session_id: 's1', cwd: '/w/svc', workspace: { current_dir: '/w/svc' }, model: { id: 'claude-opus-5-5', display_name: 'Opus 5.5' },
  context_window: { used_percentage: 42, context_window_size: 200000 },
  cost: { total_cost_usd: 1.25, total_lines_added: 10, total_lines_removed: 2 },
  rate_limits: { five_hour: { used_percentage: 31, resets_at: NOW / 1000 + 3600 }, seven_day: { used_percentage: 12, resets_at: NOW / 1000 + 86400 } },
  ...over,
});

describe('ClaudeUsage', () => {
  it('status line fills the session and the account limits; limits are saved only when they change', () => {
    const save = vi.fn();
    const u = new ClaudeUsage({ now: () => NOW, save });
    expect(u.status(status(), 4242)).toBe(true);
    u.status(status(), 4242);
    expect(save).toHaveBeenCalledTimes(1);
    const v = u.view();
    expect(v.limits.fiveHour).toEqual({ usedPct: 31, resetsAt: NOW + 3_600_000 });
    expect(v.sessions[0]).toMatchObject({ sessionId: 's1', pid: 4242, cwd: '/w/svc', model: 'Opus 5.5', contextPct: 42, costUsd: 1.25, agents: [], suggestion: null });
    expect(u.status({ cwd: '/x' }, null)).toBe(false);
  });

  it('a later report without rate_limits keeps the known limits', () => {
    const u = new ClaudeUsage({ now: () => NOW });
    u.status(status(), 1);
    u.status(status({ session_id: 's2', rate_limits: undefined }), 2);
    expect(u.view().limits.sevenDay?.usedPct).toBe(12);
  });

  it('hooks count subagents, compactions, and drop ended sessions', () => {
    let t = NOW;
    const u = new ClaudeUsage({ now: () => t });
    u.status(status({ context_window: { used_percentage: 88 } }), 7);
    for (const id of ['a', 'b', 'a']) u.event({ hook_event_name: 'SubagentStart', session_id: 's1', agent_id: id, agent_type: 'Explore' }, 7);
    expect(u.view().sessions[0].agents.map((a) => a.id)).toEqual(['a', 'b']);
    u.event({ hook_event_name: 'SubagentStop', session_id: 's1', agent_id: 'a' }, 7);
    expect(u.view().sessions[0].agents).toHaveLength(1);
    expect(u.view().sessions[0].suggestion?.level).toBe('urgent');
    t += 10_000;
    u.event({ hook_event_name: 'PostCompact', session_id: 's1', trigger: 'manual' }, 7);
    u.event({ hook_event_name: 'SessionStart', session_id: 's1', source: 'compact' }, 7);
    const s = u.view().sessions[0];
    expect(s).toMatchObject({ compactions: 1, contextPct: null, suggestion: null, lastCompactAt: t });
    u.event({ hook_event_name: 'SessionEnd', session_id: 's1', reason: 'other' }, 7);
    expect(u.view().sessions).toEqual([]);
  });

  it('stale agents expire after an hour; dead pids drop the session', () => {
    let t = NOW;
    const u = new ClaudeUsage({ now: () => t });
    u.event({ hook_event_name: 'SubagentStart', session_id: 's1', agent_id: 'a' }, 7);
    t += 61 * 60_000;
    expect(u.view().sessions[0].agents).toEqual([]);
    expect(u.view((pid) => pid !== 7).sessions).toEqual([]);
  });
});

describe('suggestions', () => {
  const limits = (five: number, seven = 0): Limits => ({
    fiveHour: { usedPct: five, resetsAt: NOW + 40 * 60_000 }, sevenDay: { usedPct: seven, resetsAt: NOW + 3 * 3600_000 }, updatedAt: NOW,
  });
  it('context thresholds, then many agents near the 5-hour limit', () => {
    expect(sessionSuggestion({ contextPct: 72, agents: [] }, limits(0))?.level).toBe('warn');
    expect(sessionSuggestion({ contextPct: 60, agents: [] }, limits(0))).toBeNull();
    const agents = [1, 2, 3].map((i) => ({ id: `${i}`, type: 'x', startedAt: 0 }));
    expect(sessionSuggestion({ contextPct: 10, agents }, limits(85))?.text).toContain('3 agents');
  });
  it('account limits; expired windows ignored', () => {
    const s = accountSuggestions(limits(96, 81), NOW);
    expect(s.map((x) => x.level)).toEqual(['urgent', 'warn']);
    expect(s[0].text).toContain('resets in 40 min');
    expect(s[1].text).toContain('resets in 3 h');
    expect(accountSuggestions(limits(99), NOW + 3600_000)).toHaveLength(0);
  });
});

describe('reporter + CLI helpers', () => {
  it('finds the Claude ancestor through the shell', () => {
    const ps = parsePsTree(' 10 1 /Users/u/.local/bin/claude --resume\n 20 10 /bin/sh -c gov statusline\n 30 20 node /x/gov statusline\n');
    expect(claudeAncestor(30, ps)).toBe(10);
    expect(claudeAncestor(10, ps)).toBe(10);
    expect(claudeAncestor(99, ps)).toBeNull();
  });
  it('status line text', () => {
    expect(statusLineText(status())).toBe('Opus 5.5 · ctx 42% · 5h 31% · 7d 12%');
    expect(statusLineText(status({ context_window: { used_percentage: 90 } }))).toContain('ctx 90% — /compact');
    expect(statusLineText({})).toBe('Claude');
  });
  it('claude-setup wraps an existing status line, is idempotent', () => {
    const gov = '/h/.local/bin/gov';
    expect(withGovStatusLine({ model: 'x' }, gov)).toEqual({ model: 'x', statusLine: { type: 'command', command: `${gov} statusline` } });
    const wrapped = withGovStatusLine({ statusLine: { type: 'command', command: 'bash ~/sl.sh', padding: 0 } }, gov)!;
    expect(wrapped.statusLine).toEqual({ type: 'command', command: `${gov} statusline -- bash ~/sl.sh`, padding: 0 });
    expect(withGovStatusLine(wrapped, gov)).toBeNull();
  });
  it('gov usage text', () => {
    const u = new ClaudeUsage({ now: () => NOW });
    u.status(status({ context_window: { used_percentage: 75 } }), 4242);
    const t = formatUsage(u.view(), NOW);
    expect(t).toContain('5-hour limit: 31%, resets in 60 min');
    expect(t).toMatch(/4242\s+ctx\s+75%\s+agents 0\s+\$1\.25\s+Opus 5\.5\s+svc/);
    expect(t).toContain('→ Context 75%');
  });
});

describe('routes', () => {
  it('status + event in, view out', async () => {
    const claude = new ClaudeUsage();
    const { call } = await startServer({ claude });
    expect((await call('POST', '/v1/claude/status', { payload: status(), pid: 4242 })).status).toBe(200);
    expect((await call('POST', '/v1/claude/event', { payload: { hook_event_name: 'SubagentStart', session_id: 's1', agent_id: 'a' }, pid: 4242 })).status).toBe(200);
    expect((await call('POST', '/v1/claude/status', { payload: {} })).status).toBe(400);
    expect((await call('POST', '/v1/claude/status', { pid: 1 })).status).toBe(400);
    const v = await (await call('GET', '/v1/claude')).json();
    expect(v.sessions[0]).toMatchObject({ pid: 4242, contextPct: 42 });
    expect(v.sessions[0].agents).toHaveLength(1);
  });
});

describe('ClaudeUsage persistence', () => {
  it('sessions survive a restart; saves are throttled except for agent/end events', () => {
    let t = NOW;
    let saved: unknown[] = [];
    const saveSessions = vi.fn((s: unknown[]) => { saved = s; });
    const u = new ClaudeUsage({ now: () => t, saveSessions });
    u.status(status(), 7);
    u.status(status(), 7);
    expect(saveSessions).toHaveBeenCalledTimes(1);
    u.event({ hook_event_name: 'SubagentStart', session_id: 's1', agent_id: 'a' }, 7);
    expect(saveSessions).toHaveBeenCalledTimes(2);
    const again = new ClaudeUsage({ now: () => t, loadSessions: () => saved as never });
    expect(again.view().sessions[0]).toMatchObject({ pid: 7, contextPct: 42, agents: [{ id: 'a' }] });
  });
});
