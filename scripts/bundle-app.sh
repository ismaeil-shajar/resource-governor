#!/usr/bin/env bash
# Build Governor.app (menu-bar app) into build/.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APP="$ROOT/build/Governor.app"

swift build -c release --package-path "$ROOT/app"
BIN="$(swift build -c release --package-path "$ROOT/app" --show-bin-path)/Governor"

rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp "$BIN" "$APP/Contents/MacOS/Governor"
cp "$ROOT/app/Resources/AppIcon.icns" "$APP/Contents/Resources/AppIcon.icns"
cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key><string>com.resourcegovernor.app</string>
  <key>CFBundleName</key><string>Governor</string>
  <key>CFBundleDisplayName</key><string>Resource Governor</string>
  <key>CFBundleExecutable</key><string>Governor</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>${VERSION:-0.1.0}</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSUIElement</key><true/>
  <key>LSMinimumSystemVersion</key><string>14.0</string>
  <!-- Right-click → Services → Rewrite with Claude (app/Sources/Governor/Rewrite.swift) -->
  <key>NSServices</key>
  <array>
    <dict>
      <key>NSMenuItem</key><dict><key>default</key><string>Rewrite with Claude…</string></dict>
      <key>NSMessage</key><string>rewriteWithPanel</string>
      <key>NSUserData</key><string>panel</string>
      <key>NSPortName</key><string>Governor</string>
      <key>NSSendTypes</key><array><string>NSStringPboardType</string><string>public.utf8-plain-text</string></array>
      <key>NSRequiredContext</key><dict/>
      <key>NSTimeout</key><string>60000</string>
    </dict>
    <dict>
      <key>NSMenuItem</key><dict><key>default</key><string>Rewrite with Claude: Casual</string></dict>
      <key>NSMessage</key><string>rewriteText</string>
      <key>NSUserData</key><string>casual</string>
      <key>NSPortName</key><string>Governor</string>
      <key>NSSendTypes</key><array><string>NSStringPboardType</string><string>public.utf8-plain-text</string></array>
      <key>NSReturnTypes</key><array><string>NSStringPboardType</string><string>public.utf8-plain-text</string></array>
      <key>NSRequiredContext</key><dict/>
      <key>NSTimeout</key><string>60000</string>
    </dict>
    <dict>
      <key>NSMenuItem</key><dict><key>default</key><string>Rewrite with Claude: Formal</string></dict>
      <key>NSMessage</key><string>rewriteText</string>
      <key>NSUserData</key><string>formal</string>
      <key>NSPortName</key><string>Governor</string>
      <key>NSSendTypes</key><array><string>NSStringPboardType</string><string>public.utf8-plain-text</string></array>
      <key>NSReturnTypes</key><array><string>NSStringPboardType</string><string>public.utf8-plain-text</string></array>
      <key>NSRequiredContext</key><dict/>
      <key>NSTimeout</key><string>60000</string>
    </dict>
    <dict>
      <key>NSMenuItem</key><dict><key>default</key><string>Rewrite with Claude: Concise</string></dict>
      <key>NSMessage</key><string>rewriteText</string>
      <key>NSUserData</key><string>concise</string>
      <key>NSPortName</key><string>Governor</string>
      <key>NSSendTypes</key><array><string>NSStringPboardType</string><string>public.utf8-plain-text</string></array>
      <key>NSReturnTypes</key><array><string>NSStringPboardType</string><string>public.utf8-plain-text</string></array>
      <key>NSRequiredContext</key><dict/>
      <key>NSTimeout</key><string>60000</string>
    </dict>
    <dict>
      <key>NSMenuItem</key><dict><key>default</key><string>Rewrite with Claude: Friendly</string></dict>
      <key>NSMessage</key><string>rewriteText</string>
      <key>NSUserData</key><string>friendly</string>
      <key>NSPortName</key><string>Governor</string>
      <key>NSSendTypes</key><array><string>NSStringPboardType</string><string>public.utf8-plain-text</string></array>
      <key>NSReturnTypes</key><array><string>NSStringPboardType</string><string>public.utf8-plain-text</string></array>
      <key>NSRequiredContext</key><dict/>
      <key>NSTimeout</key><string>60000</string>
    </dict>
    <dict>
      <key>NSMenuItem</key><dict><key>default</key><string>Rewrite with Claude: Direct</string></dict>
      <key>NSMessage</key><string>rewriteText</string>
      <key>NSUserData</key><string>direct</string>
      <key>NSPortName</key><string>Governor</string>
      <key>NSSendTypes</key><array><string>NSStringPboardType</string><string>public.utf8-plain-text</string></array>
      <key>NSReturnTypes</key><array><string>NSStringPboardType</string><string>public.utf8-plain-text</string></array>
      <key>NSRequiredContext</key><dict/>
      <key>NSTimeout</key><string>60000</string>
    </dict>
  </array>
  <key>NSAppleEventsUsageDescription</key><string>Governor brings the Terminal or iTerm tab that runs a server to the front.</string>
</dict>
</plist>
PLIST
codesign -s - --force --deep "$APP" >/dev/null
/System/Library/CoreServices/pbs -update 2>/dev/null || true   # refresh the Services menu
echo "built $APP"
