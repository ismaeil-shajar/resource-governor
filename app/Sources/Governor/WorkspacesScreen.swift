import SwiftUI
import AppKit
import GovernorCore

/// One card per repo worktree: its Claude sessions, servers, containers and tests, with memory, disk and spend —
/// and "Stop everything here".
struct WorkspacesScreen: View {
    let api: GovernorAPI
    @State private var loader: Loader<[Workspace]>
    @State private var query = ""
    @State private var confirm: Workspace?
    @State private var alsoSessions = false
    @State private var notice: String?

    init(api: GovernorAPI) {
        self.api = api
        _loader = State(initialValue: Loader(every: .seconds(5)) { try await api.workspaces() })
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                if let err = loader.error { Banner(text: err) }
                if let notice { Banner(text: notice, color: .secondary) }
                if let all = loader.value {
                    let q = query.lowercased()
                    let list = q.isEmpty ? all : all.filter {
                        [$0.repo, $0.branch, $0.worktree, $0.root].contains { $0?.lowercased().contains(q) ?? false }
                    }
                    HStack(spacing: 12) {
                        KPI(title: "Workspaces", value: "\(all.count)", detail: "\(all.filter(\.hasRunning).count) with servers or tests")
                        KPI(title: "Memory", value: Format.gb(all.reduce(0) { $0 + $1.memoryMB }), detail: "sessions, servers, tests")
                        KPI(title: "Claude spend", value: String(format: "$%.0f", all.reduce(0) { $0 + $1.costUsd }), detail: "running sessions")
                        KPI(title: "Dependencies on disk", value: Format.gb(all.reduce(0) { $0 + $1.diskMB }), detail: "node_modules, venvs…")
                    }
                    if list.isEmpty { Text("Nothing running in any repo").foregroundStyle(.secondary).frame(maxWidth: .infinity, minHeight: 60) }
                    ForEach(list) { w in
                        WorkspaceCard(workspace: w, reveal: { t in notice = Revealer.reveal(t) }, stop: { alsoSessions = false; confirm = w })
                    }
                } else if loader.error == nil {
                    ProgressView().frame(maxWidth: .infinity, minHeight: 200)
                }
            }
            .padding(20)
        }
        .navigationTitle("Workspaces")
        .searchable(text: $query, prompt: "Repo, branch or worktree")
        .task { await loader.run() }
        .sheet(item: $confirm) { w in
            StopSheet(workspace: w, alsoSessions: $alsoSessions,
                      cancel: { confirm = nil },
                      stop: { confirm = nil; stop(w) })
        }
    }

    private func stop(_ w: Workspace) {
        let api = api, sessions = alsoSessions
        Task {
            do {
                let stopped = try await api.stopWorkspace(w.root, sessions: sessions)
                notice = stopped.isEmpty ? "Nothing was stopped in \(w.title)" : "Stopped in \(w.title): \(stopped.joined(separator: ", "))"
            } catch {
                notice = errorMessage(error)
            }
            try? await Task.sleep(for: .seconds(1))
            await loader.reload()
        }
    }
}

private struct StopSheet: View {
    let workspace: Workspace
    @Binding var alsoSessions: Bool
    let cancel: () -> Void
    let stop: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Stop everything in \(workspace.title)?").font(.headline)
            VStack(alignment: .leading, spacing: 4) {
                ForEach(workspace.tests) { Label($0.command, systemImage: "testtube.2").lineLimit(1) }
                ForEach(workspace.servers) { s in Label("\(s.name) \(s.ports.map(String.init).joined(separator: ","))", systemImage: "network") }
                ForEach(workspace.containers) { Label("\($0.name) (container)", systemImage: "shippingbox.fill") }
            }
            .font(.callout)
            if !workspace.sessions.isEmpty {
                Toggle("Also stop its \(workspace.sessions.count) Claude session\(workspace.sessions.count == 1 ? "" : "s")", isOn: $alsoSessions)
            }
            Text("Servers and tests get SIGTERM (they can clean up); containers get docker stop.").font(.caption).foregroundStyle(.secondary)
            HStack {
                Spacer()
                Button("Cancel", action: cancel).keyboardShortcut(.cancelAction)
                Button("Stop", role: .destructive, action: stop).keyboardShortcut(.defaultAction)
            }
        }
        .padding(20)
        .frame(width: 440)
    }
}

