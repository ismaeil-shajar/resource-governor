import SwiftUI
import AppKit
import Carbon.HIToolbox
import GovernorCore

/// Global ⌃⌥G: a floating search box over live actions — stop / free ports, stop workspaces, show session windows,
/// quit apps, focus tabs, stop tests, pause the queue, scan disk.
@MainActor
final class PaletteController: NSObject, NSWindowDelegate {
    static let shared = PaletteController()
    private var panel: NSPanel?
    private var store: Store?
    private var hotKey: EventHotKeyRef?
    nonisolated(unsafe) private static var onHotKey: (@Sendable () -> Void)?

    /// Registers ⌃⌥G (Carbon hot keys need no Accessibility permission).
    func install(store: Store) {
        self.store = store
        PaletteController.onHotKey = { Task { @MainActor in PaletteController.shared.toggle() } }
        var spec = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
        InstallEventHandler(GetApplicationEventTarget(), { _, _, _ in
            PaletteController.onHotKey?()
            return noErr
        }, 1, &spec, nil, nil)
        let id = EventHotKeyID(signature: OSType(0x474F_5652), id: 1)   // 'GOVR'
        RegisterEventHotKey(UInt32(kVK_ANSI_G), UInt32(controlKey | optionKey), id, GetApplicationEventTarget(), 0, &hotKey)
    }

    func toggle() {
        if let panel, panel.isVisible { close(); return }
        show()
    }

    func show() {
        guard let store else { return }
        let p = panel ?? makePanel()
        p.contentView = NSHostingView(rootView: PaletteView(api: store.api, store: store, close: { [weak self] in self?.close() }))
        p.center()
        if let screen = NSScreen.main {   // upper third, like Spotlight
            let f = screen.visibleFrame
            p.setFrameOrigin(NSPoint(x: f.midX - p.frame.width / 2, y: f.minY + f.height * 0.62))
        }
        NSApp.activate()
        p.makeKeyAndOrderFront(nil)
        panel = p
    }

    func close() { panel?.orderOut(nil) }

    nonisolated func windowDidResignKey(_ notification: Notification) {
        Task { @MainActor in self.close() }
    }

    private func makePanel() -> NSPanel {
        let p = KeyPanel(contentRect: NSRect(x: 0, y: 0, width: 640, height: 420),
                         styleMask: [.titled, .fullSizeContentView], backing: .buffered, defer: false)
        p.titlebarAppearsTransparent = true
        p.titleVisibility = .hidden
        p.isMovableByWindowBackground = true
        p.level = .floating
        p.isFloatingPanel = true
        p.hidesOnDeactivate = true
        p.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        p.standardWindowButton(.closeButton)?.isHidden = true
        p.standardWindowButton(.miniaturizeButton)?.isHidden = true
        p.standardWindowButton(.zoomButton)?.isHidden = true
        p.delegate = self
        return p
    }
}

private final class KeyPanel: NSPanel {
    override var canBecomeKey: Bool { true }
    override func cancelOperation(_ sender: Any?) { orderOut(nil) }
}

struct PaletteCommand: Identifiable {
    let id: String
    let title: String
    var subtitle: String = ""
    var keywords: String = ""
    let symbol: String
    var tint: Color = .secondary
    /// Asks for a second Enter before running.
    var destructive = false
    /// Returns a message to show, or nil to close the palette.
    let run: @MainActor () async throws -> String?
}

private struct PaletteView: View {
    let api: GovernorAPI
    let store: Store
    let close: () -> Void
    @State private var query = ""
    @State private var commands: [PaletteCommand] = []
    @State private var selection = 0
    @State private var armed: String?
    @State private var message: String?
    @State private var loading = true
    @FocusState private var focused: Bool

    private var ranked: [PaletteCommand] {
        PaletteSearch.rank(commands.map { .init(title: $0.title, keywords: "\($0.subtitle) \($0.keywords)") }, query: query, limit: 40).map { commands[$0] }
    }

