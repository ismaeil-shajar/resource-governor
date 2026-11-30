#!/usr/bin/env bash
# Tests for governord-launch.sh's Node resolution, using fake Node installs in a temp HOME.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
fail=0
check() { if [ "$2" = "$3" ]; then echo "ok   - $1"; else echo "FAIL - $1: expected '$3', got '$2'"; fail=1; fi; }

fake_node() { # dir version
  mkdir -p "$1"
  printf '#!/bin/sh\necho v%s\n' "$2" > "$1/node"
  chmod +x "$1/node"
}

H=$(mktemp -d)
fake_node "$H/.nvm/versions/node/v22.11.0/bin" 22.11.0
fake_node "$H/.nvm/versions/node/v24.22.1/bin" 24.22.1
fake_node "$H/.nvm/versions/node/v25.1.0/bin" 25.1.0

# shellcheck source=scripts/governord-launch.sh
source "$ROOT/scripts/governord-launch.sh" --source-only

check "newest nvm version ≥ 24 when no default alias" "$(HOME=$H BREW_NODE=/nonexistent resolve_node)" "$H/.nvm/versions/node/v25.1.0/bin/node"

mkdir -p "$H/.nvm/alias"
echo "24" > "$H/.nvm/alias/default"
check "nvm default alias (major) wins" "$(HOME=$H BREW_NODE=/nonexistent resolve_node)" "$H/.nvm/versions/node/v24.22.1/bin/node"

echo "22" > "$H/.nvm/alias/default"
check "default too old for node:sqlite → newest ≥ 24" "$(HOME=$H BREW_NODE=/nonexistent resolve_node)" "$H/.nvm/versions/node/v25.1.0/bin/node"

rm -rf "$H/.nvm/versions/node/v24.22.1" "$H/.nvm/versions/node/v25.1.0"
B=$(mktemp -d); fake_node "$B" 24.5.0
check "falls back to Homebrew node" "$(HOME=$H BREW_NODE=$B/node resolve_node)" "$B/node"

check "nothing usable → empty" "$(HOME=$H BREW_NODE=/nonexistent resolve_node || true)" ""
rm -rf "$H" "$B"
exit $fail
