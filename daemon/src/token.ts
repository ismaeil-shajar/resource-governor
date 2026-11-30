import { randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/** Read the API token from `<dir>/token`, creating it (mode 0600) if missing. */
export async function ensureToken(dir: string, name = 'token'): Promise<string> {
  const file = join(dir, name);
  try {
    const existing = (await readFile(file, 'utf8')).trim();
    if (/^[0-9a-f]{64}$/.test(existing)) return existing;
  } catch {
    // missing — create below
  }
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const token = randomBytes(32).toString('hex');
  await writeFile(file, token, { mode: 0o600 });
  await chmod(file, 0o600);
  return token;
}
