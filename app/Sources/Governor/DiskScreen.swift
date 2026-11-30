import SwiftUI
import AppKit
import GovernorCore

/// Disk used by development leftovers: node_modules / venvs / build folders, tool caches, old Node versions and
/// Claude Code storage — what hasn't been used lately, and one click to free it.
struct DiskScreen: View {
    let api: GovernorAPI
    @State private var loader: Loader<DiskView>
    @State private var filter: DiskFilter = .all
    @State private var query = ""
    @State private var confirm: DiskItem?
    @State private var confirmStale = false
    @State private var busy: Set<String> = []
    @State private var notice: String?

    init(api: GovernorAPI) {
        self.api = api
        _loader = State(initialValue: Loader(every: .seconds(5)) { try await api.disk() })
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                if let err = loader.error { Banner(text: err) }
                if let notice { Banner(text: notice, color: Theme.green) }
                if let v = loader.value { content(v) } else if loader.error == nil {
                    ProgressView().frame(maxWidth: .infinity, minHeight: 200)
                }
            }
            .padding(20)
        }
        .navigationTitle("Disk")
        .searchable(text: $query, prompt: "Project, folder or tool")
        .toolbar {
            Button { scan() } label: {
                Label(loader.value?.scanning == true ? "Scanning…" : "Scan", systemImage: "arrow.clockwise")
            }
            .disabled(loader.value?.scanning == true)
            .help("Measure everything again (about a minute)")
        }
        .task {
            await loader.reload()
            if loader.value?.scannedAt == nil && loader.value?.scanning == false { scan() }
            await loader.run()
        }
        .confirmationDialog(confirm.map(title) ?? "", isPresented: Binding(get: { confirm != nil }, set: { if !$0 { confirm = nil } }),
                            presenting: confirm) { item in
            Button(item.action?.isTrash == true ? "Move to Trash" : "Run \(item.action?.command ?? "")", role: .destructive) { free([item]) }
        } message: { item in
            Text([item.path, item.note].compactMap { $0 }.joined(separator: "\n\n"))
        }
        .confirmationDialog("Move \(loader.value?.staleItems.count ?? 0) unused folders to the Trash?", isPresented: $confirmStale) {
            Button("Move to Trash (\(Format.gb(loader.value?.total { $0.stale && $0.freeable && $0.action?.isTrash == true } ?? 0)))", role: .destructive) {
                free(loader.value?.staleItems ?? [])
            }
        } message: {
            Text("Unused for \(loader.value?.staleDays ?? 30)+ days and nothing runs from them. You can put them back from the Trash; reinstalling (pnpm install, uv sync…) also recreates them.")
        }
    }

    private func title(_ i: DiskItem) -> String { "\(i.action?.isTrash == true ? "Trash" : "Clear") \(i.label) — \(Format.gb(i.sizeMB))?" }

    @ViewBuilder private func content(_ v: DiskView) -> some View {
        if let vol = v.volume { VolumeBar(volume: vol) }
        HStack(spacing: 12) {
            KPI(title: "Unused \(v.staleDays)+ days", value: Format.gb(v.total { $0.stale }), detail: "safe to trash")
            KPI(title: "Project folders", value: Format.gb(v.total { $0.kind == .artifact }), detail: "node_modules, venvs, builds")
            KPI(title: "Tool caches", value: Format.gb(v.total { $0.kind == .cache }), detail: "npm, pnpm, uv, Docker, Xcode")
            KPI(title: "Claude", value: Format.gb(v.total { $0.kind == .claude }), detail: "transcripts and plugins")
        }
        if !v.staleItems.isEmpty {
            HStack {
                Label("\(v.staleItems.count) folders unused for \(v.staleDays)+ days", systemImage: "archivebox.fill").foregroundStyle(Theme.amber)
                Spacer()
                Button("Trash all unused…") { confirmStale = true }
            }
            .padding(10)
            .background(Theme.amber.opacity(0.12), in: RoundedRectangle(cornerRadius: 10))
        }
        Picker("Show", selection: $filter) {
            ForEach(DiskFilter.allCases) { f in Text(f.rawValue).tag(f) }
        }
        .pickerStyle(.segmented).labelsHidden()
        let q = query.lowercased()
        let shown = v.items.filter { filter.matches($0) && (q.isEmpty || $0.owner.lowercased().contains(q) || $0.label.lowercased().contains(q) || $0.path.lowercased().contains(q)) }
        Card(title: filter == .all ? "Largest first" : filter.rawValue, trailing: "\(shown.count) · \(Format.gb(shown.reduce(0) { $0 + $1.sizeMB }))") {
            if shown.isEmpty {
                Text(v.scannedAt == nil ? "Scanning for the first time — about a minute…" : "Nothing here")
                    .font(.callout).foregroundStyle(.secondary).frame(maxWidth: .infinity, minHeight: 40)
            }
            ForEach(shown.prefix(200)) { item in
                DiskRow(item: item, busy: busy.contains(item.id), free: { confirm = item })
                if item.id != shown.prefix(200).last?.id { Divider() }
            }
        }
        if let at = v.scannedAt {
            Text("Scanned \(Date(timeIntervalSince1970: at / 1000).formatted(.relative(presentation: .named))) · \(v.roots.map { ($0 as NSString).abbreviatingWithTildeInPath }.joined(separator: ", "))")
                .font(.caption).foregroundStyle(.tertiary)
        }
    }

    private func scan() {
        let api = api
        Task { await loader.perform { try await api.scanDisk() } }
    }

    private func free(_ items: [DiskItem]) {
        let api = api
        for i in items { busy.insert(i.id) }
        Task {
            var freed = 0.0
            var failure: String?
            for i in items {
                do { freed += try await api.freeDisk(i.id).freedMB } catch { failure = errorMessage(error) }
                busy.remove(i.id)
            }
            await loader.reload()
            notice = freed > 0 ? "Freed \(Format.gb(freed))" : nil
            if let failure { notice = nil; await loader.perform { throw DiskError(message: failure) } }
        }
    }
}

