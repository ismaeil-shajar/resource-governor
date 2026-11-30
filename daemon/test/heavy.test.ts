import { describe, it, expect } from 'vitest';
import { isHeavy, normalizeCommand, signature } from '../src/heavy.js';

describe('isHeavy', () => {
  it.each([
    'pnpm test', 'pnpm -s test', 'pnpm -C daemon test', 'npm run test:e2e', 'yarn build',
    'cd x && pnpm test:e2e test/a.e2e-spec.ts 2>&1 | tail -50', 'npx jest --config a.json',
    'docker compose -f a.yml up -d', 'docker build .',
  ])('heavy: %s', (cmd) => expect(isHeavy(cmd)).toBe(true));

  it.each(['git status', 'pnpm install', 'ls test', 'cat build.log', 'echo pnpm', 'docker ps'])(
    'not heavy: %s', (cmd) => expect(isHeavy(cmd)).toBe(false));
});

describe('normalizeCommand', () => {
  it.each([
    ['cd x && pnpm -s test', 'pnpm test'],
    ['pnpm test:e2e test/subscriptions/upgrade.e2e-spec.ts', 'pnpm test:e2e'],
    ['NODE_ENV=test npx jest --config ./test/jest.json', 'npx jest'],
    ['docker compose -f a.yml up -d', 'docker compose up'],
    ['pnpm -C daemon test', 'pnpm test'],
    ['timeout 590 pnpm test:e2e x.e2e-spec.ts', 'pnpm test:e2e'],
    ['timeout -s KILL 500 pnpm test', 'pnpm test'],
    ['nice -n 10 env CI=1 npx jest', 'npx jest'],
    ["python3 - <<'EOF'\nconst log = run('jest')\nEOF\npnpm test", 'pnpm test'],
    ['cat > /tmp/x.js <<EOF\nconst a = 1; vitest()\nEOF\nnpx vitest run', 'npx vitest run'],
    ['echo hi\npnpm test:e2e', 'pnpm test:e2e'],
    ['pnpm test:e2e "$f"', 'pnpm test:e2e'],
    ['pnpm test:e2e $L', 'pnpm test:e2e'],
    ['pnpm test:e2e -t "reconciling works"', 'pnpm test:e2e'],
    ["pnpm test:e2e 'sold-out'", 'pnpm test:e2e'],
    ['for f in a b; do pnpm test:e2e $f; done', 'pnpm test:e2e'],
    ['gov run pnpm test', 'pnpm test'],
  ])('%s → %s', (cmd, want) => expect(normalizeCommand(cmd)).toBe(want));
});

describe('signature', () => {
  it('prefixes repo', () => {
    expect(signature('pnpm -s test', 'billing-service')).toBe('billing-service::pnpm test');
  });
});
