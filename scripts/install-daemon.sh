#!/usr/bin/env bash
# Install (or --uninstall) the governord LaunchAgent for the current user.
set -euo pipefail

LABEL="com.resourcegovernor.daemon"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOGS="$HOME/Library/Logs/ResourceGovernor"
DOMAIN="gui/$(id -u)"

if [[ "${1:-}" == "--uninstall" ]]; then
  launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
  rm -f "$PLIST"
  echo "governord uninstalled"
  exit 0
fi

pnpm -C "$ROOT/daemon" install --frozen-lockfile >/dev/null
pnpm -C "$ROOT/daemon" build >/dev/null

mkdir -p "$LOGS" "$(dirname "$PLIST")"
# launchd runs scripts/governord-launch.sh, which finds Node at every start (no Node path baked in).
sed -e "s#__ROOT__#$ROOT#" -e "s#__LOGS__#$LOGS#g" \
  "$ROOT/launchd/$LABEL.plist.template" > "$PLIST"

# bootout returns before the service is fully unloaded; bootstrapping too early fails with EIO.
launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
for _ in $(seq 1 20); do
  launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1 || break
  sleep 0.5
done
launchctl bootstrap "$DOMAIN" "$PLIST"

for _ in $(seq 1 10); do
  if curl -sf http://127.0.0.1:47800/v1/health >/dev/null; then
    echo "governord OK"
    exit 0
  fi
  sleep 1
done
echo "governord did not become healthy; last log lines:" >&2
tail -n 20 "$LOGS/daemon.log" >&2
exit 1
