import SwiftUI
import GovernorCore

/// Everything listening on a port — dev servers, test containers, Docker, apps — grouped, with the repo, branch
/// and window each runs in, and Stop / Force kill / Suspend / Restart / Reveal.
struct ServersScreen: View {
    let api: GovernorAPI
    @State private var loader: Loader<ServersView>
    @State private var query = ""
    @State private var expanded: Set<ServerGroup> = Set(ServerGroup.allCases.filter { !$0.collapsedByDefault })
    @State private var pending: PendingAction?
    @State private var confirmCleanup = false
    @State private var notice: String?

    init(api: GovernorAPI) {
        self.api = api
        _loader = State(initialValue: Loader(every: .seconds(5)) { try await api.servers(fresh: false) })
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                if let err = loader.error { Banner(text: err) }
                if let notice { Banner(text: notice, color: .secondary) }
                if let view = loader.value {
                    content(view)
                } else if loader.error == nil {
                    ProgressView().frame(maxWidth: .infinity, minHeight: 200)
                }
            }
            .padding(20)
        }
        .navigationTitle("Servers")
        .searchable(text: $query, prompt: "Port, name, repo or branch")
        .toolbar {
            Button { Task { await loader.perform { _ = try await api.servers(fresh: true) } } } label: {
                Label("Rescan", systemImage: "arrow.clockwise")
            }
            .help("Scan ports and containers now")
        }
        .task { await loader.run() }
        .confirmationDialog(pending?.title ?? "", isPresented: Binding(get: { pending != nil }, set: { if !$0 { pending = nil } }),
                            presenting: pending) { p in
            Button(p.buttonTitle, role: .destructive) { run(p) }
        } message: { p in Text(p.message) }
        .confirmationDialog("Clean up \(orphans.count) abandoned servers?", isPresented: $confirmCleanup) {
            Button("Stop them all", role: .destructive) { cleanUp() }
        } message: {
            Text(orphans.map { "\($0.name) — \($0.orphan ?? "")" }.joined(separator: "\n"))
        }
    }

    private var orphans: [ServerEntry] { ServerSections.orphans(loader.value?.servers ?? []) }

    @ViewBuilder private func content(_ view: ServersView) -> some View {
        let all = view.servers
        HStack(spacing: 12) {
            KPI(title: "Dev servers", value: "\(all.filter { $0.group == .dev || $0.group == .tests }.count)",
                detail: "\(all.filter { ($0.group == .dev || $0.group == .tests) && $0.background }.count) in background")
            KPI(title: "Containers", value: "\(all.filter(\.isContainer).count)",
                detail: view.docker ? "\(all.filter { $0.group == .testContainers }.count) from tests" : "docker CLI not found")
            KPI(title: "Listening", value: "\(all.reduce(0) { $0 + $1.ports.count })", detail: "ports")
            KPI(title: "Abandoned", value: "\(orphans.count)", detail: orphans.isEmpty ? "none" : "folder gone, detached or leftover")
        }
        if !orphans.isEmpty {
            HStack {
                Label("\(orphans.count) look abandoned: \(orphans.prefix(3).map(\.name).joined(separator: ", "))\(orphans.count > 3 ? "…" : "")",
                      systemImage: "exclamationmark.triangle.fill").foregroundStyle(Theme.amber)
                Spacer()
                Button("Clean up…") { confirmCleanup = true }
            }
            .padding(10)
            .background(Theme.amber.opacity(0.12), in: RoundedRectangle(cornerRadius: 10))
        }
        ForEach(ServerSections.build(all, query: query)) { section in
            let open = !query.isEmpty || expanded.contains(section.group)
            Card(title: section.group.title,
                 trailing: "\(section.servers.count)\(section.memoryMB > 0 ? " · \(Format.gb(section.memoryMB))" : "")") {
                if open {
                    ForEach(section.servers) { s in
                        ServerRow(server: s, act: { pending = $0 }, direct: run, reveal: reveal)
                        if s.id != section.servers.last?.id { Divider() }
                    }
                }
                Button(open ? "Hide" : "Show \(section.servers.count)") {
                    if expanded.contains(section.group) { expanded.remove(section.group) } else { expanded.insert(section.group) }
                }
                .buttonStyle(.link).font(.caption)
                .opacity(query.isEmpty ? 1 : 0)
            }
        }
    }

    private func reveal(_ s: ServerEntry) {
        guard let target = s.reveal else { return }
        notice = Revealer.reveal(target)
    }

    private func run(_ p: PendingAction) {
        let api = api
        Task {
            await loader.perform {
                switch p.target {
                case .process(let pid, let args, let action): try await api.processAction(pid, action, expectArgs: args)
                case .container(let id, let action): try await api.containerAction(id, action)
                }
                try? await Task.sleep(for: .milliseconds(600))   // let the daemon rescan
            }
        }
    }

    private func cleanUp() {
        for s in orphans {
            if let id = s.containerId { run(PendingAction(server: s, target: .container(id, .stop))) }
            else if let pid = s.pid, !s.protected { run(PendingAction(server: s, target: .process(pid, s.detail, .stop))) }
        }
    }
}

struct PendingAction: Identifiable {
    enum Target { case process(Int, String, ProcessAction), container(String, ContainerAction) }
    let server: ServerEntry
    let target: Target
    var id: String { server.id }

    var buttonTitle: String {
        switch target {
        case .process(_, _, .kill): "Force kill"
        case .process(_, _, .stop): "Stop"
        case .process(_, _, let a): a.rawValue.capitalized
        case .container(_, .remove): "Remove container"
        case .container(_, let a): a.rawValue.capitalized
        }
    }

    var title: String { "\(buttonTitle) \(server.name)?" }

