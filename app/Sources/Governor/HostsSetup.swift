import SwiftUI
import AppKit
import GovernorCore

/// "Which apps do you run Claude Code in?" — shown once on first launch, and from Sessions › Apps… / the Guide.
/// The choice orders the Sessions screen (your apps first) and the window jumps. Detection works either way.
struct HostsSetup: View {
    let api: GovernorAPI
    let done: () -> Void
    @State private var view: HostsView?
    @State private var picked: Set<String> = []
    @State private var order: [String] = []
    @State private var showAll = false
    @State private var error: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("Which apps do you run Claude Code in?").font(.title2.weight(.semibold))
            Text("Governor finds Claude sessions in any terminal or editor (also inside tmux or Neovim). Your picks come first on the Sessions screen; ⌃⌥G and \"Show window\" jump straight to them.")
                .font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            if let error { Text(error).font(.caption).foregroundStyle(Theme.red) }
            if let v = view {
                let shown = v.hosts.filter { showAll || $0.installed || $0.sessions > 0 || picked.contains($0.id) }
                ForEach([HostKind.terminal, .editor, .agent], id: \.self) { kind in
                    let list = shown.filter { $0.kind == kind }
                    if !list.isEmpty {
                        Text(kindTitle(kind)).font(.caption.weight(.semibold)).foregroundStyle(.secondary)
                        LazyVGrid(columns: [GridItem(.adaptive(minimum: 150), spacing: 8)], spacing: 8) {
                            ForEach(list) { h in tile(h) }
                        }
                    }
                }
                Toggle("Show apps that aren't installed", isOn: $showAll).font(.caption).toggleStyle(.checkbox)
                if v.otherSessions > 0 {
                    Text("\(v.otherSessions) session\(v.otherSessions == 1 ? "" : "s") run outside any listed app (ssh, background) — shown under Other.")
                        .font(.caption).foregroundStyle(.secondary)
                }
            } else {
                ProgressView().frame(maxWidth: .infinity, minHeight: 120)
            }
            HStack {
                Text("\(picked.count) selected").font(.caption).foregroundStyle(.secondary)
                Spacer()
                Button("Later", action: done).keyboardShortcut(.cancelAction)
                Button("Save") { save() }.keyboardShortcut(.defaultAction).disabled(view == nil)
            }
        }
        .padding(22)
        .frame(width: 560)
        .task {
            do {
                let v = try await api.hosts()
                view = v
                picked = Set(v.suggested)
                order = v.suggested
            } catch { self.error = errorMessage(error) }
        }
    }

    private func tile(_ h: HostApp) -> some View {
        let on = picked.contains(h.id)
        return Button {
            if on { picked.remove(h.id); order.removeAll { $0 == h.id } } else { picked.insert(h.id); order.append(h.id) }
        } label: {
            HStack(spacing: 8) {
                AppIcon(hostName: h.name, bundleID: h.bundleId, size: 24)
                VStack(alignment: .leading, spacing: 1) {
                    Text(h.name).font(.callout.weight(.medium)).lineLimit(1)
                    Text(h.sessions > 0 ? "\(h.sessions) session\(h.sessions == 1 ? "" : "s") now" : h.running ? "running" : h.installed ? revealText(h) : "not installed")
                        .font(.caption2).foregroundStyle(h.sessions > 0 ? Theme.green : .secondary)
                }
                Spacer(minLength: 0)
                Image(systemName: on ? "checkmark.circle.fill" : "circle").foregroundStyle(on ? Color.accentColor : .secondary)
            }
            .padding(8)
            .background(on ? Color.accentColor.opacity(0.12) : Color.secondary.opacity(0.06), in: RoundedRectangle(cornerRadius: 8))
        }
        .buttonStyle(.plain)
        .help(revealText(h))
    }

    private func revealText(_ h: HostApp) -> String {
        switch h.reveal {
        case "tty": "jumps to the exact tab"
        case "folder": "opens the project window"
        default: "brings the app forward"
        }
    }

    private func kindTitle(_ k: HostKind) -> String {
        switch k { case .terminal: "TERMINALS"; case .editor: "EDITORS"; case .agent: "AGENT APPS" }
    }

    private func save() {
        let ids = order.filter { picked.contains($0) } + picked.filter { !order.contains($0) }.sorted()
        Task {
            do { _ = try await api.setHosts(ids); done() } catch { self.error = errorMessage(error) }
        }
    }
}
