#!/usr/bin/env bash
# One-command install of Resource Governor for the current user:
#   background service (governord) + `gov` CLI + menu-bar app (~/Applications/Governor.app).
# Re-run any time to update after `git pull`. Uninstall: scripts/uninstall.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
say() { printf '\033[1m==> %s\033[0m\n' "$*"; }
die() { printf '\033[31merror:\033[0m %s\n' "$*" >&2; exit 1; }

[[ "$(uname)" == Darwin ]] || die "macOS only"
major=$(sw_vers -productVersion | cut -d. -f1)
(( major >= 14 )) || die "needs macOS 14 (Sonoma) or newer"
command -v swift >/dev/null || die "Swift not found — install the Xcode Command Line Tools: xcode-select --install"
node_major=$(node --version 2>/dev/null | sed 's/^v\([0-9]*\).*/\1/' || echo 0)
(( ${node_major:-0} >= 24 )) || die "needs Node.js 24 or newer (brew install node, or nvm install 24)"
if ! command -v pnpm >/dev/null; then
  say "Enabling pnpm through corepack"
  corepack enable pnpm 2>/dev/null || npm install -g pnpm
fi

say "Installing the background service (governord)"
"$ROOT/scripts/install-daemon.sh"

say "Installing the gov command"
"$ROOT/scripts/install-cli.sh"

say "Building the menu-bar app"
"$ROOT/scripts/bundle-app.sh" >/dev/null
mkdir -p "$HOME/Applications"
pkill -x Governor 2>/dev/null || true
rm -rf "$HOME/Applications/Governor.app"
cp -R "$ROOT/build/Governor.app" "$HOME/Applications/Governor.app"
open "$HOME/Applications/Governor.app"

cat <<MSG

Resource Governor is running (menu bar ↑, ⌃⌥G for the command palette).

Optional, for the full Claude Code integration:
  1. In Claude Code:  /plugin marketplace add $ROOT
                      /plugin install governor@resource-governor
  2. In a terminal:   gov claude-setup     (plan limits + context % per session)
  3. Browser tabs:    see browser-extension/README.md

Open the app's Guide (? in the toolbar) for a live checklist.
MSG
