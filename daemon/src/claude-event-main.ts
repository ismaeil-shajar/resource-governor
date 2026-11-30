import { findClaudePid, readStdin, report } from './claude-report.js';

// Claude Code hook entry (SessionStart/End, SubagentStart/Stop, Pre/PostCompact): report to Governor.
// Never blocks or fails Claude: no stdout, always exit 0.
try {
  const payload = JSON.parse(await readStdin()) as Record<string, unknown>;
  await report('/v1/claude/event', { payload, pid: await findClaudePid() });
} catch {
  // fail open
}
process.exit(0);
