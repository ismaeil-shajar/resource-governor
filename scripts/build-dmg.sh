#!/usr/bin/env bash
# Build dist/Resource-Governor-<version>.dmg: Governor.app with the background service inside
# (Contents/Resources/governor) — on first launch the app offers to install the service for the user.
# Usage: scripts/build-dmg.sh [version]     (default: version in daemon/package.json)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
VERSION="${1:-$(node -p "require('$ROOT/daemon/package.json').version")}"
VERSION="${VERSION#v}"
export VERSION

echo "==> service (governord) $VERSION"
pnpm -C "$ROOT/daemon" install --frozen-lockfile >/dev/null
pnpm -C "$ROOT/daemon" build >/dev/null

echo "==> app"
"$ROOT/scripts/bundle-app.sh" >/dev/null
APP="$ROOT/build/Governor.app"
R="$APP/Contents/Resources/governor"
rm -rf "$R" && mkdir -p "$R/daemon" "$R/scripts" "$R/launchd"
cp -R "$ROOT/daemon/dist" "$R/daemon/dist"
cp "$ROOT/daemon/package.json" "$R/daemon/"            # "type": "module" — the service is ES modules
chmod +x "$R/daemon/dist/cli.js"
cp "$ROOT/scripts/governord-launch.sh" "$R/scripts/"
cp "$ROOT/launchd/com.resourcegovernor.daemon.plist.template" "$R/launchd/"
cp -R "$ROOT/claude-plugin" "$R/claude-plugin"          # /plugin marketplace add <this folder>
cp -R "$ROOT/.claude-plugin" "$R/.claude-plugin"
codesign -s - --force --deep "$APP" >/dev/null           # ad-hoc; see README for the Gatekeeper prompt

echo "==> disk image"
mkdir -p "$ROOT/dist"
DMG="$ROOT/dist/Resource-Governor-$VERSION.dmg"
STAGE="$(mktemp -d)"
cp -R "$APP" "$STAGE/"
ln -s /Applications "$STAGE/Applications"
rm -f "$DMG"
# "Resource busy" happens when Spotlight or a security agent is still scanning the staged app: retry.
for attempt in 1 2 3 4 5; do
  hdiutil create -volname "Resource Governor $VERSION" -srcfolder "$STAGE" -fs HFS+ -format UDZO -ov "$DMG" >/dev/null 2>&1 && break
  [ "$attempt" = 5 ] && { echo "hdiutil failed" >&2; exit 1; }
  sleep 3
done
rm -rf "$STAGE"
(cd "$(dirname "$DMG")" && shasum -a 256 "$(basename "$DMG")" | tee "$(basename "$DMG").sha256")   # verify: shasum -a 256 -c <file>.sha256
ls -lh "$DMG"
