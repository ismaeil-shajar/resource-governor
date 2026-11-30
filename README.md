<p align="center">
  <img src="docs/brand/logo.svg" width="128" height="128" alt="Resource Governor logo">
</p>

<h1 align="center">Resource Governor</h1>

<p align="center">
  <strong>Keep your Mac fast while AI agents code.</strong><br>
  One place to see and control every Claude Code session, server, container, browser tab and app — with one click or <kbd>⌃⌥G</kbd>.
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT license"></a>
  <img src="https://img.shields.io/badge/macOS-14%2B-black.svg" alt="macOS 14+">
  <img src="https://img.shields.io/badge/Claude%20Code-ready-d97757.svg" alt="Claude Code">
  <img src="https://img.shields.io/badge/runs-100%25%20local-green.svg" alt="Runs locally">
</p>

<p align="center">
  <img src="docs/screenshots/workspaces.png" width="900" alt="Workspaces: every git worktree with its Claude sessions, servers, containers, tests, memory and disk">
</p>

---

Running five Claude Code sessions, three dev servers, Docker test databases and a browser full of tabs on a 16 GB
MacBook ends the same way: swap, beach balls, a test run that dies halfway. Resource Governor is a menu-bar app and
a small background service that **queues heavy work so memory never runs out**, and shows you **everything that's
running, where it came from and what it costs** — so you can stop, sleep, quit or clean it up in a second.

## Features

| | |
|---|---|
| **Heavy-command queue** | Tests, builds and `docker compose up` — started by Claude (through a plugin hook) or by you with `gov run` — wait for free memory instead of pushing the Mac into swap. Learns how much each command needs. |
| **Claude Code sessions** | Every session on the Mac, in **any terminal or editor** — Terminal, iTerm, Ghostty, Warp, WezTerm, kitty, VS Code, Cursor, Zed, JetBrains, Orca, the Claude desktop app — also inside tmux or Neovim. Repo, branch, memory, **context %**, running **subagents**, cost, and your **5-hour / weekly plan limits**, with “run /compact” hints. Jump to a session's window. |
| **Workspaces** | One card per git worktree: its sessions, servers, containers and tests, memory and disk. **Stop everything in a worktree** in one click. |
| **Servers & ports** | Everything listening on a port, grouped — dev servers, test containers, Docker, apps — with repo, branch and the window it runs in. Stop, suspend/resume, force kill, restart containers, **clean up abandoned servers**. |
| **Disk** | Stale `node_modules`, venvs and build folders per project, tool caches (npm, pnpm, uv, Xcode, Docker), old Node versions, Claude transcripts — with “last used”. Move to Trash or clear with the tool's own command. |
| **Apps & browser tabs** | Top apps by memory and CPU with **Quit / Force Quit**. Browser tabs per site with favicons — focus, reload, sleep, close (Firefox and Brave add-on). |
| **Command palette** | <kbd>⌃⌥G</kbd> from anywhere: type a port, app, repo, branch or tab title and press ↩. |
| **`gov` CLI** | Everything from a terminal — and usable by agents themselves. |

## Screenshots

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/sessions.png" alt="Sessions"><br><sub><b>Sessions</b> — every Claude Code session by app and repo: context %, subagents, cost, plan limits, /compact hints</sub></td>
    <td width="50%"><img src="docs/screenshots/servers.png" alt="Servers"><br><sub><b>Servers</b> — what listens on which port, with repo, branch and the window it runs in</sub></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/overview.png" alt="Overview"><br><sub><b>Overview</b> — memory pressure, where the RAM goes, the queue</sub></td>
    <td><img src="docs/screenshots/disk.png" alt="Disk"><br><sub><b>Disk</b> — stale dependency folders, tool caches, old Node versions, Claude transcripts</sub></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/apps.png" alt="Apps"><br><sub><b>Apps</b> — top apps with Quit / Force Quit, browser tabs per site</sub></td>
    <td><img src="docs/screenshots/queue.png" alt="Queue"><br><sub><b>Queue</b> — heavy commands waiting for memory</sub></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/palette.png" alt="Command palette"><br><sub><b>⌃⌥G</b> — the command palette, from anywhere</sub></td>
    <td align="center"><img src="docs/screenshots/menubar.png" width="300" alt="Menu bar"><br><sub><b>Menu bar</b> — the essentials without opening a window</sub></td>
  </tr>
</table>

<sub>Screenshots use the app's built-in demo data (`Governor --demo`); regenerate them with `scripts/screenshots.sh`.</sub>

## Requirements

