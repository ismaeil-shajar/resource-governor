#!/usr/bin/env bash
# Build and sign a new Firefox version (unlisted) with your AMO API key.
# Bump "version" in manifest.firefox.json first: AMO rejects a version it has already signed.
# Keys come from the environment (web-ext reads these names), e.g. from a git-ignored ../.env:
#   WEB_EXT_API_KEY=user:…   WEB_EXT_API_SECRET=…
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
[ -f "$DIR/../.env" ] && set -a && . "$DIR/../.env" && set +a
: "${WEB_EXT_API_KEY:?set WEB_EXT_API_KEY (AMO → Developer Hub → Manage API Keys)}"
: "${WEB_EXT_API_SECRET:?set WEB_EXT_API_SECRET}"
"$DIR/build.sh"
npx --yes web-ext sign --channel=unlisted --source-dir "$DIR/firefox" --artifacts-dir "$DIR/web-ext-artifacts"
echo "signed: $(ls -t "$DIR"/web-ext-artifacts/*.xpi | head -1)"
echo "install: open it with Firefox (drag onto a window, or File › Open File) — it replaces the old version"
