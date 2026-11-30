import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { decideHook, shellQuote, type HookInput } from '../src/hook.js';

const GOV = '/Users/u/.local/bin/gov';
const input = (command: string, extra: Partial<HookInput['tool_input']> = {}, tool = 'Bash'): HookInput => ({
  session_id: 'sess-1', cwd: '/w', tool_name: tool, tool_input: { command, description: 'd', ...extra },
});
const opts = { govPath: GOV, govExists: true };

describe('decideHook', () => {
  it('wraps a heavy command, keeps other fields, raises timeout to 600000', () => {
    const out = decideHook(input('cd x && pnpm test'), opts) as any;
    expect(out.hookSpecificOutput.hookEventName).toBe('PreToolUse');
    expect(out.hookSpecificOutput.permissionDecision).toBeUndefined();
    expect(out.hookSpecificOutput.updatedInput).toEqual({
      command: `${GOV} run --session sess-1 -- 'cd x && pnpm test'`, description: 'd', timeout: 600000,
    });
  });

  it('keeps an agent-chosen short timeout and caps the queue wait inside it', () => {
    const out = decideHook(input('pnpm test', { timeout: 120000 }), opts) as any;
    expect(out.hookSpecificOutput.updatedInput.timeout).toBe(120000);
    expect(out.hookSpecificOutput.updatedInput.command).toBe(`${GOV} run --session sess-1 --max-wait 90 -- 'pnpm test'`);
  });

  it('keeps a larger timeout', () => {
    const out = decideHook(input('pnpm test', { timeout: 900000 }), opts) as any;
    expect(out.hookSpecificOutput.updatedInput.timeout).toBe(900000);
  });

  it.each([
    ['non-heavy command', input('git status'), opts],
    ['non-Bash tool', input('pnpm test', {}, 'Write'), opts],
    ['gov missing', input('pnpm test'), { govPath: GOV, govExists: false }],
    ['already wrapped', input(`${GOV} run -- 'pnpm test'`), opts],
  ])('returns null for %s', (_name, inp, o) => {
    expect(decideHook(inp, o)).toBeNull();
  });
});

describe('shellQuote', () => {
  it('escapes single quotes', () => {
    expect(shellQuote("it's")).toBe(`'it'\\''s'`);
  });

  it('round-trips through zsh', () => {
    const cmd = `echo "$HOME" 'a'"'"'b' | tr a-z A-Z`;
    const viaQuote = execFileSync('/bin/zsh', ['-c', `printf %s ${shellQuote(cmd)}`], { encoding: 'utf8' });
    expect(viaQuote).toBe(cmd);
  });
});
