# DeskBridge — Linux side

Work on the Mac, keep the VPN (and the dev machine) on Linux. **Resource Governor is the Mac side**; this folder is
everything the Linux machine needs. One SSH connection from the Mac carries it all, so nothing new is opened on the
network.

| Feature | How it works |
|---|---|
| Clipboard | Copy text on either machine, paste on the other (text up to 1 MB, both directions). |
| Links | Governor › DeskBridge › *Open copied link on Linux*; on Linux `deskbridge send-url` opens a link on the Mac. |
| VS Code | *Open VS Code on Linux* opens this machine in VS Code Remote-SSH: you edit on the Mac, code, terminal and VPN run on Linux. |
| Files | *Browse Linux files* mounts the Linux home in Finder (needs macFUSE + sshfs on the Mac; otherwise opens in VS Code). |
| VPN | SOCKS5 proxy on the Mac at `127.0.0.1:1080` that exits through Linux. *Browser through Linux VPN* opens a separate browser window using it. |
| Terminal | *Terminal on Linux* opens an SSH session. |

## 1. Install on Linux

Requirements: Python 3.8+, an SSH server (`openssh-server`), and `xclip` or `wl-clipboard` for the clipboard.

**Any distro with systemd** (no root needed):

```sh
git clone https://github.com/ismaeil-shajar/resource-governor.git
resource-governor/deskbridge-linux/install.sh
```

It installs `~/.local/bin/deskbridge` and a user service, and starts it. Make sure `~/.local/bin` is on `PATH` for
SSH logins (add `export PATH="$HOME/.local/bin:$PATH"` to `~/.profile` if needed).

**Ubuntu / Debian package**: build it with `deskbridge-linux/build.sh` (needs `dpkg-deb`), then

```sh
sudo apt install ./dist/deskbridge_1.1.0_all.deb
systemctl --user start deskbridge        # or log out and in again
```

Check with `deskbridge status`.

## 2. Pair from the Mac

With [Resource Governor](../README.md) installed on the Mac:

```sh
gov bridge setup you@linux-host          # e.g. you@192.168.1.50 or you@mybox.local
```

It creates an SSH key if the Mac has none, copies it to Linux (asks the Linux password **once**), checks that this
service answers, saves the host and turns DeskBridge on. Then use **Governor › DeskBridge**, the menu bar, or `gov bridge …`.

`you@hostname.local` survives IP changes on most home and office networks.

## Using the VPN from the Mac

- Browser: Governor › DeskBridge › *Browser through Linux VPN* (Chrome, Brave or Edge).
- Command-line tools: `export ALL_PROXY=socks5h://127.0.0.1:1080` (curl, git over https, pip…).
- SSH to a server behind the VPN: `ssh -J you@linux-host user@internal-server`.
- Anything inside VS Code Remote or *Terminal on Linux* already uses the VPN.

## Good to know

- **Pause clipboard sync before copying passwords** (Governor › DeskBridge, or `deskbridge pause` on Linux) —
  everything copied while syncing goes to the other machine.
- Clipboard sync is text only: no images or files.
- GNOME/Wayland: the clipboard is read through XWayland with `xclip`. To force wl-clipboard, put
  `{"clipboard": "wl"}` in `~/.config/deskbridge/config.json` on Linux.
- Logs: `journalctl --user -u deskbridge`.
- Remove: `deskbridge-linux/install.sh --uninstall`, or `sudo apt remove deskbridge`.

## How it works

`src/deskbridge.py` (standard library only) runs as a user service. It owns a private Unix socket
(`$XDG_RUNTIME_DIR/deskbridge.sock`, mode 0600), watches the clipboard and opens links. Governor connects with
`ssh you@linux-host deskbridge info`, then keeps one `ssh -N -L <local socket>:<that socket> -D 127.0.0.1:1080`
connection open and exchanges newline-delimited JSON over it (`hello`, `clip`, `url`, `relay-url`, `ping`).

Testing without a desktop session: `DESKBRIDGE_HOME=/some/dir` for a separate config folder, and
`DESKBRIDGE_CLIP_GET` / `DESKBRIDGE_CLIP_SET` to replace the clipboard commands (e.g. `cat /tmp/clip` and `tee /tmp/clip`).

| Path | What |
|---|---|
| `src/deskbridge.py` | the service and its CLI |
| `install.sh` | per-user install on any systemd distro |
| `build.sh`, `packaging/` | Debian package and systemd unit |