private struct DiskError: LocalizedError { let message: String; var errorDescription: String? { message } }

private struct VolumeBar: View {
    let volume: DiskVolume

    var body: some View {
        let used = volume.totalMB - volume.freeMB
        let pct = used / max(volume.totalMB, 1)
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text("Macintosh HD").font(.callout.weight(.medium))
                Spacer()
                Text("\(Format.gb(volume.freeMB)) free of \(Format.gb(volume.totalMB))").font(.callout.monospacedDigit())
                    .foregroundStyle(pct > 0.9 ? Theme.red : pct > 0.8 ? Theme.amber : .secondary)
            }
            ProgressView(value: pct).tint(pct > 0.9 ? Theme.red : pct > 0.8 ? Theme.amber : Theme.green)
        }
    }
}

private struct DiskRow: View {
    let item: DiskItem
    let busy: Bool
    let free: () -> Void

    var body: some View {
        HStack(spacing: 10) {
            Text(Format.gb(item.sizeMB)).font(.callout.monospacedDigit().weight(.semibold)).frame(width: 60, alignment: .trailing)
            Image(systemName: icon).foregroundStyle(tint).frame(width: 18)
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(item.label).font(.callout.weight(.medium))
                    if item.stale { Pill(kind: .waiting, text: "unused") }
                    if item.inUse && item.kind != .cache && item.kind != .claude { Pill(kind: .running, text: "in use") }
                }
                Label(item.owner, systemImage: item.kind == .cache || item.kind == .runtime ? "wrench.and.screwdriver" : "folder.fill")
                    .font(.caption).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle)
                if let note = item.note { Text(note).font(.caption2).foregroundStyle(.tertiary).lineLimit(2) }
            }
            Spacer(minLength: 8)
            if let d = item.daysUnused() {
                Text(d == 0 ? "today" : "\(d) d ago").font(.caption.monospacedDigit())
                    .foregroundStyle(item.stale ? Theme.amber : .secondary).frame(width: 64, alignment: .trailing)
                    .help("Last change in this project / folder")
            }
            Button { NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: item.path)]) } label: { Image(systemName: "magnifyingglass") }
                .help("Show in Finder")
            if busy {
                ProgressView().controlSize(.small).frame(width: 70)
            } else if item.freeable, let a = item.action {
                Button(a.isTrash ? "Trash" : "Clear", role: .destructive, action: free)
                    .frame(width: 70)
                    .help(a.isTrash ? "Move to the Trash (recoverable)" : "Run \(a.command ?? "")")
            } else {
                Text(item.inUse ? "in use" : "—").font(.caption).foregroundStyle(.tertiary).frame(width: 70)
            }
        }
        .buttonStyle(.borderless).controlSize(.small)
        .padding(.vertical, 4)
    }

    private var icon: String {
        switch item.kind {
        case .artifact: item.label == "node_modules" ? "shippingbox.fill" : item.label.contains("Python") ? "chevron.left.forwardslash.chevron.right" : "hammer.fill"
        case .cache: "internaldrive.fill"
        case .claude: "sparkles"
        case .runtime: "cube.fill"
        }
    }

    private var tint: Color {
        switch item.kind {
        case .artifact: Theme.color(.tests)
        case .cache: Theme.color(.docker)
        case .claude: Theme.color(.claudeCLI)
        case .runtime: Theme.color(.vscode)
        }
    }
}
