import SwiftUI
import GovernorCore

struct MenuBarLabel: View {
    let store: Store
    @Environment(\.openWindow) private var openWindow
    @State private var didHandleLaunch = false

    var body: some View {
        label.task {
            // `open Governor.app --args --show-window` opens the main window at launch.
            guard !didHandleLaunch else { return }
            didHandleLaunch = true
            if CommandLine.arguments.contains("--show-window") || ScreenCapture.outputDir != nil
                || (ServiceInstaller.bundledRoot != nil && !ServiceInstaller.isInstalled) { openWindow(id: "main") }
        }
    }

    @ViewBuilder private var label: some View {
        // macOS shows one icon + one line of text here, so the DeskBridge state is part of the text.
        let bridge = BridgeIndicator.of(features: store.features, bridge: store.bridge)
            .menuSuffix(paused: store.bridge?.paused ?? false)
        if store.state == .online, let s = store.snapshot {
            HStack(spacing: 3) {
                Image(systemName: "memorychip")
                Text("\(Format.usedPercent(s))%\(bridge)").monospacedDigit()
                    .foregroundStyle(s.pressure == .normal ? Color.primary : Theme.color(s.pressure))
            }
        } else {
            HStack(spacing: 3) {
                Image(systemName: "memorychip.fill").symbolRenderingMode(.hierarchical)
                Text("—\(bridge)")
            }
        }
    }
}

struct MenuBarPopover: View {
    let store: Store
    @Environment(\.openWindow) private var openWindow
    @State private var tests: Loader<[TestRun]>
    @State private var sessions: Loader<[Session]>
    @State private var browsers: Loader<BrowsersView>
    @State private var usage: Loader<UsageView>
    @State private var note: String?

