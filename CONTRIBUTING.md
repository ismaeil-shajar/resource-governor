# Contributing

Thanks for helping! Bug reports, ideas and pull requests are all welcome.

## Before you start

- For anything bigger than a small fix, open an issue first so we can agree on the approach.
- Be kind — this project follows the [Code of Conduct](CODE_OF_CONDUCT.md).
- Security problems: please don't open a public issue, see [SECURITY.md](SECURITY.md).

## Setup

Requirements: macOS 14+, Xcode Command Line Tools, Node.js 24+, pnpm (`corepack enable pnpm`).

```sh
cd daemon && pnpm install && pnpm test     # daemon (TypeScript, vitest)
cd app && swift test                       # app logic (Swift, XCTest)
scripts/bundle-app.sh                      # build/Governor.app
```

Try changes without touching your installed copy: run a dev daemon on another port and data folder,

```sh
GOV_PORT=47900 GOV_DATA_DIR=/tmp/gov-dev node daemon/dist/main.js
GOV_PORT=47900 GOV_DATA_DIR=/tmp/gov-dev build/Governor.app/Contents/MacOS/Governor
```

Work on the UI without a daemon: `app/.build/debug/Governor --demo` shows a fictional Mac. After UI changes,
refresh the README images with `scripts/screenshots.sh`.

## Guidelines

- **Tests with every change.** Parsers and decisions are pure functions with fixtures (`daemon/test/fixtures`,
  `app/Tests/GovernorCoreTests/Fixtures`); UI logic lives in `GovernorCore` so it can be tested.
- **Fixtures must not contain personal data.** Use `/Users/dev`, `acme`, `web-app`… — never real paths, company
  names, hostnames or tokens.
- **Fail open, never surprise.** The Claude plugin and the status line must never break Claude Code when Governor is
  down. Anything that kills, deletes or quits must be guarded (protected processes, Trash instead of delete,
  confirmation in the UI).
- **No new runtime dependencies** in the daemon without a good reason — it ships as plain Node.
- Keep UI text short and plain; say what happens, not how it's implemented.
- One topic per pull request; describe what changed and how you tested it.

## Project layout

| Folder | What |
|---|---|
| `daemon/` | governord — sampling, queue, HTTP API, `gov` CLI |
| `app/` | SwiftUI menu-bar app (`GovernorCore` = models + logic, `Governor` = views) |
| `claude-plugin/` | Claude Code plugin (PreToolUse and session hooks) |
| `browser-extension/` | Governor Tabs add-on (Firefox, Chromium) |
| `deskbridge-linux/` | Linux side of DeskBridge (the Mac side is in the daemon) |
| `scripts/` | install, build and icon scripts |
| `docs/brand/` | logo (SVG source of the app icon) |
