import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { ProcessUsage } from './types.js';

/**
 * Apps that host Claude Code sessions (and dev servers): terminals, editors and agent apps. One catalogue for the
 * whole daemon, so a Mac with Ghostty + Zed works as well as one with Orca + VS Code.
 */

export type HostKind = 'terminal' | 'editor' | 'agent';
/** How the app can bring a session's window forward: exact tab by tty, the folder's window, or just the app. */
export type RevealStyle = 'tty' | 'folder' | 'app';

export interface HostDef {
  id: string;
  name: string;
  kind: HostKind;
  /** Bundle file names looked for in /Applications, ~/Applications and /System/Applications(/Utilities). */
  apps: string[];
  bundleId: string;
  /** Matches a process command line that belongs to the app. */
  re: RegExp;
  reveal: RevealStyle;
}

export const HOSTS: HostDef[] = [
  { id: 'orca', name: 'Orca', kind: 'agent', apps: ['Orca.app'], bundleId: 'com.stablyai.orca', re: /Orca\.app|orca-provider-exec/, reveal: 'app' },
  { id: 'claude-desktop', name: 'Claude', kind: 'agent', apps: ['Claude.app'], bundleId: 'com.anthropic.claudefordesktop', re: /\/Claude\.app\/Contents\//, reveal: 'app' },
  { id: 'cursor', name: 'Cursor', kind: 'editor', apps: ['Cursor.app'], bundleId: 'com.todesktop.230313mzl4w4u92', re: /Cursor\.app|Cursor Helper/, reveal: 'folder' },
  { id: 'windsurf', name: 'Windsurf', kind: 'editor', apps: ['Windsurf.app'], bundleId: 'com.exafunction.windsurf', re: /Windsurf\.app/, reveal: 'folder' },
  { id: 'vscode', name: 'VS Code', kind: 'editor', apps: ['Visual Studio Code.app'], bundleId: 'com.microsoft.VSCode', re: /Visual Studio Code\.app|Code Helper/, reveal: 'folder' },
  { id: 'zed', name: 'Zed', kind: 'editor', apps: ['Zed.app'], bundleId: 'dev.zed.Zed', re: /Zed\.app/, reveal: 'folder' },
  { id: 'jetbrains', name: 'JetBrains IDE', kind: 'editor', apps: ['IntelliJ IDEA.app', 'WebStorm.app', 'PyCharm.app', 'GoLand.app', 'Rider.app', 'PhpStorm.app', 'RubyMine.app', 'CLion.app', 'Android Studio.app'],
    bundleId: 'com.jetbrains.intellij', re: /(IntelliJ IDEA|WebStorm|PyCharm|GoLand|Rider|PhpStorm|RubyMine|CLion|Android Studio)[^/]*\.app/, reveal: 'app' },
  { id: 'iterm', name: 'iTerm', kind: 'terminal', apps: ['iTerm.app'], bundleId: 'com.googlecode.iterm2', re: /iTerm\.app|iTerm2/, reveal: 'tty' },
  { id: 'terminal', name: 'Terminal', kind: 'terminal', apps: ['Utilities/Terminal.app'], bundleId: 'com.apple.Terminal', re: /Terminal\.app/, reveal: 'tty' },
  { id: 'ghostty', name: 'Ghostty', kind: 'terminal', apps: ['Ghostty.app'], bundleId: 'com.mitchellh.ghostty', re: /Ghostty\.app|\/ghostty( |$)/, reveal: 'app' },
  { id: 'warp', name: 'Warp', kind: 'terminal', apps: ['Warp.app'], bundleId: 'dev.warp.Warp-Stable', re: /Warp\.app/, reveal: 'app' },
  { id: 'wezterm', name: 'WezTerm', kind: 'terminal', apps: ['WezTerm.app'], bundleId: 'com.github.wez.wezterm', re: /WezTerm\.app|wezterm-gui/, reveal: 'app' },
  { id: 'kitty', name: 'kitty', kind: 'terminal', apps: ['kitty.app'], bundleId: 'net.kovidgoyal.kitty', re: /kitty\.app|\/kitty( |$)/, reveal: 'app' },
  { id: 'alacritty', name: 'Alacritty', kind: 'terminal', apps: ['Alacritty.app'], bundleId: 'org.alacritty', re: /Alacritty\.app|\/alacritty( |$)/, reveal: 'app' },
  { id: 'hyper', name: 'Hyper', kind: 'terminal', apps: ['Hyper.app'], bundleId: 'co.zeit.hyper', re: /Hyper\.app/, reveal: 'app' },
  { id: 'tabby', name: 'Tabby', kind: 'terminal', apps: ['Tabby.app'], bundleId: 'org.tabby', re: /Tabby\.app/, reveal: 'app' },
  { id: 'rio', name: 'Rio', kind: 'terminal', apps: ['Rio.app'], bundleId: 'com.raphaelamorim.rio', re: /Rio\.app/, reveal: 'app' },
];

/** Programs between a session and its app worth naming: "Ghostty › tmux › nvim". */
const VIA: Array<[string, RegExp]> = [
  ['tmux', /^(\S*\/)?tmux( |$)/], ['zellij', /^(\S*\/)?zellij( |$)/], ['screen', /^(\S*\/)?screen( |$)/],
  ['Neovim', /^(\S*\/)?nvim( |$)/], ['Vim', /^(\S*\/)?vim?( |$)/], ['Emacs', /^(\S*\/)?[Ee]macs( |$)|Emacs\.app/], ['Helix', /^(\S*\/)?hx( |$)/],
];

export interface HostInfo {
  /** Catalogue id, or null when no known app is an ancestor. */
  id: string | null;
  name: string | null;
  kind: HostKind | null;
  /** Multiplexers / editors in between, outermost first. */
  via: string[];
}

export function hostDef(id: string | null): HostDef | undefined {
  return HOSTS.find((h) => h.id === id);
}

function matchHost(args: string): HostDef | undefined {
  return HOSTS.find((h) => h.re.test(args));
}

/**
 * Nearest known app among the process's ancestors, and what runs in between. Inside tmux / zellij the session
 * hangs off the multiplexer's server (parent launchd), so the app is taken from an attached client instead.
 */
export function hostInfo(pid: number, byPid: Map<number, ProcessUsage>): HostInfo {
  const via: string[] = [];
  const seen = new Set<number>();
  for (let p: number | undefined = pid; p !== undefined && p > 1 && !seen.has(p); p = byPid.get(p)?.ppid) {
    seen.add(p);
    const args = byPid.get(p)?.args ?? '';
    const h = p === pid ? undefined : matchHost(args);
    if (h) return { id: h.id, name: h.name, kind: h.kind, via: via.reverse() };
    const v = p === pid ? undefined : VIA.find(([, re]) => re.test(args))?.[0];
    if (v && !via.includes(v)) via.push(v);
  }
  if (via.includes('tmux') || via.includes('zellij')) {
    const mux = via.includes('tmux') ? /^(\S*\/)?tmux( |$)/ : /^(\S*\/)?zellij( |$)/;
    for (const c of byPid.values()) {
      if (c.ppid > 1 && mux.test(c.args)) {
        const outer = hostInfo(c.pid, byPid);
        if (outer.id) return { ...outer, via: [...outer.via, ...via.reverse()] };
      }
    }
  }
  return { id: null, name: null, kind: null, via: via.reverse() };
}

/** Display name of the hosting app (back-compat helper). */
export function hostOf(pid: number, byPid: Map<number, ProcessUsage>): string | null {
  return hostInfo(pid, byPid).name;
}

const APP_DIRS = ['/Applications', join(homedir(), 'Applications'), '/System/Applications', '/Applications/Setapp'];

export function isInstalled(h: HostDef, exists: (p: string) => boolean = existsSync): boolean {
  return h.apps.some((a) => APP_DIRS.some((d) => exists(join(d, a))));
}
