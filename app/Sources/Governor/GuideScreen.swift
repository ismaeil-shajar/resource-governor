import SwiftUI
import AppKit
import GovernorCore

/// Help: a live setup checklist (what's connected, one click to fix what isn't), then what every screen shows,
/// what you can do there, and the matching `gov` commands. The toolbar "?" opens it on the current screen.
struct GuideScreen: View {
    let store: Store
    /// Screen to scroll to (the one "?" was pressed on).
    var focus: Section?
    let go: (Section) -> Void
    @State private var checks: SetupChecks?
    @State private var pickApps = false
    @State private var copied: String?

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    header
                    checklist
                    shortcuts
                    Text("Screens").font(.title3.weight(.semibold)).padding(.top, 4)
                    ForEach(GuideTopic.all, id: \.section) { t in
                        TopicCard(topic: t, highlighted: t.section == focus, open: { go(t.section) }, copy: copy).id(t.section)
                    }
                }
                .padding(20)
            }
            .onAppear { if let focus { proxy.scrollTo(focus, anchor: .top) } }
        }
        .navigationTitle("Guide")
        .task { await refresh() }
        .sheet(isPresented: $pickApps) { HostsSetup(api: store.api) { pickApps = false; Task { await refresh() } } }
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("What Resource Governor does").font(.title2.weight(.semibold))
            Text("Keeps a Mac that runs many Claude Code sessions fast: it queues heavy commands (tests, builds, docker) so they don't exhaust memory, shows every session, server, container, tab and app with what it costs, and gives you one-click (or ⌃⌥G) control to stop, sleep, quit or free it.")
                .foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
        }
    }

    // MARK: setup checklist

    private var checklist: some View {
        Card(title: "Setup", trailing: checks.map { "\($0.done) of \($0.items.count) done" }) {
            if let checks {
                ForEach(checks.items) { item in
                    HStack(alignment: .top, spacing: 10) {
                        Image(systemName: item.ok ? "checkmark.circle.fill" : item.optional ? "circle.dashed" : "exclamationmark.circle.fill")
                            .foregroundStyle(item.ok ? Theme.green : item.optional ? .secondary : Theme.amber).font(.title3)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(item.title).font(.callout.weight(.medium))
                            Text(item.ok ? item.okText : item.fixText).font(.caption).foregroundStyle(.secondary)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        Spacer()
                        if !item.ok, let fix = item.fix { fixButton(fix) }
                    }
                    .padding(.vertical, 3)
                }
                if let copied { Text("Copied: \(copied) — paste it in a terminal").font(.caption).foregroundStyle(Theme.green) }
            } else {
                ProgressView()
            }
        }
    }

    @ViewBuilder private func fixButton(_ fix: SetupFix) -> some View {
        switch fix {
        case .copy(let cmd): Button("Copy command") { copy(cmd) }
        case .pickApps: Button("Choose apps…") { pickApps = true }
        case .go(let s): Button("Open \(s.rawValue)") { go(s) }
        }
    }

    private var shortcuts: some View {
        Card(title: "Fast control") {
            Grid(alignment: .leading, horizontalSpacing: 16, verticalSpacing: 6) {
                GridRow { key("⌃⌥G"); Text("Command palette from anywhere: type a port, app, repo, branch or tab and press ↩") }
                GridRow { key("↩ ↩"); Text("Risky palette actions (force quit, stop a workspace) need a second ↩") }
                GridRow { key("Menu bar"); Text("Memory, queue, sessions, limits and quick buttons — without opening this window") }
                GridRow { key("?"); Text("Toolbar button on every screen: opens this guide at that screen") }
            }
            .font(.callout)
        }
    }

    private func key(_ k: String) -> some View {
        Text(k).font(.callout.monospaced().weight(.semibold)).padding(.horizontal, 6).padding(.vertical, 2)
            .background(.quaternary, in: RoundedRectangle(cornerRadius: 5))
    }

    private func copy(_ s: String) {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(s, forType: .string)
        copied = s
    }

    private func refresh() async {
        checks = await SetupChecks.load(store: store)
    }
}

// MARK: - checklist model

enum SetupFix { case copy(String), pickApps, go(Section) }

