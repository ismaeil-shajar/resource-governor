import { readFileSync, readlinkSync } from 'node:fs';
import { join } from 'node:path';
import type { FamilyUsage } from './types.js';

export type EngineId = 'docker' | 'kiri' | 'other';

export interface EngineStatus {
  /** Engine the `docker` CLI talks to (current Docker context). */
  cliEngine: EngineId;
  /** Engine Testcontainers uses (~/.testcontainers.properties, else /var/run/docker.sock). */
  testcontainersEngine: EngineId;
  engines: Array<{ id: 'docker' | 'kiri'; name: string; running: boolean; footprintMB: number }>;
  /** Advice when memory is being wasted or tools disagree; null when all is well. */
  warning: string | null;
}

const IDLE_ENGINE_MB = 200;

function engineOfEndpoint(endpoint: string): EngineId {
  if (endpoint.includes('/.kiri/')) return 'kiri';
  if (endpoint.includes('/.docker/') || endpoint.includes('com.docker')) return 'docker';
  return 'other';
}

function cliEngine(home: string): EngineId {
  try {
    const cfg = JSON.parse(readFileSync(join(home, '.docker', 'config.json'), 'utf8')) as { currentContext?: string };
    const ctx = cfg.currentContext ?? 'default';
    if (ctx === 'kiri') return 'kiri';
    if (ctx === 'desktop-linux' || ctx === 'default') return 'docker';
    return 'other';
  } catch {
    return 'docker';
  }
}

function testcontainersEngine(home: string, socketTarget: string | null): EngineId {
  try {
    const props = readFileSync(join(home, '.testcontainers.properties'), 'utf8');
    const host = /^\s*docker\.host\s*=\s*(\S+)/m.exec(props)?.[1];
    if (host) return engineOfEndpoint(host);
  } catch { /* no properties file */ }
  return socketTarget ? engineOfEndpoint(socketTarget) : 'docker';
}

const gb = (mb: number) => `${(mb / 1024).toFixed(1)}G`;

export function engineStatus(home: string, families: FamilyUsage[], opts: { socketTarget?: string | null } = {}): EngineStatus {
  let socketTarget = opts.socketTarget;
  if (socketTarget === undefined) {
    try { socketTarget = readlinkSync('/var/run/docker.sock'); } catch { socketTarget = null; }
  }
  const mb = (id: 'docker' | 'kiri') => families.find((f) => f.family === id)?.footprintMB ?? 0;
  const running = (id: 'docker' | 'kiri') => (families.find((f) => f.family === id)?.processCount ?? 0) > 0;
  const cli = cliEngine(home);
  const tc = testcontainersEngine(home, socketTarget);
  let warning: string | null = null;
  if (cli === 'kiri' && tc !== 'kiri') {
    warning = 'Testcontainers still uses Docker Desktop — e2e containers won\'t run on Kiri';
  } else if (cli === 'kiri' && running('docker') && mb('docker') > IDLE_ENGINE_MB) {
    warning = `Docker Desktop is still using ${gb(mb('docker'))} while Kiri is active — quit it to free memory`;
  } else if (cli === 'docker' && running('kiri') && mb('kiri') > IDLE_ENGINE_MB) {
    warning = `Kiri is using ${gb(mb('kiri'))} but docker points at Docker Desktop — run one engine`;
  }
  return {
    cliEngine: cli,
    testcontainersEngine: tc,
    engines: [
      { id: 'docker', name: 'Docker Desktop', running: running('docker'), footprintMB: mb('docker') },
      { id: 'kiri', name: 'Kiri', running: running('kiri'), footprintMB: mb('kiri') },
    ],
    warning,
  };
}
