import SwiftUI
import GovernorCore

/// Every running test command — where it came from, its memory — with Stop / Force kill and Stop all.
struct RunningTestsCard: View {
    let api: GovernorAPI
    @State private var loader: Loader<[TestRun]>
    @State private var stopping: [Int: Date] = [:]
    @State private var confirmAll = false

    init(api: GovernorAPI) {
        self.api = api
        _loader = State(initialValue: Loader(every: .seconds(3)) { try await api.tests() })
    }

    var body: some View {
        let runs = loader.value ?? []
        Card(title: "Running tests", trailing: runs.isEmpty ? nil : "\(runs.count) · \(Format.gb(runs.reduce(0) { $0 + $1.memoryMB }))") {
            if let err = loader.error { Text(err).font(.caption).foregroundStyle(Theme.red) }
            if runs.isEmpty {
                Text("No tests running").font(.callout).foregroundStyle(.secondary).frame(maxWidth: .infinity, minHeight: 40)
            } else {
                ForEach(runs) { row($0) }
                HStack {
                    Spacer()
                    Button(role: .destructive) { confirmAll = true } label: {
                        Label("Stop all tests", systemImage: "stop.circle.fill")
                    }
                    .controlSize(.small)
                }
                .padding(.top, 4)
            }
        }
        .task { await loader.run() }
        .confirmationDialog("Stop all \(runs.count) running tests?", isPresented: $confirmAll) {
            Button("Stop all (let them clean up)") { act { _ = try await api.stopAllTests(force: false) } }
            Button("Force kill all", role: .destructive) { act { _ = try await api.stopAllTests(force: true) } }
        } message: {
            Text("Agents see these test commands fail and can run them again. Editors, Claude and Orca are not touched.")
        }
    }

    private func row(_ r: TestRun) -> some View {
        HStack(spacing: 10) {
            Image(systemName: icon(r.source)).foregroundStyle(.secondary).frame(width: 18)
            VStack(alignment: .leading, spacing: 2) {
                Text(r.place).font(.callout.weight(.medium)).lineLimit(1)
                Text(r.command).font(.caption.monospaced()).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle)
                if let by = r.startedBy { Text(by).font(.caption2).foregroundStyle(.tertiary) }
            }
            Spacer()
            Text("\(Format.gb(r.memoryMB)) · \(r.processCount) proc").font(.caption).monospacedDigit().foregroundStyle(.secondary)
            if let since = stopping[r.pid] {
                if Date.now.timeIntervalSince(since) > 10 {
                    Button("Force kill", role: .destructive) { act { try await api.stopTest(r.pid, force: true) } }
                        .help("It didn't stop within 10 s — send SIGKILL to the whole tree")
                } else {
                    ProgressView().controlSize(.small).help("Stopping…")
                }
            } else {
                Button("Stop") {
                    stopping[r.pid] = .now
                    act { try await api.stopTest(r.pid, force: false) }
                }
                .help("Ask the test and its workers to stop (SIGTERM)")
            }
        }
        .controlSize(.small)
        .padding(.vertical, 4)
        .help(r.cwd ?? "")
    }

    private func act(_ action: @escaping @Sendable () async throws -> Void) {
        Task { await loader.perform(action) }
    }

    private func icon(_ s: SessionSource) -> String {
        switch s { case .orca: "square.stack.3d.up"; case .vscode: "chevron.left.forwardslash.chevron.right"; case .terminal: "terminal" }
    }
}
