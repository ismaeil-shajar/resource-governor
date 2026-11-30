export type Pressure = 'normal' | 'warn' | 'critical';

export type FamilyId =
  | 'tests' | 'mcp' | 'claude-cli' | 'claude-vscode' | 'vscode'
  | 'orca' | 'docker' | 'kiri' | 'browsers' | 'security' | 'macos' | 'other';

export const FAMILY_IDS: FamilyId[] = [
  'tests', 'mcp', 'claude-cli', 'claude-vscode', 'vscode', 'orca', 'docker', 'kiri', 'browsers', 'security', 'macos', 'other',
];

export interface ProcessUsage {
  pid: number;
  ppid: number;
  footprintMB: number;
  compressedMB: number;
  args: string;
  family: FamilyId;
}

export interface FamilyUsage {
  family: FamilyId;
  processCount: number;
  footprintMB: number;
}

export interface Snapshot {
  ts: number;
  totalRamMB: number;
  pressure: Pressure;
  swapUsedMB: number;
  swapTotalMB: number;
  freeMB: number;
  compressorMB: number;
  /** Activity Monitor-style 'Memory Used'. */
  usedMB: number;
  families: FamilyUsage[];
  top: ProcessUsage[];
  claudeSessions: number;
}

export interface HistoryPoint {
  ts: number;
  pressure: Pressure;
  usedMB: number;
  swapUsedMB: number;
}
