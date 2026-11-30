import { describe, it, expect } from 'vitest';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BUILTIN_RULES, compile, interceptedByHook, isHeavy, matchRule, normalizeCommand, validatePattern, type HeavyRule } from '../src/heavy.js';
import { loadRules, RuleError, RulesStore } from '../src/heavy-rules.js';
import { decideHook } from '../src/hook.js';
import { startServer } from './helpers.js';

const cargo: HeavyRule = { id: 'custom-1', pattern: '\\bcargo\\s+(build|test)\\b', enabled: true, builtin: false, description: 'cargo' };
const dir = () => mkdtemp(join(tmpdir(), 'gov-rules-'));

describe('rules as data', () => {
  it('built-in rules reproduce the phase-2 results', () => {
    const c = compile(BUILTIN_RULES);
    for (const cmd of ['pnpm test', 'pnpm -C daemon test', 'npx jest --config a.json', 'docker compose -f a.yml up -d', 'docker build .'])
      expect(isHeavy(cmd, c)).toBe(true);
    for (const cmd of ['git status', 'pnpm install', 'docker ps']) expect(isHeavy(cmd, c)).toBe(false);
    expect(normalizeCommand('cd x && pnpm -s test', c)).toBe('pnpm test');
    expect(BUILTIN_RULES.map((r) => r.id)).toEqual(['pkg-scripts', 'jest', 'vitest', 'playwright', 'compose-up', 'docker-build', 'kiri-cmd']);
  });

  it('custom rules add, disabled rules remove', () => {
    expect(isHeavy('cargo test', compile([...BUILTIN_RULES, cargo]))).toBe(true);
    const noJest = BUILTIN_RULES.map((r) => (r.id === 'jest' ? { ...r, enabled: false } : r));
    expect(isHeavy('npx jest', compile(noJest))).toBe(false);
    expect(matchRule('docker compose up', BUILTIN_RULES)?.id).toBe('compose-up');
  });

  it('validatePattern', () => {
    expect(validatePattern('(a+)+$')).toBe('unsafe');
    // review: nested / bounded / alternation inside a repeated group
    for (const p of ['((a+))+$', '(a{2,})+$', '(\\w|\\d)+$', '(?:x*y)*z', '(a|ab){3,}c'])
      expect(validatePattern(p), p).toBe('unsafe');
    for (const p of ['\\bcargo\\s+(build|test)\\b', '(ab)+c', 'make (build)?x', '\\bnx\\s+run-many\\b'])
      expect(validatePattern(p), p).toBe('ok');
    expect(validatePattern('(')).toBe('invalid');
    expect(validatePattern('a'.repeat(301))).toBe('too_long');
    expect(validatePattern(cargo.pattern)).toBe('ok');
    // a pattern that matches the empty string matches every command
    for (const p of ['', 'a*', '.*', '(x)?']) expect(validatePattern(p)).toBe('matches_everything');
  });

  it('interceptedByHook looks at each subcommand', () => {
    expect(interceptedByHook('cd x && pnpm test')).toBe(true);
    expect(interceptedByHook('NODE_ENV=t docker compose up')).toBe(true);
    expect(interceptedByHook('make build')).toBe(false);
  });
});

describe('rules file', () => {
  it('falls back to built-ins on missing, corrupt or invalid files', async () => {
    const d = await dir();
    expect(loadRules(join(d, 'missing.json'))).toEqual(BUILTIN_RULES);
    await writeFile(join(d, 'bad.json'), '{not json');
    expect(loadRules(join(d, 'bad.json'))).toEqual(BUILTIN_RULES);
    await writeFile(join(d, 'wrong.json'), '[{"id":1}]');
    expect(loadRules(join(d, 'wrong.json'))).toEqual(BUILTIN_RULES);
  });

  it('appends missing built-ins and keeps a disabled one disabled', async () => {
    const d = await dir();
    const jest = { ...BUILTIN_RULES.find((r) => r.id === 'jest')!, enabled: false };
    await writeFile(join(d, 'r.json'), JSON.stringify([jest]));
    const rules = loadRules(join(d, 'r.json'));
    expect(rules).toHaveLength(BUILTIN_RULES.length);
    expect(rules.find((r) => r.id === 'jest')!.enabled).toBe(false);
  });

  it('RulesStore.replace rejects malformed entries as invalid', async () => {
    const store = new RulesStore(join(await dir(), 'r.json'));
    for (const bad of [null, { ...cargo, pattern: 5 }, { ...cargo, enabled: 'yes' }, { id: 'custom-9', enabled: true }]) {
      try { store.replace([...BUILTIN_RULES, bad as unknown as HeavyRule]); expect.unreachable(); }
      catch (e) { expect((e as RuleError).code).toBe('invalid'); }
    }
  });

  it('RulesStore.replace validates and saves', async () => {
    const d = await dir();
    const store = new RulesStore(join(d, 'r.json'));
    const editedJest = BUILTIN_RULES.map((r) => (r.id === 'jest' ? { ...r, pattern: 'x' } : r));
    expect(() => store.replace(editedJest)).toThrow(RuleError);
    try { store.replace(editedJest); } catch (e) { expect((e as RuleError).code).toBe('builtin_readonly'); expect((e as RuleError).id).toBe('jest'); }
    try { store.replace([...BUILTIN_RULES, cargo, cargo]); } catch (e) { expect((e as RuleError).code).toBe('duplicate_id'); }
    const saved = store.replace([cargo]); // built-ins missing from input stay
    expect(saved.map((r) => r.id)).toEqual([...BUILTIN_RULES.map((r) => r.id), 'custom-1']);
    expect(loadRules(join(d, 'r.json')).some((r) => r.id === 'custom-1')).toBe(true);
  });
});

describe('hook uses rules', () => {
  it('pkg-scripts disabled → pnpm test passes through', () => {
    const rules = compile(BUILTIN_RULES.map((r) => (r.id === 'pkg-scripts' ? { ...r, enabled: false } : r)));
    const out = decideHook({ session_id: 's', cwd: '/', tool_name: 'Bash', tool_input: { command: 'pnpm test' } },
      { govPath: '/g', govExists: true, rules });
    expect(out).toBeNull();
  });
});

describe('rules routes', () => {
  it('GET, PUT unsafe → 400 with id, test endpoint', async () => {
    const d = await dir();
    const { call } = await startServer({ rules: new RulesStore(join(d, 'r.json')) });
    const g = await (await call('GET', '/v1/heavy-rules')).json();
    expect(g.rules).toHaveLength(BUILTIN_RULES.length);
    expect(g.hookPrefixes).toContain('pnpm');
    const empty = await call('PUT', '/v1/heavy-rules', { rules: [...g.rules, { ...cargo, pattern: '' }] });
    expect(await empty.json()).toEqual({ error: 'matches_everything', id: 'custom-1' });
    const bad = await call('PUT', '/v1/heavy-rules', { rules: [...g.rules, { ...cargo, pattern: '(a+)+$' }] });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ error: 'unsafe', id: 'custom-1' });
    const t1 = await (await call('POST', '/v1/heavy-rules/test', { command: 'docker compose up -d' })).json();
    expect(t1).toEqual({ heavy: true, ruleId: 'compose-up', signature: '<repo>::docker compose up', interceptedByHook: true });
    await call('PUT', '/v1/heavy-rules', { rules: [...g.rules, { ...cargo, pattern: '\\bmake\\s+build\\b' }] });
    const t2 = await (await call('POST', '/v1/heavy-rules/test', { command: 'make build' })).json();
    expect(t2).toMatchObject({ heavy: true, ruleId: 'custom-1', interceptedByHook: false });
  });
});
