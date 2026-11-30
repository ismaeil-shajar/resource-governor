#!/usr/bin/env bash
# Install DeskBridge (Linux side) for the current user on any systemd Linux — no root, no package manager.
# Needs: python3, an SSH server the Mac can log in to, and xclip or wl-clipboard for clipboard sync.
# Remove with: ./install.sh --uninstall
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
BIN="$HOME/.local/bin"
UNIT="$HOME/.config/systemd/user"

if [[ "${1:-}" == "--uninstall" ]]; then
  systemctl --user disable --now deskbridge.service 2>/dev/null || true
  rm -f "$BIN/deskbridge" "$UNIT/deskbridge.service"
  systemctl --user daemon-reload 2>/dev/null || true
  echo "DeskBridge removed (settings stay in ~/.config/deskbridge)."
  exit 0
fi

command -v python3 >/dev/null || { echo "python3 is required" >&2; exit 1; }
command -v xclip >/dev/null || command -v wl-paste >/dev/null || \
  echo "note: install xclip or wl-clipboard for clipboard sync (links work without it)"
(systemctl is-active --quiet ssh || systemctl is-active --quiet sshd) 2>/dev/null || \
  echo "note: no SSH server seems to be running — install and start openssh-server so the Mac can connect"

mkdir -p "$BIN" "$UNIT"
install -m755 "$HERE/src/deskbridge.py" "$BIN/deskbridge"
sed "s#/usr/bin/deskbridge#$BIN/deskbridge#" "$HERE/packaging/systemd/deskbridge.service" > "$UNIT/deskbridge.service"
systemctl --user daemon-reload
systemctl --user enable --now deskbridge.service
# ssh logins from the Mac need the command on PATH for `deskbridge info`.
if ! ssh_path=$(bash -lc 'command -v deskbridge' 2>/dev/null) || [[ -z "$ssh_path" ]]; then
  echo "note: add ~/.local/bin to PATH in ~/.profile so the Mac's ssh login finds 'deskbridge'"
fi
"$BIN/deskbridge" status || true
echo
echo "Done. On the Mac: Resource Governor › DeskBridge › Set up, and enter $(whoami)@$(hostname -I 2>/dev/null | awk '{print $1}')"