    var body: some View {
        let list = ranked
        VStack(spacing: 0) {
            HStack(spacing: 10) {
                Image(systemName: "bolt.fill").foregroundStyle(Theme.amber)
                TextField("Port, app, repo, tab… or an action", text: $query)
                    .textFieldStyle(.plain).font(.title3).focused($focused)
                    .onSubmit { runSelected(list) }
                if loading { ProgressView().controlSize(.small) }
            }
            .padding(14)
            Divider()
            if let message {
                Text(message).font(.callout).foregroundStyle(.secondary).padding(10).frame(maxWidth: .infinity, alignment: .leading)
                Divider()
            }
            ScrollViewReader { proxy in
                ScrollView {
                    VStack(spacing: 2) {
                        ForEach(Array(list.enumerated()), id: \.element.id) { i, c in
                            row(c, selected: i == selection).id(c.id)
                                .onTapGesture { selection = i; runSelected(list) }
                        }
                        if list.isEmpty && !loading {
                            Text("No match").foregroundStyle(.secondary).padding(20)
                        }
                    }
                    .padding(6)
                }
                .onChange(of: selection) { _, s in if s < list.count { proxy.scrollTo(list[s].id) } }
            }
            Divider()
            HStack(spacing: 14) {
                Text("↩ run").font(.caption2)
                Text("↑↓ choose").font(.caption2)
                Text("esc close").font(.caption2)
                Spacer()
                Text("⌃⌥G").font(.caption2.monospaced())
            }
            .foregroundStyle(.tertiary).padding(.horizontal, 14).padding(.vertical, 6)
        }
        .frame(width: 640, height: 420)
        .background(.regularMaterial)
        .onAppear { focused = true }
        .task { await load() }
        .onChange(of: query) { selection = 0; armed = nil }
        .onKeyPress(.downArrow) { selection = min(selection + 1, max(list.count - 1, 0)); return .handled }
        .onKeyPress(.upArrow) { selection = max(selection - 1, 0); return .handled }
        .onKeyPress(.escape) { close(); return .handled }
    }

    private func row(_ c: PaletteCommand, selected: Bool) -> some View {
        HStack(spacing: 10) {
            Image(systemName: c.symbol).foregroundStyle(c.tint).frame(width: 20)
            VStack(alignment: .leading, spacing: 1) {
                Text(armed == c.id ? "Press ↩ again: \(c.title)" : c.title)
                    .font(.callout.weight(selected ? .semibold : .regular))
                    .foregroundStyle(armed == c.id ? Theme.red : .primary).lineLimit(1)
                if !c.subtitle.isEmpty { Text(c.subtitle).font(.caption).foregroundStyle(.secondary).lineLimit(1) }
            }
            Spacer()
            if c.destructive { Image(systemName: "exclamationmark.triangle").font(.caption).foregroundStyle(Theme.amber.opacity(0.8)) }
        }
        .padding(.horizontal, 10).padding(.vertical, 6)
        .background(selected ? Color.accentColor.opacity(0.18) : .clear, in: RoundedRectangle(cornerRadius: 7))
        .contentShape(Rectangle())
    }

    private func runSelected(_ list: [PaletteCommand]) {
        guard selection < list.count else { return }
        let c = list[selection]
        if c.destructive && armed != c.id { armed = c.id; return }
        armed = nil
        Task {
            do {
                if let m = try await c.run() { message = m; await load() } else { close() }
            } catch {
                message = errorMessage(error)
            }
        }
    }

    private func load() async {
        loading = true
        defer { loading = false }
        async let servers = try? api.servers(fresh: false)
        async let workspaces = try? api.workspaces()
        async let apps = try? api.topApps()
        async let browsers = try? api.browsers()
        async let tests = try? api.tests()
        commands = PaletteCommands.build(api: api, store: store, servers: await servers?.servers ?? [], workspaces: await workspaces ?? [],
                                         apps: await apps ?? [], browsers: await browsers?.browsers ?? [], tests: await tests ?? [])
    }
}