- macOS 14 (Sonoma) or newer, Apple Silicon or Intel
- Xcode Command Line Tools (`xcode-select --install`)
- Node.js 24+ (`brew install node`)
- Optional: [Claude Code](https://docs.claude.com/en/docs/claude-code), Docker, Firefox or Brave

## Install

```sh
git clone https://github.com/ismaeil-shajar/resource-governor.git
cd resource-governor
scripts/install.sh
```

This installs, for your user only (no `sudo`):

- **governord** — the background service (a LaunchAgent, starts at login, listens on `127.0.0.1:47800`)
- **gov** — the command line tool, in `~/.local/bin`
- **Governor.app** — the menu-bar app, in `~/Applications`

Update later with `git pull && scripts/install.sh`. Remove with `scripts/uninstall.sh` (add `--purge` to delete data).

### Connect Claude Code (recommended)

```text
/plugin marketplace add ismaeil-shajar/resource-governor      # inside Claude Code
/plugin install governor@resource-governor
```

```sh
gov claude-setup     # adds Governor's status line (your existing one keeps working inside it)
```

The plugin queues heavy commands from agents and counts subagents and compactions; the status line reports context %
and plan limits. Both fail open — if Governor isn't running, Claude Code works exactly as before.

### Linux machine (optional, DeskBridge)

Work on the Mac while the VPN or dev box stays on Linux: shared clipboard and links, VS Code Remote, Linux files in
Finder, and a SOCKS proxy through the Linux network. Install [`deskbridge-linux/`](deskbridge-linux/README.md) on the
Linux machine, then on the Mac run `gov bridge setup you@linux-host`.

### Browser tabs (optional)

No build needed: in Brave/Chrome turn on *Developer mode* and *Load unpacked* → `browser-extension/chrome`; in Firefox use
the signed `.xpi` from [Releases](../../releases) (or *about:debugging* → `browser-extension/firefox`). Then paste the
browser key from **Apps › Browsers › Copy browser key** into the add-on's options.
See [browser-extension/README.md](browser-extension/README.md).

On first launch the app asks which terminals and editors you use and shows a **setup checklist** in its Guide.

## Command line

```text
gov status                      memory pressure and queue
gov run -- '<command>'          run a heavy command through the queue
gov usage                       Claude plan limits, context % and agents per session
gov servers [--all]             what's listening on ports, with repo and branch
gov free <port> [--force]       stop whatever listens on a port
gov proc stop|kill|suspend|resume <pid>
gov tests | stop --all          running test commands
gov queue | pause | resume | profiles
```

`gov` with no arguments prints the full list.

## How it works

```
 Claude Code ──plugin hook──▶ gov run ──┐            ┌──▶ Governor.app (SwiftUI menu bar + window, ⌃⌥G)
 status line ──gov statusline──────────┼──▶ governord ┤
 browser add-on ──tab reports──────────┘   (Node,     └──▶ gov CLI
                                            127.0.0.1)
                       samples: top, ps, lsof, vm_stat, docker ps, du — every few seconds
```

- `daemon/` — **governord**, TypeScript on Node 24 (`node:sqlite`, no runtime dependencies)
- `app/` — the macOS app, SwiftUI (`GovernorCore` holds models and logic, unit-tested)
- `claude-plugin/` — the Claude Code plugin (hooks)
- `browser-extension/` — Governor Tabs for Firefox and Chromium browsers
- `deskbridge-linux/` — the Linux side of DeskBridge, the optional Mac ⇄ Linux link (clipboard, links, VS Code Remote, VPN proxy)

## Privacy & security

- **Nothing leaves your Mac.** No telemetry, no accounts, no network calls except to `127.0.0.1`.
- The service listens on loopback only, rejects non-local `Host` headers, and requires a random 256-bit token
  stored in `~/Library/Application Support/ResourceGovernor` with `0600` permissions.
- The browser add-on has its own key that can only report tabs; it sends tab titles, host names and favicons — never full URLs.
- Destructive actions are guarded: system processes can't be signalled, folders go to the Trash, and only items the
  service itself listed can be acted on.

See [SECURITY.md](SECURITY.md) to report a vulnerability.

## Development

```sh
cd daemon && pnpm install && pnpm test      # daemon tests (vitest)
cd app && swift test                        # app logic tests
scripts/bundle-app.sh                       # build build/Governor.app
```

Run a second copy next to your real one with `GOV_PORT=47900 GOV_DATA_DIR=/tmp/gov-dev`.
Contributions are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE). Not affiliated with Anthropic; “Claude” and “Claude Code” are trademarks of Anthropic.