struct SetupItem: Identifiable {
    let id: String
    let title: String
    let ok: Bool
    var optional = false
    let okText: String
    let fixText: String
    var fix: SetupFix?
}

struct SetupChecks {
    let items: [SetupItem]
    var done: Int { items.filter(\.ok).count }

    @MainActor
    static func load(store: Store) async -> SetupChecks {
        let api = store.api
        async let usage = try? api.claudeUsage()
        async let hosts = try? api.hosts()
        async let browsers = try? api.browsers()
        let home = FileManager.default.homeDirectoryForCurrentUser
        let gov = FileManager.default.fileExists(atPath: home.appendingPathComponent(".local/bin/gov").path)
        let plugins = (try? String(contentsOf: home.appendingPathComponent(".claude/plugins/installed_plugins.json"), encoding: .utf8)) ?? ""
        let pluginOK = plugins.contains("governor@")
        let settings = (try? String(contentsOf: home.appendingPathComponent(".claude/settings.json"), encoding: .utf8)) ?? ""
        let statusLine = settings.contains("gov statusline")
        let u = await usage, h = await hosts, b = await browsers
        let connected = store.state == .online || store.state == .stale

        return SetupChecks(items: [
            SetupItem(id: "daemon", title: "Governor service running", ok: connected,
                      okText: "governord answers on 127.0.0.1:47800.",
                      fixText: "The background service isn't reachable. Install or restart it.",
                      fix: .copy("scripts/install-daemon.sh")),
            SetupItem(id: "gov", title: "gov command installed", ok: gov,
                      okText: "~/.local/bin/gov — gov servers, gov free <port>, gov usage, gov run …",
                      fixText: "The CLI routes heavy commands through the queue and gives terminal access to everything here.",
                      fix: .copy("scripts/install-cli.sh")),
            SetupItem(id: "plugin", title: "Claude Code plugin", ok: pluginOK,
                      okText: "Heavy commands from Claude are queued; subagents and compactions are counted.",
                      fixText: "In Claude Code: /plugin → add the governor plugin (claude-plugin folder), then /reload-plugins.",
                      fix: .copy("/plugin")),
            SetupItem(id: "statusline", title: "Claude usage reporting", ok: statusLine && (u?.isReporting ?? false),
                      okText: "5-hour / weekly limits and context % per session are live (Sessions, menu bar).",
                      fixText: statusLine ? "Set up — numbers appear after a Claude session's next reply (Pro/Max plans show limits)."
                                          : "Adds Governor's status line (your current one keeps working inside it).",
                      fix: statusLine ? nil : .copy("gov claude-setup")),
            SetupItem(id: "apps", title: "Your terminals and editors", ok: h?.selected != nil,
                      okText: "Sessions are grouped by \((h?.selected ?? []).compactMap { id in h?.hosts.first { $0.id == id }?.name }.joined(separator: ", ")).",
                      fixText: "Pick the apps you run Claude Code in (Ghostty, Warp, Zed, Cursor, iTerm…). Detection works anyway; this orders the screens.",
                      fix: .pickApps),
            SetupItem(id: "browser", title: "Browser add-on (optional)", ok: b?.browsers.contains(where: \.connected) ?? false, optional: true,
                      okText: "Tabs with favicons; sleep, close, reload and focus from Apps and ⌃⌥G.",
                      fixText: "Install Governor Tabs in Firefox or Brave to see and control tabs per site.",
                      fix: .go(.apps)),
        ])
    }
}

// MARK: - per-screen topics

struct GuideTopic {
    let section: Section
    let what: String
    let actions: [String]
    var cli: [String] = []

