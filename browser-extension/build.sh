#!/usr/bin/env bash
# Build the add-on into ready-to-load folders (committed, so developers can load them straight from the repo):
#   browser-extension/chrome/   Brave, Chrome, Edge, Arc… (Manifest V3)  → "Load unpacked"
#   browser-extension/firefox/  Firefox (Manifest V2)                    → about:debugging, or sign it
# and release archives in browser-extension/dist/ (chrome.zip, firefox.zip).
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
rm -rf "$DIR/dist" && mkdir -p "$DIR/dist"
for target in chrome firefox; do
  out="$DIR/$target"
  rm -rf "$out" && mkdir -p "$out/icons"
  cp "$DIR"/src/*.js "$DIR"/src/options.html "$out/"
  cp "$DIR"/src/icons/*.png "$out/icons/"
  [ "$target" = firefox ] && cp "$DIR/src/background.html" "$out/"
  cp "$DIR/manifest.$target.json" "$out/manifest.json"
  (cd "$out" && zip -qrX "$DIR/dist/governor-tabs-$target.zip" .)
done
echo "ready to load: $DIR/chrome  $DIR/firefox"
echo "archives:      $DIR/dist/governor-tabs-chrome.zip  $DIR/dist/governor-tabs-firefox.zip"
