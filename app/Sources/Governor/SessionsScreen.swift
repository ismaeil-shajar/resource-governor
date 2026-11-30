import SwiftUI
import AppKit
import GovernorCore

struct SessionsData: Sendable {
    let sessions: [Session]
    /// Nil with a daemon older than the usage feature.
    let usage: UsageView?
    /// The apps the user picked (nil = not asked yet / older daemon).
    let selectedHosts: [String]?
}

struct SessionsScreen: View {
    let api: GovernorAPI
    @State private var loader: Loader<SessionsData>
    @State private var notice: String?
    @State private var pickApps = false

    init(api: GovernorAPI) {
        self.api = api
        _loader = State(initialValue: Loader(every: .seconds(5)) {
            async let s = api.sessions()
            async let h = try? api.hosts()
            let u = try? await api.claudeUsage()
            return SessionsData(sessions: try await s, usage: u, selectedHosts: await h?.selected)
        })
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                if let err = loader.error { Banner(text: err) }
                if let notice { Banner(text: notice, color: .secondary) }
                if let data = loader.value {
                    let sessions = data.sessions
                    UsageHeader(usage: data.usage)
                    HStack(spacing: 12) {
                        KPI(title: "Claude sessions", value: "\(sessions.count)")
                        KPI(title: "Total memory", value: Format.gb(sessions.reduce(0) { $0 + $1.totalMB }),
                            detail: "sessions + their MCP, jobs and tools")
                        KPI(title: "Idle > 30 min", value: "\(sessions.filter { ($0.idleSec ?? 0) > 1800 }.count)",
                            detail: "candidates to close")
                        KPI(title: "Subagents", value: "\(data.usage?.sessions.reduce(0) { $0 + $1.agents.count } ?? 0)",
                            detail: "running now")
                    }
                    ForEach(HostSections.build(sessions, selected: data.selectedHosts)) { section in
                        HostHeader(section: section, via: Array(Set(section.groups.flatMap { $0.sessions.flatMap { $0.via ?? [] } })).sorted())
                        ForEach(section.groups) { g in
                            Card(title: g.title, trailing: "\(g.sessions.count) · \(Format.gb(g.totalMB))") {
                                ForEach(g.sessions) { s in
                                    SessionRow(session: s, usage: data.usage?.forPid(s.pid)) { target in notice = Revealer.reveal(target) }
                                }
                            }
                        }
                    }
                    if sessions.isEmpty {
                        Text("No Claude Code sessions running. Start `claude` in any terminal or editor — Governor finds it on its own.")
                            .foregroundStyle(.secondary).frame(maxWidth: .infinity, minHeight: 60)
                    }
                } else if loader.error == nil {
                    ProgressView().frame(maxWidth: .infinity, minHeight: 200)
                }
            }
            .padding(20)
        }
        .navigationTitle("Sessions")
        .toolbar {
            Button { pickApps = true } label: { Label("Apps…", systemImage: "app.badge.checkmark") }
                .help("Choose the terminals and editors you run Claude Code in")
        }
        .sheet(isPresented: $pickApps) { HostsSetup(api: api) { pickApps = false; Task { await loader.reload() } } }
        .task { await loader.run() }
    }
}

/// Section title: the app's icon and name, sessions count, and what runs in between (tmux, Neovim…).
private struct HostHeader: View {
    let section: HostSection
    let via: [String]

    var body: some View {
        HStack(spacing: 8) {
            AppIcon(hostName: section.hostId == nil ? nil : section.name, size: 20)
            Text(section.name).font(.title3.weight(.semibold))
            Text("\(section.count) · \(Format.gb(section.totalMB))").font(.callout).foregroundStyle(.secondary)
            ForEach(via, id: \.self) { v in
                Text("via \(v)").font(.caption).padding(.horizontal, 6).padding(.vertical, 1).background(.quaternary, in: Capsule())
            }
        }
        .padding(.top, 4)
    }
}

/// The real app icon for a host (by bundle id), or a generic terminal symbol.
struct AppIcon: View {
    let hostName: String?
    var bundleID: String? = nil
    var size: CGFloat = 20

    var body: some View {
        if let id = bundleID ?? hostName.flatMap({ HostCatalog.byName[$0]?.bundleID }),
           let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: id) {
            Image(nsImage: NSWorkspace.shared.icon(forFile: url.path)).resizable().frame(width: size, height: size)
        } else {
            Image(systemName: "terminal").resizable().scaledToFit().frame(width: size * 0.8, height: size * 0.8)
                .foregroundStyle(.secondary).frame(width: size, height: size)
        }
    }
}

