import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { isClaudeBinary } from './classify.js';
/** Shared by `gov statusline` and the plugin's claude-event hook: find the Claude pid, post to the daemon. */
const BASE_URL = `http://127.0.0.1:${process.env.GOV_PORT ?? 47800}`;
const TOKEN_FILE = join(process.env.GOV_DATA_DIR ?? join(homedir(), 'Library', 'Application Support', 'ResourceGovernor'), 'token');
export function parsePsTree(raw) {
    const out = new Map();
    for (const line of raw.split('\n')) {
        const m = /^\s*(\d+)\s+(\d+)\s+(.*?)\s*$/.exec(line);
        if (m)
            out.set(parseInt(m[1], 10), { ppid: parseInt(m[2], 10), args: m[3] });
    }
    return out;
}
export function claudeAncestor(start, ps) {
    const seen = new Set();
    for (let p = start; p !== undefined && p > 1 && !seen.has(p); p = ps.get(p)?.ppid) {
        seen.add(p);
        const info = ps.get(p);
        if (info && isClaudeBinary(info.args))
            return p;
    }
    return null;
}
/** The Claude process this reporter runs under, or null. One `ps` call (~20 ms). */
export function findClaudePid(start = process.ppid) {
    return new Promise((resolve) => {
        execFile('/bin/ps', ['-axo', 'pid=,ppid=,args='], { timeout: 1000, maxBuffer: 8 * 1024 * 1024 }, (err, out) => resolve(err ? null : claudeAncestor(start, parsePsTree(out))));
    });
}
/** Fire-and-forget POST; never throws, gives up after `timeoutMs`. */
export async function report(path, body, timeoutMs = 400) {
    try {
        const token = readFileSync(TOKEN_FILE, 'utf8').trim();
        const res = await fetch(`${BASE_URL}${path}`, {
            method: 'POST', headers: { Authorization: `Bearer ${token}`, 'content-type': 'application/json' },
            body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs),
        });
        return res.ok;
    }
    catch {
        return false;
    }
}
export async function readStdin() {
    let raw = '';
    for await (const chunk of process.stdin)
        raw += chunk;
    return raw;
}