    init(store: Store) {
        self.store = store
        let api = store.api
        // Polled only while the popover is open.
        _tests = State(initialValue: Loader(every: .seconds(3)) { try await api.tests() })
        _sessions = State(initialValue: Loader(every: .seconds(10)) { try await api.sessions() })
        _browsers = State(initialValue: Loader(every: .seconds(5)) { try await api.browsers() })
        _usage = State(initialValue: Loader(every: .seconds(15)) { try await api.claudeUsage() })
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 9) {
            memory
            if let msg = connectionMessage(store.state) {
                Label(msg, systemImage: store.state == .authError ? "lock.trianglebadge.exclamationmark" : "bolt.horizontal.circle")
                    .font(.callout).foregroundStyle(.secondary)
            }
            if let note { Text(note).font(.caption).foregroundStyle(Theme.green).lineLimit(2) }
            if store.features?.deskbridge == true, let b = store.bridge { Divider(); deskbridge(b) }
            Divider(); work
            if store.features?.browserTabs != false, let v = browsers.value, !v.browsers.isEmpty { Divider(); browserBlock(v) }
            if let e = store.engines { Divider(); containers(e) }
            Divider()
            HStack {
                Button("Open window") { openWindow(id: "main"); NSApp.activate() }.keyboardShortcut("o")
                Spacer()
                Button("Quit") { NSApp.terminate(nil) }.keyboardShortcut("q")
            }
            .controlSize(.small)
        }
        .padding(14)
        .frame(width: 330)
        .task { await tests.run() }
        .task { await sessions.run() }
        .task { await usage.run() }
        .task { await browsers.run() }
    }

    // MARK: blocks

    @ViewBuilder private var memory: some View {
        HStack {
            Text("Memory").font(.headline)
            Spacer()
            if let s = store.snapshot, store.state == .online {
                pill(Theme.label(s.pressure), Theme.color(s.pressure))
            }
        }
        if let s = store.snapshot {
            FamilyBar(families: s.families.filter { $0.footprintMB > 0 }, compact: true)
            HStack {
                Text("\(Format.gb(s.usedMB)) of \(Format.gb(s.totalRamMB))")
                Text("· swap \(Format.gb(s.swapUsedMB))").foregroundStyle(s.swapUsedMB > 1024 ? Theme.amber : .secondary)
                Spacer()
                if let top = s.families.first(where: { $0.family != .macos && $0.family != .other }) {
                    Text("top: \(Theme.label(top.family)) \(Format.gb(top.footprintMB))").foregroundStyle(.secondary)
                }
            }
            .font(.caption).monospacedDigit()
        }
    }

    private func deskbridge(_ b: BridgeStatus) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            section("DeskBridge") {
                Text(b.connected ? "● connected" : "● not connected").foregroundStyle(b.connected ? Theme.green : Theme.red)
            }
            HStack {
                Text(b.host.isEmpty ? "Not set up" : b.host).font(.caption)
                Spacer()
                pill(b.paused ? "clipboard paused" : "clipboard syncing", b.paused ? Theme.amber : Theme.green)
            }
            HStack {
                Text(verbatim: "VPN proxy 127.0.0.1:\(b.socksPort)")
                Spacer()
                if let since = b.connectedFor() { Text(since) } else if !b.error.isEmpty { Text(b.error).lineLimit(1) }
            }
            .font(.caption2).foregroundStyle(.secondary)
            FlowButtons {
                Button(b.paused ? "▶ Resume clipboard" : "⏸ Pause clipboard") { bridge("toggle-pause") }
                Button("↗ Open link") { bridge("send-url") }
                Button("VS Code") { bridge("code") }
                Button("Terminal") { bridge("terminal") }
                Button("Files") { bridge("files") }
                Button("VPN browser") { bridge("browser") }
            }
        }
    }

    private var work: some View {
        VStack(alignment: .leading, spacing: 5) {
            section("Work") {
                if let q = store.queue { Text(q.paused ? "queue paused" : "queue open").foregroundStyle(q.paused ? Theme.amber : Theme.green) }
            }
            let runs = tests.value ?? []
            let sess = sessions.value ?? []
            let idle = sess.filter { ($0.idleSec ?? 0) > 1800 }.count
            Grid(alignment: .leading, horizontalSpacing: 18, verticalSpacing: 3) {
                GridRow {
                    kv("Tests running", "\(runs.count)")
                    kv("Waiting", "\(store.queue?.waiting.count ?? 0)", color: (store.queue?.waiting.isEmpty ?? true) ? nil : Theme.amber)
                }
                GridRow {
                    kv("Claude sessions", "\(store.snapshot?.claudeSessions ?? sess.count)")
                    kv("idle > 30 min", "\(idle)", color: idle > 0 ? Theme.amber : nil)
                }
                if let u = usage.value, u.isReporting {
                    GridRow {
                        kv("5-hour limit", u.limits.fiveHour.map { "\(Int($0.usedPct))%" } ?? "—", color: limitColor(u.limits.fiveHour))
                        kv("Weekly", u.limits.sevenDay.map { "\(Int($0.usedPct))%" } ?? "—", color: limitColor(u.limits.sevenDay))
                    }
                    let compact = u.sessions.filter { ($0.contextPct ?? 0) >= 70 }.count
                    GridRow {
                        kv("Subagents", "\(u.sessions.reduce(0) { $0 + $1.agents.count })")
                        kv("need /compact", "\(compact)", color: compact > 0 ? Theme.amber : nil)
                    }
                }
            }
            .font(.caption)
            if let r = runs.first {
                Text("▶ \(commandOf(r)) · \(r.place) · \(Format.gb(r.memoryMB))")
                    .font(.caption2).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle)
            }
            FlowButtons {
                if let q = store.queue {
                    Button(q.paused ? "Resume queue" : "Pause queue") { Task { await store.togglePause() } }
                }
                if !runs.isEmpty {
                    Button("■ Stop all tests", role: .destructive) {
                        Task { await tests.perform { _ = try await store.api.stopAllTests(force: false) } }
                    }
                }
            }
        }
    }

    private func browserBlock(_ v: BrowsersView) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            section("Browsers") { Text("tabs auto-sleep \(v.settings.autoSleepMinutes) min") }
            ForEach(v.browsers) { b in
                HStack(spacing: 6) {
                    Circle().fill(Theme.color(.browsers)).frame(width: 7, height: 7)
                    Text(b.name)
                    Spacer()
                    if b.connected {
                        Text("\(b.tabs) tabs").foregroundStyle(.secondary)
                        pill("\(b.awake) awake", Theme.amber)
                        pill("\(b.asleep) asleep", Color(hex: 0x9db4ff))
                    } else {
                        Text("\(Format.gb(b.memoryMB)) · add-on not connected").foregroundStyle(.secondary)
                    }
                }
                .font(.caption)
            }
            if v.browsers.contains(where: { $0.connected && $0.awake > 1 }) {
                FlowButtons {
                    Button("💤 Sleep inactive tabs") {
                        Task {
                            await browsers.perform {
                                for b in v.browsers where b.connected { _ = try await store.api.sleepTabs(browser: b.id, site: nil) }
                            }
                            note = "Inactive tabs going to sleep"
                        }
                    }
                }
            }
        }
    }

    private func containers(_ e: EngineStatus) -> some View {
        let shown = e.visible(kiri: store.features?.kiri ?? false).filter(\.running)
        return HStack(spacing: 6) {
            Circle().fill(Theme.color(.docker)).frame(width: 7, height: 7)
            if shown.isEmpty {
                Text("No container engine running").foregroundStyle(.secondary)
            } else {
                Text(shown.map { "\($0.name) · \(Format.gb($0.footprintMB))" }.joined(separator: "  ·  "))
            }
            Spacer()
            Text("Testcontainers → \(e.testcontainersEngine == .kiri ? "Kiri" : "Docker")").font(.caption2).foregroundStyle(.secondary)
        }
        .font(.caption)
    }

    // MARK: helpers

    private func bridge(_ action: String) {
        Task { note = await store.bridgeAction(action) }
    }

    private func commandOf(_ r: TestRun) -> String {
        // "/bin/sh …/pnpm test:e2e x" → "pnpm test:e2e"
        let words = r.command.split(separator: " ").map(String.init)
        if let i = words.firstIndex(where: { $0.hasSuffix("pnpm") || $0.hasSuffix("npm") || $0 == "npx" || $0.hasSuffix("jest") || $0.hasSuffix("vitest") }) {
            return ([URL(fileURLWithPath: words[i]).lastPathComponent] + words[(i + 1)...].prefix(1)).joined(separator: " ")
        }
        return Format.processName(r.command)
    }

    private func section<Trailing: View>(_ title: String, @ViewBuilder trailing: () -> Trailing) -> some View {
        HStack {
            Text(title.uppercased()).font(.caption2.weight(.semibold)).foregroundStyle(.secondary).tracking(0.6)
            Spacer()
            trailing().font(.caption2)
        }
    }

    private func limitColor(_ w: RateWindow?) -> Color? {
        guard let p = w?.usedPct else { return nil }
        return p >= 95 ? Theme.red : p >= 80 ? Theme.amber : nil
    }

    private func kv(_ k: String, _ v: String, color: Color? = nil) -> some View {
        HStack {
            Text(k)
            Spacer(minLength: 8)
            Text(v).bold().monospacedDigit().foregroundStyle(color ?? .primary)
        }
    }

    private func pill(_ text: String, _ color: Color) -> some View {
        Text(text).font(.caption2.weight(.semibold))
            .padding(.horizontal, 6).padding(.vertical, 1)
            .background(color.opacity(0.2), in: Capsule()).foregroundStyle(color)
    }
}

/// Small buttons that wrap onto a second line when they don't fit.
struct FlowButtons<Content: View>: View {
    @ViewBuilder let content: Content

    var body: some View {
        WrapLayout(spacing: 5) { content }
            .buttonStyle(.bordered).controlSize(.small)
    }
}

/// Left-to-right layout that wraps to new lines.
struct WrapLayout: Layout {
    var spacing: CGFloat = 5

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? 330
        var x: CGFloat = 0, y: CGFloat = 0, row: CGFloat = 0
        for s in subviews {
            let size = s.sizeThatFits(.unspecified)
            if x > 0 && x + size.width > width { x = 0; y += row + spacing; row = 0 }
            x += size.width + spacing
            row = max(row, size.height)
        }
        return CGSize(width: width, height: y + row)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var x = bounds.minX, y = bounds.minY, row: CGFloat = 0
        for s in subviews {
            let size = s.sizeThatFits(.unspecified)
            if x > bounds.minX && x + size.width > bounds.maxX { x = bounds.minX; y += row + spacing; row = 0 }
            s.place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(size))
            x += size.width + spacing
            row = max(row, size.height)
        }
    }
}