private struct SessionRow: View {
    let session: Session
    let usage: ClaudeSessionUsage?
    let reveal: (RevealTarget) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            mainLine
            if let sug = usage?.suggestion {
                Label(sug.text, systemImage: sug.level == .urgent ? "exclamationmark.octagon.fill" : "lightbulb.fill")
                    .font(.caption)
                    .foregroundStyle(sug.level == .urgent ? Theme.red : Theme.amber)
                    .padding(.leading, 62)
            }
        }
    }

    private var mainLine: some View {
        HStack(spacing: 10) {
            Text(verbatim: String(session.pid)).font(.caption.monospacedDigit()).foregroundStyle(.secondary).frame(width: 52, alignment: .leading)
            Text(session.cwd.map { ($0 as NSString).abbreviatingWithTildeInPath } ?? "—").font(.callout).lineLimit(1).truncationMode(.middle)
                .help(session.cwd ?? "")
                .frame(maxWidth: .infinity, alignment: .leading)
            if let b = session.branch {
                Label(b, systemImage: "arrow.triangle.branch").font(.caption).foregroundStyle(Theme.green).lineLimit(1)
                    .frame(maxWidth: 160, alignment: .leading).help("Git branch")
            }
            MiniBar(parts: [(session.selfMB, Theme.color(.claudeCLI)), (session.mcpMB, Theme.color(.mcp)),
                            (session.jobsMB, Theme.color(.tests)), (session.otherMB, Theme.color(.other))],
                    total: session.totalMB, scale: 2048)
                .frame(width: 120)
                .help("self \(Format.mb(session.selfMB)) · MCP \(Format.mb(session.mcpMB)) · jobs \(Format.mb(session.jobsMB)) · other \(Format.mb(session.otherMB))")
            Text(Format.gb(session.totalMB)).font(.caption.monospacedDigit()).frame(width: 44, alignment: .trailing)
            ContextGauge(pct: usage?.contextPct).frame(width: 74)
            agents.frame(width: 34, alignment: .trailing)
            Text(usage?.costUsd.map { String(format: "$%.2f", $0) } ?? "").font(.caption.monospacedDigit())
                .foregroundStyle(.secondary).frame(width: 48, alignment: .trailing)
                .help("Session cost estimate at list prices (from Claude Code)")
            idle.frame(width: 70, alignment: .trailing)
            Button { if let t = session.reveal { reveal(t) } } label: { Image(systemName: "macwindow") }
                .buttonStyle(.borderless).controlSize(.small)
                .disabled(session.reveal == nil)
                .help(session.reveal == nil ? "Window not known" : "Show the window this session runs in")
        }
        .padding(.vertical, 4)
    }

    @ViewBuilder private var agents: some View {
        let n = usage?.agents.count ?? 0
        if n > 0 {
            Label("\(n)", systemImage: "person.2.fill").font(.caption.monospacedDigit()).foregroundStyle(Theme.color(.claudeCLI))
                .help(usage!.agents.map(\.type).joined(separator: ", "))
        } else {
            Text("")
        }
    }

    @ViewBuilder private var idle: some View {
        if let sec = session.idleSec {
            if sec < 60 { Text("active").font(.caption).foregroundStyle(Theme.green) }
            else { Text("idle \(Format.duration(sec))").font(.caption).foregroundStyle(sec > 1800 ? Theme.amber : .secondary) }
        } else {
            Text("—").font(.caption).foregroundStyle(.tertiary)
        }
    }
}

struct MiniBar: View {
    let parts: [(Double, Color)]
    let total: Double
    /// Full width = this many MB, so bars compare across rows (a 0.3G session isn't drawn as full).
    var scale: Double = 0

    var body: some View {
        GeometryReader { geo in
            HStack(spacing: 1) {
                ForEach(parts.indices, id: \.self) { i in
                    if parts[i].0 > 0 {
                        Rectangle().fill(parts[i].1)
                            .frame(width: max(geo.size.width * parts[i].0 / max(total, scale, 1) - 1, 1))
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.primary.opacity(0.08))
        }
        .frame(height: 6)
        .clipShape(Capsule())
    }
}

/// Context window fill: green < 70 %, amber < 85 %, red above (time to /compact).
struct ContextGauge: View {
    let pct: Double?

    var body: some View {
        if let pct {
            HStack(spacing: 4) {
                Gauge(value: min(pct, 100), in: 0...100) { EmptyView() }
                    .gaugeStyle(.accessoryLinearCapacity).tint(color(pct)).frame(width: 36)
                Text("\(Int(pct))%").font(.caption.monospacedDigit()).foregroundStyle(color(pct))
            }
            .help("Context window \(Int(pct))% full")
        } else {
            Text("ctx —").font(.caption).foregroundStyle(.tertiary).help("No status-line report yet for this session")
        }
    }

    private func color(_ p: Double) -> Color { p >= 85 ? Theme.red : p >= 70 ? Theme.amber : Theme.green }
}

/// 5-hour and weekly plan limits, account suggestions, or how to turn reporting on.
struct UsageHeader: View {
    let usage: UsageView?

    var body: some View {
        if let u = usage, u.isReporting {
            HStack(spacing: 12) {
                LimitCard(title: "5-hour limit", window: u.limits.fiveHour)
                LimitCard(title: "Weekly limit", window: u.limits.sevenDay)
            }
            ForEach(u.suggestions, id: \.self) { s in
                Banner(text: s.text, color: s.level == .urgent ? Theme.red : Theme.amber)
            }
        } else {
            Banner(text: "Limits, context % and subagents need reporting: run `gov claude-setup` and install the updated governor plugin, then start a new Claude session.",
                   color: .secondary)
        }
    }
}

private struct LimitCard: View {
    let title: String
    let window: RateWindow?

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title).font(.caption).foregroundStyle(.secondary)
            if let w = window {
                HStack(alignment: .firstTextBaseline) {
                    Text("\(Int(w.usedPct))%").font(.title2.weight(.semibold).monospacedDigit()).foregroundStyle(color(w.usedPct))
                    Spacer()
                    if let r = w.resetText() { Text(r).font(.caption).foregroundStyle(.secondary) }
                }
                ProgressView(value: min(w.usedPct, 100), total: 100).tint(color(w.usedPct))
            } else {
                Text("—").font(.title2).foregroundStyle(.tertiary)
                Text("Pro/Max only, after the first reply").font(.caption2).foregroundStyle(.tertiary)
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(.quaternary.opacity(0.5), in: RoundedRectangle(cornerRadius: 10))
    }

    private func color(_ p: Double) -> Color { p >= 95 ? Theme.red : p >= 80 ? Theme.amber : Theme.green }
}