    static let all: [GuideTopic] = [
        .init(section: .overview, what: "Memory pressure, swap, what's using RAM by family, and the queue at a glance.",
              actions: ["See whether it's safe to start another heavy job", "Jump to the biggest consumers"], cli: ["gov status"]),
        .init(section: .workspaces, what: "One card per repo worktree: its Claude sessions (context %, agents, spend), servers and ports, containers, tests, memory and disk.",
              actions: ["Stop everything in a worktree (optionally its Claude sessions too)", "Jump to the session's window, Finder or VS Code"]),
        .init(section: .queue, what: "Heavy commands (tests, builds, docker compose) waiting for memory, and what's running.",
              actions: ["Run now, move up/down, cancel", "Pause / resume the queue"], cli: ["gov queue", "gov pause", "gov resume", "gov run -- '<cmd>'"]),
        .init(section: .sessions, what: "Every Claude Code session on this Mac — in any terminal or editor, also inside tmux or Neovim — grouped by app and repo, with memory, context %, subagents, cost and idle time. Plan limits on top.",
              actions: ["Show the window a session runs in", "Spot sessions that need /compact (amber 70 %, red 85 %)", "Apps… to choose your terminals/editors"],
              cli: ["gov usage"]),
        .init(section: .servers, what: "Everything listening on a port: dev servers, test containers, Docker, Claude/MCP, apps — with repo, branch and the window it runs in.",
              actions: ["Stop, suspend/resume, force kill (system processes are locked)", "Restart / remove containers", "Clean up abandoned servers", "Open localhost:port"],
              cli: ["gov servers [--all]", "gov free <port> [--force]", "gov proc stop|kill|suspend|resume <pid>"]),
        .init(section: .disk, what: "Disk used by node_modules, venvs and build folders per project, tool caches (npm, pnpm, uv, Xcode, Docker), old Node versions and Claude transcripts — with how long since each was used.",
              actions: ["Trash one folder or all unused ones (recoverable from the Trash)", "Clear a cache with the tool's own command", "Scan again"]),
        .init(section: .testdb, what: "Shared test databases: one Governor-owned Postgres + Redis; e2e runs lease a fresh database instead of starting containers.",
              actions: ["See leases, release stuck ones, rebuild templates"]),
        .init(section: .deskbridge, what: "Link to your Linux machine: clipboard, links, VS Code Remote, files and a VPN proxy. Install deskbridge-linux on Linux, then pair once.",
              actions: ["Pause clipboard, open a link on Linux, remote VS Code / terminal / files, browser through the Linux VPN"],
              cli: ["gov bridge setup you@linux-host", "gov bridge status"]),
        .init(section: .apps, what: "Top apps (helpers summed) by memory and CPU, browsers with tabs per site, and memory by family.",
              actions: ["Quit or Force Quit an app", "Focus, reload, sleep or close a tab; close all tabs of a site", "Auto-sleep tabs and never-sleep sites"]),
        .init(section: .commands, what: "Commands Governor has learned: how much memory each needs and how long it takes.",
              actions: ["Pin an estimate"], cli: ["gov profiles"]),
        .init(section: .limits, what: "How many heavy jobs may run at once (normal / under pressure), safety margin and max wait.",
              actions: ["Tune the limits", "Notifications"]),
        .init(section: .heavy, what: "Which commands count as heavy and get queued.",
              actions: ["Add your own patterns", "Try a command to see if it would be queued"]),
        .init(section: .history, what: "Memory and swap over the last day, with job starts and finishes.", actions: ["See what caused a slowdown"]),
        .init(section: .features, what: "Optional parts: Rewrite with Claude (⌃⌥R), DeskBridge, Kiri, browser tabs, test databases, appearance.", actions: ["Turn features on or off", "Rewrite selected text in any app with ⌃⌥R"]),
    ]
}

private struct TopicCard: View {
    let topic: GuideTopic
    let highlighted: Bool
    let open: () -> Void
    let copy: (String) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Label(topic.section.rawValue, systemImage: topic.section.symbol).font(.headline)
                Spacer()
                Button("Open", action: open).controlSize(.small)
            }
            Text(topic.what).font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            VStack(alignment: .leading, spacing: 3) {
                ForEach(topic.actions, id: \.self) { a in
                    Label(a, systemImage: "hand.tap").font(.caption)
                }
            }
            if !topic.cli.isEmpty {
                HStack(spacing: 6) {
                    ForEach(topic.cli, id: \.self) { c in
                        Button { copy(c) } label: { Text(c).font(.caption.monospaced()) }
                            .buttonStyle(.plain).padding(.horizontal, 6).padding(.vertical, 2)
                            .background(.quaternary, in: RoundedRectangle(cornerRadius: 5)).help("Copy")
                    }
                }
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(.background.secondary, in: RoundedRectangle(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).stroke(highlighted ? Color.accentColor : .clear, lineWidth: 2))
    }
}
