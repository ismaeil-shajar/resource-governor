#!/usr/bin/env bash
# Build app/Resources/AppIcon.icns and docs/brand PNGs from docs/brand/logo.svg.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SVG="$ROOT/docs/brand/logo.svg"
SET="$(mktemp -d)/AppIcon.iconset"
mkdir -p "$SET"
for s in 16 32 128 256 512; do
  swift "$ROOT/scripts/make-icon.swift" "$SVG" "$SET/icon_${s}x${s}.png" "$s"
  swift "$ROOT/scripts/make-icon.swift" "$SVG" "$SET/icon_${s}x${s}@2x.png" "$((s * 2))"
done
iconutil -c icns "$SET" -o "$ROOT/app/Resources/AppIcon.icns"
swift "$ROOT/scripts/make-icon.swift" "$SVG" "$ROOT/docs/brand/logo-512.png" 512
echo "built app/Resources/AppIcon.icns and docs/brand/logo-512.png"
