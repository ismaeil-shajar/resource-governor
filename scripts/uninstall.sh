#!/usr/bin/env bash
# Remove Resource Governor: service, gov command and app. Your data stays unless you pass --purge.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
"$ROOT/scripts/install-daemon.sh" --uninstall || true
rm -f "$HOME/.local/bin/gov"
pkill -x Governor 2>/dev/null || true
rm -rf "$HOME/Applications/Governor.app"
if [[ "${1:-}" == "--purge" ]]; then
  rm -rf "$HOME/Library/Application Support/ResourceGovernor" "$HOME/Library/Logs/ResourceGovernor"
  echo "removed data and logs"
fi
echo "Resource Governor uninstalled."
echo "If you ran 'gov claude-setup', restore ~/.claude/settings.json.governor-backup (or remove the statusLine entry)."
