import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { BUILTIN_RULES, compile, validatePattern, type HeavyRule } from './heavy.js';

export class RuleError extends Error {
  constructor(public code: 'invalid' | 'unsafe' | 'too_long' | 'matches_everything' | 'builtin_readonly' | 'duplicate_id', public id: string) {
    super(`${code}: ${id}`);
  }
}

function isRule(v: unknown): v is HeavyRule {
  const r = v as HeavyRule;
  return !!r && typeof r.id === 'string' && typeof r.pattern === 'string' && typeof r.enabled === 'boolean'
    && typeof r.builtin === 'boolean' && typeof r.description === 'string';
}

/** Read the rules file; anything missing, unreadable or malformed → built-ins. Built-ins absent from the file are appended. */
export function loadRules(path: string): HeavyRule[] {
  let parsed: unknown;
  try { parsed = JSON.parse(readFileSync(path, 'utf8')); } catch { return BUILTIN_RULES; }
  if (!Array.isArray(parsed) || !parsed.every(isRule)) return BUILTIN_RULES;
  const out: HeavyRule[] = [];
  for (const b of BUILTIN_RULES) {
    const fromFile = parsed.find((r) => r.id === b.id);
    out.push({ ...b, enabled: fromFile ? fromFile.enabled : b.enabled });
  }
  for (const r of parsed) {
    if (r.builtin || BUILTIN_RULES.some((b) => b.id === r.id)) continue;
    if (validatePattern(r.pattern) !== 'ok') continue;
    out.push(r);
  }
  return out;
}

export function saveRules(path: string, rules: HeavyRule[]): void {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(rules, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, path);
}

export class RulesStore {
  private current: HeavyRule[];
  private compiledCache: RegExp[];

  constructor(private readonly path: string) {
    this.current = loadRules(path);
    this.compiledCache = compile(this.current);
  }

  rules(): HeavyRule[] { return this.current; }
  compiled(): RegExp[] { return this.compiledCache; }

  /** Validate and save. Built-ins may only be toggled; a built-in missing from the input keeps its state. */
  replace(input: HeavyRule[]): HeavyRule[] {
    for (const r of input as unknown[]) {
      if (!isRule(r)) throw new RuleError('invalid', typeof (r as HeavyRule)?.id === 'string' ? (r as HeavyRule).id : '?');
    }
    const seen = new Set<string>();
    for (const r of input) {
      if (seen.has(r.id)) throw new RuleError('duplicate_id', r.id);
      seen.add(r.id);
    }
    const out: HeavyRule[] = [];
    for (const b of BUILTIN_RULES) {
      const given = input.find((r) => r.id === b.id);
      if (given && (given.pattern !== b.pattern || given.description !== b.description)) throw new RuleError('builtin_readonly', b.id);
      const prev = this.current.find((r) => r.id === b.id);
      out.push({ ...b, enabled: given ? given.enabled : prev?.enabled ?? true });
    }
    for (const r of input) {
      if (BUILTIN_RULES.some((b) => b.id === r.id)) continue;
      const v = validatePattern(r.pattern);
      if (v !== 'ok') throw new RuleError(v, r.id);
      out.push({ id: r.id, pattern: r.pattern, enabled: r.enabled, builtin: false, description: r.description });
    }
    saveRules(this.path, out);
    this.current = out;
    this.compiledCache = compile(out);
    return out;
  }
}
