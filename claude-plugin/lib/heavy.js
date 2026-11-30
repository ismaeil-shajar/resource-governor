const builtin = (id, pattern, description) => ({ id, pattern, enabled: true, builtin: true, description });
export const BUILTIN_RULES = [
    builtin('pkg-scripts', '\\b(pnpm|npm|yarn|bun)\\s+(run\\s+)?(-\\S+\\s+(\\S+\\s+)?)*(test|build|e2e)[\\w:.-]*', 'package-manager test / build / e2e scripts'),
    builtin('jest', '\\bjest\\b', 'Jest test runner'),
    builtin('vitest', '\\bvitest\\b', 'Vitest test runner'),
    builtin('playwright', 'playwright\\s+test', 'Playwright tests'),
    builtin('compose-up', 'docker(-compose|\\s+compose)\\s+(\\S+\\s+)*up\\b', 'docker compose up'),
    builtin('docker-build', 'docker\\s+(buildx\\s+)?build\\b', 'docker build'),
    builtin('kiri-cmd', '\\bkiri\\s+(compose\\s+(\\S+\\s+)*up\\b|build\\b|run\\b)', 'Kiri compose up / build / run'),
];
/** First words the Claude plugin's `if` filters route to the hook. */
export const HOOK_PREFIXES = ['pnpm', 'npm', 'npx', 'yarn', 'bun', 'jest', 'vitest', 'docker', 'kiri'];
export function compile(rules) {
    return rules.filter((r) => r.enabled).map((r) => new RegExp(r.pattern));
}
const DEFAULT_COMPILED = compile(BUILTIN_RULES);
export function isHeavy(command, compiled = DEFAULT_COMPILED) {
    return compiled.some((re) => re.test(command));
}
export function matchRule(command, rules) {
    return rules.find((r) => r.enabled && new RegExp(r.pattern).test(command)) ?? null;
}
/**
 * True when a repeated group (`(...)*`, `+`, `{n,}`) contains a quantifier or an alternation at any depth —
 * the shapes that make a backtracking engine take exponential time (e.g. `(a+)+$`, `(\\w|\\d)+$`).
 */
function hasCatastrophicGroup(p) {
    const stack = [];
    for (let i = 0; i < p.length; i++) {
        const c = p[i];
        if (c === '\\') {
            i++;
            continue;
        }
        if (c === '[') { // skip a character class
            for (i++; i < p.length && p[i] !== ']'; i++)
                if (p[i] === '\\')
                    i++;
            continue;
        }
        if (c === '(') {
            stack.push({ quant: false, alt: false });
            continue;
        }
        if (c === '|') {
            if (stack.length)
                stack[stack.length - 1].alt = true;
            continue;
        }
        if (c === '*' || c === '+' || c === '?' || c === '{') {
            if (stack.length)
                stack[stack.length - 1].quant = true;
            continue;
        }
        if (c === ')') {
            const g = stack.pop();
            if (!g)
                continue;
            const next = p[i + 1];
            const repeated = next === '*' || next === '+' || next === '{';
            if (repeated && (g.quant || g.alt))
                return true;
            const parent = stack[stack.length - 1];
            if (parent) {
                parent.quant ||= g.quant || repeated || next === '?';
                parent.alt ||= g.alt;
            }
        }
    }
    return false;
}
export function validatePattern(p) {
    if (p.length > 300)
        return 'too_long';
    let re;
    try {
        re = new RegExp(p);
    }
    catch {
        return 'invalid';
    }
    // Matching "" means matching every command — that would queue git status.
    if (re.test(''))
        return 'matches_everything';
    return hasCatastrophicGroup(p) ? 'unsafe' : 'ok';
}
const SEGMENTS = /&&|\|\||;|\|/;
/** Would the Claude plugin's `if` filters route this command to the hook at all? */
export function interceptedByHook(command) {
    return command.split(SEGMENTS).some((seg) => {
        const first = seg.trim().split(/\s+/).find((t) => !/^\w+=/.test(t));
        return first !== undefined && HOOK_PREFIXES.includes(first);
    });
}
/** Flags whose next token is a value, not part of the command's identity. */
const VALUE_FLAGS = new Set(['-C', '-f', '-p', '--filter', '--config', '--dir', '--file', '--project']);
/** Commands that run another command: `timeout 590 pnpm test` is `pnpm test`. */
const WRAPPERS = new Set(['timeout', 'gtimeout', 'nice', 'env', 'time', 'nohup', 'caffeinate', 'command', 'exec']);
/** Shell syntax before a command in loops and conditionals (`do pnpm test`), and `gov run` itself. */
const LEADING_WORDS = new Set(['do', 'then', 'else', '{', '(', 'gov']);
/** Wrapper flags whose next token is a value (timeout -s KILL, nice -n 10, timeout -k 5). */
const WRAPPER_VALUE_FLAGS = new Set(['-s', '-n', '-k', '--signal', '--kill-after', '--adjustment']);
/** Heredoc bodies (`<<'EOF' … EOF`) are data, not commands; keep only the line that opens them. */
const HEREDOC = /<<-?[ \t]*(['"]?)(\w+)\1[^\n]*\n[\s\S]*?\n[ \t]*\2[ \t]*(?=\n|$)/g;
const LINES_AND_SEGMENTS = /\n|&&|\|\||;|\|/;
export function normalizeCommand(command, compiled = DEFAULT_COMPILED) {
    const code = command.replace(HEREDOC, (m) => m.slice(0, m.indexOf('\n')));
    const segment = code.split(LINES_AND_SEGMENTS).map((s) => s.trim()).find((s) => isHeavy(s, compiled)) ?? code.trim().split('\n')[0];
    // Quoted strings, $vars and redirections are arguments: `pnpm test:e2e "$f"` is `pnpm test:e2e`.
    const tokens = segment.replace(/"[^"]*"?|'[^']*'?/g, ' ').split(/\s+/).filter((t) => t && !/^(\$|<<)/.test(t));
    const kept = [];
    let wrapped = false;
    for (let i = 0; i < tokens.length && kept.length < 3; i++) {
        const t = tokens[i];
        if (kept.length === 0) {
            if (LEADING_WORDS.has(t)) {
                if (t === 'gov' && tokens[i + 1] === 'run')
                    i++;
                continue;
            }
            if (WRAPPERS.has(t)) {
                wrapped = true;
                continue;
            }
            if (wrapped && WRAPPER_VALUE_FLAGS.has(t)) {
                i++;
                continue;
            }
            if (wrapped && /^\d+(\.\d+)?[smhd]?$/.test(t))
                continue;
        }
        if (VALUE_FLAGS.has(t)) {
            i++;
            continue;
        }
        if (t.startsWith('-') || /^\w+=/.test(t) || /[/>]/.test(t) || /\.(ts|js|json|ya?ml)$/.test(t))
            continue;
        kept.push(t);
    }
    return kept.join(' ');
}
export function signature(command, repo, compiled = DEFAULT_COMPILED) {
    return `${repo}::${normalizeCommand(command, compiled)}`;
}
