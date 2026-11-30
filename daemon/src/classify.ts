import type { FamilyId } from './types.js';

/** First match wins. Orca's provider wrapper is matched before Claude so it isn't counted as a session. */
const RULES: Array<[FamilyId, RegExp]> = [
  ['tests', /\bjest\b|pnpm( -s)? test|npm (run )?test|\bvitest\b|playwright test/],
  ['mcp', /mcp-server|@modelcontextprotocol|(^|[\s/])[\w.@-]*-mcp(\s|$)/],
  ['orca', /orca-provider-exec/],
  ['claude-vscode', /\.vscode\/extensions\/anthropic\.claude-code/],
  ['claude-cli', /(^|\/)claude( |$)|@anthropic-ai\/claude-code\/cli\.m?js|\/claude\/versions\/\d+\.\d+\.\d+( |$)/],
  ['vscode', /Visual Studio Code\.app|Code Helper/],
  ['orca', /Orca\.app/],
  ['kiri', /Kiri\.app|\/\.kiri\//],
  ['docker', /Docker\.app|com\.docker|Virtualization\.framework/],
  ['browsers', /Brave Browser|Firefox|Google Chrome|Safari\.app/],
  // Endpoint security agents (company-managed): Palo Alto Cortex XDR, CrowdStrike, SentinelOne, Jamf, Defender.
  ['security', /PaloAltoNetworks|Cortex XDR|paloaltonetworks|Falcon\.app|falcond|com\.crowdstrike|\/Sentinel\/|sentineld|Jamf|Microsoft Defender|wdavdaemon/i],
  // macOS itself: everything Apple ships under these roots (WindowServer, daemons, Finder, Terminal…).
  ['macos', /^(\/System\/|\/usr\/(libexec|sbin|bin)\/|\/sbin\/|\/Library\/Apple\/)/],
];

export function classify(args: string): FamilyId {
  for (const [family, re] of RULES) if (re.test(args)) return family;
  return 'other';
}

/**
 * True when the process itself is Claude Code (not a wrapper that mentions one). Covers every install:
 * `claude` on PATH, the native binary (~/.local/share/claude/versions/X.Y.Z), the VS Code / Cursor extension
 * binary, the Claude desktop app's embedded copy (its path has spaces), and npm / bun installs (`node …/cli.js`).
 */
const CLAUDE_EXEC: RegExp[] = [
  /^claude( |$)/,
  /^\S*\/claude( |$)/,
  /^\S*\/claude\/versions\/\d+\.\d+\.\d+( |$)/,
  // A path that may contain spaces (but no ' -' flag) ending in an app bundle's claude executable.
  /^\/(?:[^ ]| (?!-))*?\.app\/Contents\/MacOS\/claude( |$)/,
  /^(\S*\/)?(node|bun)( --?\S+)* \S*@anthropic-ai\/claude-code\/cli\.m?js( |$)/,
];

export function isClaudeBinary(args: string): boolean {
  return CLAUDE_EXEC.some((re) => re.test(args));
}