    var message: String {
        let ports = server.ports.isEmpty ? "" : " (port \(server.ports.map(String.init).joined(separator: ", ")))"
        switch target {
        case .process(_, _, .kill): return "Sends SIGKILL to \(server.name)\(ports) and its child processes. Unsaved work in them is lost."
        case .process: return "Stops \(server.name)\(ports) and its child processes."
        case .container(_, .remove): return "Stops and deletes the container \(server.name)\(ports). Data not in a volume is lost."
        case .container: return "\(server.name)\(ports)"
        }
    }
}

private struct ServerRow: View {
    let server: ServerEntry
    /// Asks for confirmation first.
    let act: (PendingAction) -> Void
    /// Runs right away (Stop, Suspend, Resume, Restart).
    let direct: (PendingAction) -> Void
    let reveal: (ServerEntry) -> Void

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Text(server.ports.map(String.init).joined(separator: "\n"))
                .font(.callout.monospacedDigit().weight(.semibold))
                .frame(width: 56, alignment: .leading)
                .help(server.localOnly ? "Only reachable from this Mac" : "Reachable from the network")
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(server.name).font(.callout.weight(.medium)).lineLimit(1)
                    if server.suspended { Pill(kind: .waiting, text: "suspended") }
                    if let o = server.orphan { Pill(kind: .danger, text: "abandoned").help(o) }
                    if !server.localOnly && !server.ports.isEmpty { Image(systemName: "network").font(.caption2).foregroundStyle(.secondary).help("Listening on all interfaces") }
                }
                PlaceLine(server: server)
                Text(server.detail).font(.caption2.monospaced()).foregroundStyle(.tertiary).lineLimit(1).truncationMode(.middle)
            }
            Spacer(minLength: 8)
            VStack(alignment: .trailing, spacing: 2) {
                Text(server.runsIn).font(.caption).foregroundStyle(.secondary)
                Text(stats).font(.caption2.monospacedDigit()).foregroundStyle(.tertiary)
            }
            actions
        }
        .padding(.vertical, 5)
        .help(server.cwd ?? server.detail)
    }

    private var stats: String {
        var parts: [String] = []
        if server.memoryMB > 0 { parts.append(Format.mb(server.memoryMB)) }
        if server.cpu >= 1 { parts.append("\(Int(server.cpu))% CPU") }
        if let up = server.uptimeSec { parts.append("up \(Format.duration(Double(up)))") }
        if let c = server.claudePid { parts.append("claude \(c)") }
        return parts.joined(separator: " · ")
    }

    @ViewBuilder private var actions: some View {
        HStack(spacing: 4) {
            if server.reveal != nil {
                Button { reveal(server) } label: { Image(systemName: "macwindow") }.help("Show the window it runs in")
            }
            if let port = server.ports.first, server.group == .dev || server.group == .tests {
                Button { Revealer.openInBrowser(port: port) } label: { Image(systemName: "safari") }.help("Open http://localhost:\(port)")
            }
            if server.protected {
                Image(systemName: "lock.fill").foregroundStyle(.tertiary).help("System process — Governor won't signal it")
            } else if let id = server.containerId {
                Menu {
                    Button("Stop") { direct(.init(server: server, target: .container(id, .stop))) }
                    Button("Restart") { direct(.init(server: server, target: .container(id, .restart))) }
                    Divider()
                    Button("Kill", role: .destructive) { act(.init(server: server, target: .container(id, .kill))) }
                    Button("Remove", role: .destructive) { act(.init(server: server, target: .container(id, .remove))) }
                } label: { Image(systemName: "ellipsis.circle") }
                .menuStyle(.borderlessButton).fixedSize()
            } else if let pid = server.pid {
                let p = { (a: ProcessAction) in PendingAction(server: server, target: .process(pid, server.detail, a)) }
                Button { needsConfirm ? act(p(.stop)) : direct(p(.stop)) } label: { Image(systemName: "stop.circle") }
                    .help("Stop (SIGTERM to it and its children)")
                Menu {
                    if server.suspended { Button("Resume") { direct(p(.resume)) } }
                    else { Button("Suspend (frees CPU, keeps state)") { direct(p(.suspend)) } }
                    Divider()
                    Button("Force kill", role: .destructive) { act(p(.kill)) }
                } label: { Image(systemName: "ellipsis.circle") }
                .menuStyle(.borderlessButton).fixedSize()
            }
        }
        .buttonStyle(.borderless).controlSize(.small)
    }

    /// Stopping a Claude session or an app loses more than a dev server does.
    private var needsConfirm: Bool { server.group == .claude || server.group == .apps || server.group == .system }
}

/// Repo / worktree / branch / project, each with its own icon so they read at a glance.
struct PlaceLine: View {
    let server: ServerEntry

    var body: some View {
        HStack(spacing: 10) {
            if let folder = server.folderName { chip("folder.fill", folder, .secondary, help: server.cwd ?? folder) }
            if let wt = server.worktreeName { chip("square.stack.3d.up.fill", wt, Theme.color(.orca), help: "Orca worktree") }
            if let b = server.branch { chip("arrow.triangle.branch", b, Theme.green, help: "Git branch") }
            if let p = server.project, server.repo != p { chip("shippingbox.fill", p, Theme.color(.docker), help: server.isContainer ? "Compose / Testcontainers project" : "Project") }
            if server.folderName == nil && server.branch == nil && server.project == nil { Text("—").foregroundStyle(.tertiary) }
        }
        .font(.caption)
        .lineLimit(1)
    }

    private func chip(_ symbol: String, _ text: String, _ tint: Color, help: String) -> some View {
        Label { Text(text).foregroundStyle(.secondary) } icon: { Image(systemName: symbol).foregroundStyle(tint) }
            .labelStyle(.titleAndIcon)
            .help(help)
    }
}
