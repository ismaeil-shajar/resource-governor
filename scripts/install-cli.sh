#!/usr/bin/env bash
# Install the `gov` CLI as ~/.local/bin/gov (symlink to the built daemon/dist/cli.js).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BIN_DIR="$HOME/.local/bin"

pnpm -C "$ROOT/daemon" build >/dev/null
chmod +x "$ROOT/daemon/dist/cli.js"
mkdir -p "$BIN_DIR"
ln -sf "$ROOT/daemon/dist/cli.js" "$BIN_DIR/gov"
echo "installed $BIN_DIR/gov"

case ":$PATH:" in
  *":$BIN_DIR:"*) ;;
  *) echo "warning: $BIN_DIR is not on PATH — add it to your shell profile" >&2 ;;
esac
