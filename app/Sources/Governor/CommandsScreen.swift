import SwiftUI
import GovernorCore

struct CommandsScreen: View {
    let api: GovernorAPI
    @State private var loader: Loader<[Profile]>
    @State private var search = ""
    @State private var sort = [KeyPathComparator(\ProfileRow.profile.p90MB, order: .reverse)]

    init(api: GovernorAPI) {
        self.api = api
        _loader = State(initialValue: Loader(every: .seconds(30)) { try await api.profiles() })
    }

    private var rows: [ProfileRow] {
        let all = (loader.value ?? []).map(ProfileRow.init)
        let q = search.trimmingCharacters(in: .whitespaces).lowercased()
        let filtered = q.isEmpty ? all : all.filter { $0.command.lowercased().contains(q) || $0.repo.lowercased().contains(q) }
        return filtered.sorted(using: sort)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let err = loader.error { Banner(text: err).padding([.horizontal, .top]) }
            Table(rows, sortOrder: $sort) {
                TableColumn("Command", value: \.command) { Text($0.command).font(.callout.monospaced()).help($0.command) }
                    .width(min: 160, ideal: 240)
                TableColumn("Repo", value: \.repo) { Text($0.repo).lineLimit(1).help($0.repo) }.width(min: 90, ideal: 130)
                TableColumn("Peak (p90)", value: \.profile.p90MB) { Text(Format.mb($0.profile.p90MB)).monospacedDigit() }.width(min: 70, ideal: 80)
                TableColumn("Last peak", value: \.profile.lastPeakMB) { Text(Format.mb($0.profile.lastPeakMB)).monospacedDigit() }.width(min: 70, ideal: 80)
                TableColumn("Avg duration", value: \.profile.avgDurationMs) { Text(Format.duration($0.profile.avgDurationMs / 1000)) }.width(min: 60, ideal: 80)
                TableColumn("Runs/wk", value: \.profile.runs7d) { Text(verbatim: String($0.profile.runs7d)).monospacedDigit() }.width(min: 50, ideal: 60)
                TableColumn("Trend") { r in trendText(r.trend) }.width(min: 50, ideal: 60)
                TableColumn("Last seen", value: \.profile.lastSeen) { r in
                    // "12m ago", not a ticking "12 min, 56 sec" that never fits.
                    Text("\(Format.duration(max(0, Date.now.timeIntervalSince1970 - r.profile.lastSeen / 1000))) ago")
                        .foregroundStyle(.secondary).monospacedDigit()
                }.width(min: 70, ideal: 80)
                TableColumn("Pin") { r in
                    Toggle("", isOn: Binding(get: { r.profile.pinned }, set: { pinned in
                        Task { await loader.perform { try await api.setPinned(r.profile.signature, pinned) } }
                    })).labelsHidden()
                }.width(40)
            }
            Text("Unpinned commands not seen for 30 days and under 300 MB are forgotten.")
                .font(.caption).foregroundStyle(.secondary).padding([.horizontal, .bottom])
        }
        .searchable(text: $search, prompt: "Command or repo")
        .navigationTitle("Commands")
        .task { await loader.run() }
    }

    @ViewBuilder private func trendText(_ t: Trend) -> some View {
        switch t {
        case .up(let n): Text("↑ \(n)%").foregroundStyle(Theme.red)
        case .down(let n): Text("↓ \(n)%").foregroundStyle(Theme.green)
        case .flat: Text("flat").foregroundStyle(.secondary)
        case .unknown: Text("—").foregroundStyle(.tertiary)
        }
    }
}
