import SwiftUI
import AppKit
import GovernorCore

struct AppsScreen: View {
    let api: GovernorAPI
    let showBrowsers: Bool
    @State private var loader: Loader<[AppFamily]>

    init(api: GovernorAPI, showBrowsers: Bool = true) {
        self.api = api
        self.showBrowsers = showBrowsers
        _loader = State(initialValue: Loader(every: .seconds(5)) { try await api.apps() })
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                if let err = loader.error { Banner(text: err) }
                TopAppsCard(api: api)
                if showBrowsers { BrowsersPanel(api: api) }
                if let apps = loader.value {
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 260), spacing: 14, alignment: .top)], spacing: 14) {
                        ForEach(apps) { AppCard(app: $0) }
                    }
                } else if loader.error == nil {
                    ProgressView().frame(maxWidth: .infinity, minHeight: 200)
                }
            }
            .padding(20)
        }
        .navigationTitle("Apps")
        .task { await loader.run() }
    }
}

private struct AppCard: View {
    let app: AppFamily
    @State private var expanded = false

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Circle().fill(Theme.color(app.family)).frame(width: 10, height: 10)
                Text(Theme.label(app.family)).font(.headline)
                Spacer()
                Text(Format.gb(app.footprintMB)).font(.title3.weight(.semibold)).monospacedDigit()
            }
            Text("\(app.processCount) processes · \(Format.gb(app.compressedMB)) compressed")
                .font(.caption).foregroundStyle(.secondary)
            DisclosureGroup("Top processes", isExpanded: $expanded) {
                ForEach(app.processes) { p in
                    HStack {
                        Text(Format.processName(p.args)).lineLimit(1).truncationMode(.middle).help(p.args)
                        Spacer()
                        Text(Format.mb(p.footprintMB)).monospacedDigit().foregroundStyle(.secondary)
                    }
                    .font(.caption)
                }
            }
            .font(.caption)
        }
        .padding(14)
        .background(.background.secondary, in: RoundedRectangle(cornerRadius: 12))
    }
}

/// Heaviest applications (helpers summed) with Quit and Force Quit.
struct TopAppsCard: View {
    let api: GovernorAPI
    @State private var loader: Loader<[TopApp]>
    @State private var showAll = false
    @State private var confirmForce: TopApp?
    @State private var note: String?

    init(api: GovernorAPI) {
        self.api = api
        _loader = State(initialValue: Loader(every: .seconds(5)) { try await api.topApps() })
    }

    var body: some View {
        let apps = loader.value ?? []
        let shown = showAll ? apps : Array(apps.prefix(8))
        Card(title: "Top apps", trailing: apps.isEmpty ? nil : Format.gb(apps.reduce(0) { $0 + $1.memoryMB })) {
            if let err = loader.error { Text(err).font(.caption).foregroundStyle(Theme.red) }
            if let note { Text(note).font(.caption).foregroundStyle(.secondary) }
            ForEach(shown) { app in
                TopAppRow(app: app, maxMB: apps.first?.memoryMB ?? 1,
                          quit: { quit(app, force: false) }, forceQuit: { confirmForce = app })
                if app.id != shown.last?.id { Divider() }
            }
            if apps.count > 8 {
                Button(showAll ? "Show fewer" : "Show all \(apps.count)") { showAll.toggle() }.buttonStyle(.link).font(.caption)
            }
        }
        .task { await loader.run() }
        .confirmationDialog("Force quit \(confirmForce?.name ?? "")?", isPresented: Binding(get: { confirmForce != nil }, set: { if !$0 { confirmForce = nil } }),
                            presenting: confirmForce) { app in
            Button("Force Quit", role: .destructive) { quit(app, force: true) }
        } message: { app in
            Text("\(app.name) stops immediately (\(Format.gb(app.memoryMB)), \(app.processCount) processes). Unsaved changes are lost.")
        }
    }

    private func quit(_ app: TopApp, force: Bool) {
        let running = NSWorkspace.shared.runningApplications.filter { $0.bundleURL?.path == app.bundlePath }
        if !running.isEmpty {
            let sent = running.map { force ? $0.forceTerminate() : $0.terminate() }.contains(true)
            note = sent ? (force ? "Force quit \(app.name)" : "Asked \(app.name) to quit — it may ask to save first") : "\(app.name) refused to quit"
            Task { try? await Task.sleep(for: .seconds(2)); await loader.reload() }
            return
        }
        // Background app with no Dock presence: signal its main process tree through the daemon.
        let api = api
        Task {
            await loader.perform { try await api.processAction(app.mainPid, force ? .kill : .stop, expectArgs: nil) }
            note = "\(force ? "Killed" : "Stopped") \(app.name)"
        }
    }
}

private struct TopAppRow: View {
    let app: TopApp
    let maxMB: Double
    let quit: () -> Void
    let forceQuit: () -> Void

    var body: some View {
        HStack(spacing: 10) {
            Image(nsImage: NSWorkspace.shared.icon(forFile: app.bundlePath)).resizable().frame(width: 22, height: 22)
            VStack(alignment: .leading, spacing: 3) {
                HStack {
                    Text(app.name).font(.callout.weight(.medium)).lineLimit(1)
                    Text("\(app.processCount) proc").font(.caption2).foregroundStyle(.tertiary)
                }
                GeometryReader { g in
                    Capsule().fill(Theme.color(app.family).opacity(0.8))
                        .frame(width: max(2, g.size.width * app.memoryMB / max(maxMB, 1)))
                }
                .frame(height: 4)
            }
            Text(Format.gb(app.memoryMB)).font(.callout.monospacedDigit()).frame(width: 56, alignment: .trailing)
            Text(app.cpu >= 1 ? "\(Int(app.cpu))%" : "—").font(.caption.monospacedDigit())
                .foregroundStyle(app.cpu >= 80 ? Theme.amber : .secondary).frame(width: 40, alignment: .trailing)
                .help("CPU (sum of its processes; 100% = one core)")
            if app.protected {
                Image(systemName: "lock.fill").foregroundStyle(.tertiary).frame(width: 120).help("System app — not quit from here")
            } else {
                HStack(spacing: 4) {
                    Button("Quit", action: quit).help("Ask it to quit (it can save first)")
                    Button("Force Quit", role: .destructive, action: forceQuit).help("Stop it immediately")
                }
                .controlSize(.small).frame(width: 120, alignment: .trailing)
            }
        }
        .padding(.vertical, 3)
        .help(app.bundlePath)
    }
}
