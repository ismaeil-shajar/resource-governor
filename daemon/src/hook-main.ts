import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { compile } from './heavy.js';
import { loadRules } from './heavy-rules.js';
import { decideHook, type HookInput } from './hook.js';

const RULES_PATH = join(homedir(), 'Library', 'Application Support', 'ResourceGovernor', 'heavy-rules.json');

// Claude Code PreToolUse hook entry: never fails the tool call — any error means "no change".
try {
  let raw = '';
  for await (const chunk of process.stdin) raw += chunk;
  const govPath = join(homedir(), '.local', 'bin', 'gov');
  const out = decideHook(JSON.parse(raw) as HookInput, { govPath, govExists: existsSync(govPath), rules: compile(loadRules(RULES_PATH)) });
  if (out) process.stdout.write(JSON.stringify(out));
} catch {
  // fail open
}
process.exit(0);
