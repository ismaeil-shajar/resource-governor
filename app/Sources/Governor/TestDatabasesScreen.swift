import SwiftUI
import AppKit
import GovernorCore

/// Shared test databases: one Governor-owned Postgres + Redis; every e2e run that would start Testcontainers
/// leases its own database (cloned from the repo's seed) and Redis number instead.
struct TestDatabasesScreen: View {
    let store: Store
    @State private var loader: Loader<TestDbView>
    @State private var confirmStop = false

    init(store: Store) {
        self.store = store
        let api = store.api
        _loader = State(initialValue: Loader(every: .seconds(3)) { try await api.testdb() })
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                if let err = loader.error { Banner(text: err) }
                if let v = loader.value { content(v) } else if loader.error == nil {
                    ProgressView().frame(maxWidth: .infinity, minHeight: 200)
                }
            }
            .padding(20)
        }
        .navigationTitle("Test databases")
        .toolbar {
            if let v = loader.value, v.status.postgres.running || v.status.redis.running {
                Button("Stop servers") { confirmStop = true }
                    .help("Stop the shared Postgres and Redis now (they start again with the next e2e run)")
            }
        }
        .confirmationDialog("Stop the shared Postgres and Redis?", isPresented: $confirmStop) {
            Button("Stop", role: .destructive) { act("stop") }
        } message: {
            Text(loader.value?.leases.isEmpty == false
                 ? "\(loader.value!.leases.count) running test run(s) lose their database and will fail."
                 : "They start again by themselves with the next e2e run.")
        }
        .task { await loader.run() }
    }

    @ViewBuilder private func content(_ v: TestDbView) -> some View {
        header(v)
        if !v.missing.isEmpty {
            Banner(text: "Needs \(v.missing.joined(separator: " and ")) — run it in Terminal, then turn this on.")
        }
        HStack(spacing: 12) {
            KPI(title: "Postgres", value: v.status.postgres.running ? "Running" : "Stopped",
                detail: v.status.installed.postgres.map { "v\($0) · port \(v.status.postgres.port)" } ?? "not installed",
                color: v.status.postgres.running ? Theme.green : nil)
            KPI(title: "Redis", value: v.status.redis.running ? "Running" : "Stopped",
                detail: v.status.installed.redis != nil ? "port \(v.status.redis.port) · 63 numbered DBs" : "not installed",
                color: v.status.redis.running ? Theme.green : nil)
            KPI(title: "Test runs", value: "\(v.leases.count)", detail: "each has its own database")
            KPI(title: "Templates", value: "\(v.templates.count)", detail: "one per seed version")
        }
        .fixedSize(horizontal: false, vertical: true)

        Card(title: "Running test runs", trailing: "\(v.leases.count)") {
            if v.leases.isEmpty {
                Text(v.enabled ? "No e2e run is using a shared database right now." : "Turn on to use shared databases.")
                    .font(.callout).foregroundStyle(.secondary).frame(maxWidth: .infinity, minHeight: 40)
            }
            ForEach(v.leases) { l in leaseRow(l) }
        }

        Card(title: "Templates", trailing: v.templates.isEmpty ? nil : "rebuilt when the seed SQL changes") {
            if v.templates.isEmpty {
                Text("Built from the repo's seed SQL on the first e2e run (a few seconds).")
                    .font(.callout).foregroundStyle(.secondary).frame(maxWidth: .infinity, minHeight: 40)
            }
            ForEach(v.templates) { t in
                HStack {
                    Image(systemName: "doc.on.doc").foregroundStyle(.secondary)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(t.repo).font(.callout.weight(.medium))
                        Text(t.name).font(.caption.monospaced()).foregroundStyle(.secondary)
                    }
                    Spacer()
                    Text("used \(Format.duration(max(0, Date.now.timeIntervalSince1970 - t.lastUsed / 1000))) ago")
                        .font(.caption).foregroundStyle(.secondary)
                }
                .padding(.vertical, 3)
            }
            if !v.templates.isEmpty {
                HStack {
                    Spacer()
                    Button("Rebuild templates") { act("reset-templates") }
                        .controlSize(.small)
                        .help("Drop them; the next run loads the seed again (use after changing seed data outside git)")
                }
            }
        }

        if !v.disabledRepos.isEmpty {
            Card(title: "Switched off for") {
                ForEach(v.disabledRepos, id: \.self) { repo in
                    HStack {
                        Text(repo)
                        Spacer()
                        Button("Turn back on") { act("repo", repo: repo, enabled: true) }.controlSize(.small)
                    }
                }
            }
        }

        Text("""
        How it works: when an e2e command's jest setup would start Postgres/Redis containers, `gov run` (and the Claude \
        plugin) gives that run its own database cloned from the repo's seed SQL and its own Redis number, sets \
        DATABASE_URL, DB_*, REDIS_URL, REDIS_CACHE_URL and REDIS_QUEUE_URL, and skips the container setup. Nothing in \
        the repo changes; the database is dropped when the run ends. Check a repo with `gov testdb here`.
        """)
        .font(.caption).foregroundStyle(.secondary)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func header(_ v: TestDbView) -> some View {
        HStack(alignment: .center, spacing: 12) {
            Image(systemName: "cylinder.split.1x2").font(.title2)
                .foregroundStyle(v.enabled ? Theme.green : .secondary)
            VStack(alignment: .leading, spacing: 2) {
                Text("Shared test databases").font(.headline)
                Text(v.headline).font(.callout).foregroundStyle(.secondary)
            }
            Spacer()
            Toggle("", isOn: Binding(get: { v.enabled }, set: { on in
                guard var f = store.features else { return }
                f.testdb = on
                Task { await store.setFeatures(f); await loader.reload() }
            }))
            .toggleStyle(.switch).labelsHidden()
            .disabled(!v.missing.isEmpty || store.features == nil)
        }
        .padding(14)
        .background(.background.secondary, in: RoundedRectangle(cornerRadius: 12))
    }

    private func leaseRow(_ l: TestDbView.Lease) -> some View {
        HStack(spacing: 10) {
            Pill(kind: .running, text: "running").frame(minWidth: 54)
            VStack(alignment: .leading, spacing: 2) {
                Text(TestDbView.place(l) == l.repo ? l.repo : "\(l.repo) · \(TestDbView.place(l))").font(.callout.weight(.medium)).lineLimit(1)
                Text([l.database, l.redisIndex.map { "Redis db \($0)" }].compactMap { $0 }.joined(separator: " + "))
                    .font(.caption.monospaced()).foregroundStyle(.secondary)
            }
            Spacer()
            Text(Format.duration(max(0, Date.now.timeIntervalSince1970 - l.createdAt / 1000)))
                .font(.caption).monospacedDigit().foregroundStyle(.secondary)
            Button("Release") { act("release", id: l.id) }
                .controlSize(.small)
                .help("Drop this run's database now (the run will fail if it is still going)")
        }
        .padding(.vertical, 4)
        .help("\(l.command)\n\(l.cwd)\npid \(l.pid)")
    }

    private func act(_ action: String, id: String? = nil, repo: String? = nil, enabled: Bool? = nil) {
        let api = store.api
        Task { await loader.perform { try await api.testdbAction(action, id: id, repo: repo, enabled: enabled) } }
    }
}