private struct WorkspaceCard: View {
    let workspace: Workspace
    let reveal: (RevealTarget) -> Void
    let stop: () -> Void

    var body: some View {
        let w = workspace
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 10) {
                Label(w.title, systemImage: "folder.fill").font(.headline).labelStyle(.titleAndIcon)
                if let wt = w.worktree {
                    Label(wt, systemImage: "square.stack.3d.up.fill").font(.callout).foregroundStyle(Theme.color(.orca))
                }
                if let b = w.branch {
                    Label(b, systemImage: "arrow.triangle.branch").font(.callout).foregroundStyle(Theme.green)
                }
                Spacer()
                Text(Format.gb(w.memoryMB)).font(.callout.monospacedDigit().weight(.semibold)).help("Memory now")
                if w.diskMB > 0 { Label(Format.gb(w.diskMB), systemImage: "internaldrive").font(.caption).foregroundStyle(.secondary).help("Dependencies / build folders on disk") }
                if w.costUsd > 0 { Text(String(format: "$%.2f", w.costUsd)).font(.caption.monospacedDigit()).foregroundStyle(.secondary).help("Claude spend of its running sessions") }
            }
            HStack(spacing: 14) {
                if !w.sessions.isEmpty {
                    chip("sparkles", "\(w.sessions.count) Claude", Theme.color(.claudeCLI))
                    if let ctx = w.maxContextPct {
                        chip("gauge.with.dots.needle.33percent", "ctx \(Int(ctx))%", ctx >= 85 ? Theme.red : ctx >= 70 ? Theme.amber : .secondary)
                    }
                    if w.agents > 0 { chip("person.2.fill", "\(w.agents) agents", Theme.color(.claudeCLI)) }
                }
                if !w.ports.isEmpty { chip("network", w.ports.map(String.init).joined(separator: ", "), Theme.color(.vscode)) }
                if !w.containers.isEmpty { chip("shippingbox.fill", "\(w.containers.count) container\(w.containers.count == 1 ? "" : "s")", Theme.color(.docker)) }
                if !w.tests.isEmpty { chip("testtube.2", "\(w.tests.count) test run\(w.tests.count == 1 ? "" : "s")", Theme.color(.tests)) }
                if (w.servers + w.containers).contains(where: { $0.orphan != nil }) { chip("exclamationmark.triangle.fill", "abandoned", Theme.amber) }
                Spacer()
                HStack(spacing: 6) {
                    Button { if let t = w.reveal { reveal(t) } } label: { Image(systemName: "macwindow") }
                        .disabled(w.reveal == nil).help("Show its Claude session window")
                    Button { NSWorkspace.shared.open(URL(fileURLWithPath: w.root)) } label: { Image(systemName: "folder") }
                        .help("Open in Finder")
                    Button { openInEditor(w.root) } label: { Image(systemName: "chevron.left.forwardslash.chevron.right") }
                        .help("Open in VS Code")
                    Button("Stop…", role: .destructive, action: stop).disabled(!w.hasRunning && w.sessions.isEmpty)
                        .help("Stop its servers, containers and tests")
                }
                .buttonStyle(.borderless).controlSize(.small)
            }
            .font(.caption)
            Text((w.root as NSString).abbreviatingWithTildeInPath).font(.caption2).foregroundStyle(.tertiary).lineLimit(1).truncationMode(.middle)
        }
        .padding(14)
        .background(.background.secondary, in: RoundedRectangle(cornerRadius: 12))
    }

    private func chip(_ symbol: String, _ text: String, _ tint: Color) -> some View {
        Label { Text(text).foregroundStyle(.secondary) } icon: { Image(systemName: symbol).foregroundStyle(tint) }
    }

    private func openInEditor(_ path: String) {
        guard let app = NSWorkspace.shared.urlForApplication(withBundleIdentifier: "com.microsoft.VSCode") else {
            NSWorkspace.shared.open(URL(fileURLWithPath: path)); return
        }
        NSWorkspace.shared.open([URL(fileURLWithPath: path)], withApplicationAt: app, configuration: NSWorkspace.OpenConfiguration())
    }
}
