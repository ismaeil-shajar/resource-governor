import { isHeavy } from './heavy.js';

export interface HookInput {
  session_id: string;
  cwd: string;
  tool_name: string;
  tool_input: { command?: string; timeout?: number; [k: string]: unknown };
}

/** Bash tool max timeout; used when the agent didn't choose one, so a queued wait (≤ 540 s) fits. */
const QUEUE_TIMEOUT_MS = 600_000;
/** With an agent-chosen timeout, stop waiting this long before it so gov can report back. */
const WAIT_MARGIN_SEC = 30;

export function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/** PreToolUse output that routes a heavy Bash command through `gov run`, or null to leave it alone. */
export function decideHook(input: HookInput, opts: { govPath: string; govExists: boolean; rules?: RegExp[] }): object | null {
  const command = input.tool_input.command;
  if (input.tool_name !== 'Bash' || typeof command !== 'string') return null;
  if (!opts.govExists || command.trimStart().startsWith(opts.govPath) || !isHeavy(command, opts.rules)) return null;
  const chosen = input.tool_input.timeout;
  // Respect an agent-chosen timeout: keep it and cap the queue wait inside it instead.
  const keep = typeof chosen === 'number' && chosen < QUEUE_TIMEOUT_MS;
  const maxWait = keep ? ` --max-wait ${Math.max(0, Math.floor(chosen / 1000) - WAIT_MARGIN_SEC)}` : '';
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      updatedInput: {
        ...input.tool_input,
        command: `${opts.govPath} run --session ${input.session_id}${maxWait} -- ${shellQuote(command)}`,
        timeout: keep ? chosen : Math.max(chosen ?? 0, QUEUE_TIMEOUT_MS),
      },
    },
  };
}
