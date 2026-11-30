#!/usr/bin/env bash
# Regenerate docs/screenshots/*.png from the app's demo data (fictional names only; no daemon needed).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/docs/screenshots"
swift build --package-path "$ROOT/app" >/dev/null
BIN="$(swift build --package-path "$ROOT/app" --show-bin-path)/Governor"
rm -rf "$OUT" && mkdir -p "$OUT"
"$BIN" --capture "$OUT"
for f in "$OUT"/*.png; do   # shrink to 1600 px wide (plenty for a README); never enlarge
  w=$(sips -g pixelWidth "$f" | awk '/pixelWidth/{print $2}')
  (( w > 1600 )) && sips --resampleWidth 1600 "$f" >/dev/null
done
ls -1 "$OUT"
