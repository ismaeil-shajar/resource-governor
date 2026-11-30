#!/usr/bin/env bash
# launchd entry point for governord: finds a Node ≥ 24 at every start (node:sqlite needs it), so removing
# an nvm version doesn't silently break the service.
set -euo pipefail

MIN_MAJOR=24
BREW_NODE="${BREW_NODE:-/opt/homebrew/bin/node}"

major_of() { # path to node → its major version, or 0
  local v
  v=$("$1" --version 2>/dev/null) || { echo 0; return; }
  v=${v#v}
  echo "${v%%.*}"
}

resolve_node() {
  local nvm="$HOME/.nvm/versions/node" alias cand
  # 1. nvm's default alias ("24", "v24.22.1", "lts/*" is skipped), when new enough
  if [ -f "$HOME/.nvm/alias/default" ]; then
    alias=$(tr -d '[:space:]' < "$HOME/.nvm/alias/default")
    alias=${alias#v}
    for cand in $(find "$nvm" -mindepth 1 -maxdepth 1 -name "v$alias*" 2>/dev/null | sort -rV); do
      if [ -x "$cand/bin/node" ] && [ "$(major_of "$cand/bin/node")" -ge "$MIN_MAJOR" ]; then echo "$cand/bin/node"; return 0; fi
    done
  fi
  # 2. newest installed nvm version that is new enough
  for cand in $(find "$nvm" -mindepth 1 -maxdepth 1 -name 'v*' 2>/dev/null | sort -rV); do
    if [ -x "$cand/bin/node" ] && [ "$(major_of "$cand/bin/node")" -ge "$MIN_MAJOR" ]; then echo "$cand/bin/node"; return 0; fi
  done
  # 3. Homebrew
  if [ -x "$BREW_NODE" ] && [ "$(major_of "$BREW_NODE")" -ge "$MIN_MAJOR" ]; then echo "$BREW_NODE"; return 0; fi
  return 1
}

# Sourced by scripts/test-launch.sh to test resolve_node without starting the daemon.
# shellcheck disable=SC2317
if [ "${1:-}" = "--source-only" ]; then return 0 2>/dev/null || exit 0; fi

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
NODE=$(resolve_node) || { echo "governord: no Node >= $MIN_MAJOR found (nvm or Homebrew)" >&2; exit 78; }
echo "governord: using $NODE ($("$NODE" --version))"
exec "$NODE" "$ROOT/daemon/dist/main.js"