@MainActor
enum PaletteCommands {
    static func build(api: GovernorAPI, store: Store, servers: [ServerEntry], workspaces: [Workspace], apps: [TopApp],
                      browsers: [BrowserInfo], tests: [TestRun]) -> [PaletteCommand] {
        var out: [PaletteCommand] = []

        if !tests.isEmpty {
            out.append(.init(id: "tests.stop", title: "Stop all tests (\(tests.count))", subtitle: tests.map(\.place).joined(separator: ", "),
                             keywords: "jest vitest kill", symbol: "testtube.2", tint: Theme.color(.tests)) {
                let n = try await api.stopAllTests(force: false).count
                return "Stopped \(n) test run\(n == 1 ? "" : "s")"
            })
        }
        if let q = store.queue {
            out.append(.init(id: "queue.toggle", title: q.paused ? "Resume queue" : "Pause queue", keywords: "heavy jobs",
                             symbol: q.paused ? "play.fill" : "pause.fill") {
                await store.togglePause(); return nil
            })
        }

        for s in servers where s.group != .system && !s.protected {
            let ports = s.ports.map { ":\($0)" }.joined(separator: " ")
            let words = "\(s.ports.map(String.init).joined(separator: " ")) \(s.repo ?? "") \(s.branch ?? "") \(s.worktree ?? "") \(s.group.title) port free"
            if let id = s.containerId {
                out.append(.init(id: "srv.stop.\(s.id)", title: "Stop container \(s.name) \(ports)", subtitle: s.place, keywords: words,
                                 symbol: "shippingbox.fill", tint: Theme.color(.docker)) {
                    try await api.containerAction(id, .stop); return "Stopped \(s.name)"
                })
                out.append(.init(id: "srv.restart.\(s.id)", title: "Restart container \(s.name) \(ports)", subtitle: s.place, keywords: words,
                                 symbol: "arrow.clockwise", tint: Theme.color(.docker)) {
                    try await api.containerAction(id, .restart); return "Restarted \(s.name)"
                })
            } else if let pid = s.pid {
                let confirm = s.group == .claude || s.group == .apps
                out.append(.init(id: "srv.stop.\(s.id)", title: "Stop \(s.name) \(ports)", subtitle: "\(s.place) · \(s.runsIn)", keywords: words,
                                 symbol: "stop.circle", tint: Theme.red, destructive: confirm) {
                    try await api.processAction(pid, .stop, expectArgs: s.detail); return "Stopped \(s.name) \(ports)"
                })
                if let t = s.reveal {
                    out.append(.init(id: "srv.show.\(s.id)", title: "Show \(s.name) \(ports)", subtitle: s.runsIn, keywords: words + " window terminal",
                                     symbol: "macwindow") { Revealer.reveal(t) })
                }
                if let port = s.ports.first, s.group == .dev || s.group == .tests {
                    out.append(.init(id: "srv.open.\(s.id)", title: "Open localhost:\(port)", subtitle: "\(s.name) · \(s.place)", keywords: words + " browser",
                                     symbol: "safari") { Revealer.openInBrowser(port: port); return nil })
                }
            }
        }

        for w in workspaces {
            let name = [w.title, w.worktree].compactMap { $0 }.joined(separator: " · ")
            let words = "\(w.branch ?? "") \(w.root) workspace repo"
            if let t = w.reveal {
                out.append(.init(id: "ws.show.\(w.root)", title: "Go to Claude in \(name)", subtitle: w.branch ?? "", keywords: words + " session window",
                                 symbol: "sparkles", tint: Theme.color(.claudeCLI)) { Revealer.reveal(t) })
            }
            if w.hasRunning {
                out.append(.init(id: "ws.stop.\(w.root)", title: "Stop everything in \(name)",
                                 subtitle: "\(w.servers.count) servers · \(w.containers.count) containers · \(w.tests.count) tests", keywords: words + " kill",
                                 symbol: "stop.fill", tint: Theme.red, destructive: true) {
                    let stopped = try await api.stopWorkspace(w.root, sessions: false)
                    return stopped.isEmpty ? "Nothing to stop" : "Stopped: \(stopped.joined(separator: ", "))"
                })
            }
        }

        for a in apps where !a.protected {
            out.append(.init(id: "app.quit.\(a.id)", title: "Quit \(a.name)", subtitle: "\(Format.gb(a.memoryMB)) · \(a.processCount) processes",
                             keywords: "app close", symbol: "xmark.app") { quit(a, force: false, api: api) })
            out.append(.init(id: "app.force.\(a.id)", title: "Force quit \(a.name)", subtitle: "\(Format.gb(a.memoryMB)) · unsaved changes are lost",
                             keywords: "app kill", symbol: "xmark.octagon.fill", tint: Theme.red, destructive: true) { quit(a, force: true, api: api) })
        }

        for b in browsers where b.connected {
            out.append(.init(id: "br.sleep.\(b.id)", title: "Sleep inactive \(b.name) tabs", subtitle: b.tabSummary, keywords: "browser memory",
                             symbol: "moon.zzz.fill", tint: Theme.color(.vscode)) {
                let n = try await api.sleepTabs(browser: b.id, site: nil); return "\(n) tabs going to sleep"
            })
            for site in b.sites {
                for tab in site.items {
                    out.append(.init(id: "tab.\(b.id).\(tab.id)", title: tab.title.isEmpty ? site.host : tab.title, subtitle: "\(b.name) · \(site.label)",
                                     keywords: "\(site.host) tab", symbol: "globe") {
                        _ = try await api.tabAction(browser: b.id, .focus, tabIds: [tab.id])
                        BrowserApp.activate(b.id)
                        return nil
                    })
                }
            }
        }

        out.append(.init(id: "disk.scan", title: "Scan disk", keywords: "storage node_modules cache", symbol: "internaldrive") {
            try await api.scanDisk(); return "Disk scan started — results in about a minute (Disk tab)"
        })
        out.append(.init(id: "window.open", title: "Open Governor window", keywords: "main dashboard", symbol: "macwindow.on.rectangle") {
            NSApp.activate()
            NSApp.windows.first { $0.title == "Resource Governor" }?.makeKeyAndOrderFront(nil)
            return nil
        })
        return out
    }

    private static func quit(_ a: TopApp, force: Bool, api: GovernorAPI) -> String? {
        let running = NSWorkspace.shared.runningApplications.filter { $0.bundleURL?.path == a.bundlePath }
        guard !running.isEmpty else {
            Task { try? await api.processAction(a.mainPid, force ? .kill : .stop, expectArgs: nil) }
            return "\(force ? "Killed" : "Stopped") \(a.name)"
        }
        let sent = running.map { force ? $0.forceTerminate() : $0.terminate() }.contains(true)
        return sent ? "\(force ? "Force quit" : "Asked to quit:") \(a.name)" : "\(a.name) refused to quit"
    }
}
