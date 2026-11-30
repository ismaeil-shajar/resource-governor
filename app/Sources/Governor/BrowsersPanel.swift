import SwiftUI
import AppKit
import GovernorCore

/// Per-browser memory and tabs (awake / asleep, by site) with sleep actions and auto-sleep settings.
struct BrowsersPanel: View {
    let api: GovernorAPI
    @State private var loader: Loader<BrowsersView>
    @State private var note: String?
    @State private var newHost = ""
    @State private var showSetup = false

    init(api: GovernorAPI) {
        self.api = api
        _loader = State(initialValue: Loader(every: .seconds(5)) { try await api.browsers() })
    }

    var body: some View {
        Card(title: "Browsers", trailing: loader.value.map { v in Format.gb(v.browsers.reduce(0) { $0 + $1.memoryMB }) }) {
            if let err = loader.error { Text(err).font(.caption).foregroundStyle(Theme.red) }
            if let note { Text(note).font(.caption).foregroundStyle(Theme.green) }
            if let v = loader.value {
                if v.browsers.isEmpty { Text("No browsers running").foregroundStyle(.secondary) }
                ForEach(v.browsers) { browserRow($0) }
                Divider().padding(.vertical, 4)
                settings(v.settings)
            }
        }
        .task { await loader.run() }
    }

    private func browserRow(_ b: BrowserInfo) -> some View {
        DisclosureGroup {
            if b.sites.isEmpty {
                Text(b.connected ? "No tabs" : "Install and pair the Governor Tabs add-on to see and sleep tabs.")
                    .font(.caption).foregroundStyle(.secondary)
            }
            ForEach(b.sites) { s in
                SiteRow(site: s, act: { action, ids in tabs(b, action, ids) }, sleepSite: { sleep(b, s) })
            }
        } label: {
            HStack(spacing: 10) {
                Circle().fill(b.connected ? Theme.green : Color.gray).frame(width: 8, height: 8)
                    .help(b.connected ? "Add-on connected" : "Add-on not connected")
                Text(b.name).font(.callout.weight(.semibold))
                Text(b.tabSummary).font(.caption).foregroundStyle(.secondary)
                Spacer()
                Text("\(Format.gb(b.memoryMB)) · \(b.processCount) proc").font(.caption).monospacedDigit().foregroundStyle(.secondary)
                Button("Sleep inactive") { sleep(b, nil) }.disabled(!b.connected || b.awake <= 1).controlSize(.small)
            }
        }
    }

    private func dots(awake: Int, total: Int) -> some View {
        HStack(spacing: 2) {
            ForEach(0..<min(total, 8), id: \.self) { i in
                Circle().fill(i < awake ? Theme.amber : Theme.color(.vscode).opacity(0.5)).frame(width: 6, height: 6)
            }
        }
        .help("amber = awake, blue = asleep")
    }

    private func settings(_ s: BrowserSettings) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text("Auto-sleep tabs unused for")
                TextField("", value: Binding(get: { s.autoSleepMinutes }, set: { v in save { $0.autoSleepMinutes = min(max(v, 1), 240) } }),
                          format: .number).frame(width: 44).multilineTextAlignment(.center).textFieldStyle(.roundedBorder)
                Text("min").foregroundStyle(.secondary)
                Stepper("", value: Binding(get: { s.autoSleepMinutes }, set: { v in save { $0.autoSleepMinutes = v } }), in: 1...240)
                    .labelsHidden()
                Spacer()
                Button("Copy browser key") { copyKey() }.controlSize(.small)
                Button("Set up add-on…") { showSetup.toggle() }.controlSize(.small)
            }
            HStack(alignment: .firstTextBaseline) {
                Text("Never sleep:").foregroundStyle(.secondary)
                ForEach(s.neverSleep, id: \.self) { h in
                    HStack(spacing: 3) {
                        Text(h).font(.caption)
                        Button { save { $0.neverSleep.removeAll { $0 == h } } } label: { Image(systemName: "xmark.circle.fill") }
                            .buttonStyle(.borderless)
                    }
                    .padding(.horizontal, 6).padding(.vertical, 2).background(.quaternary, in: Capsule())
                }
                TextField("add site, e.g. mail.google.com", text: $newHost).textFieldStyle(.roundedBorder).frame(maxWidth: 240)
                    .onSubmit { let h = newHost; newHost = ""; save { $0.neverSleep.append(h) } }
            }
            Text("Never sleeps the tab you're on, pinned tabs or tabs playing audio. Sleeping tabs stay in the tab bar and reload when clicked.")
                .font(.caption).foregroundStyle(.secondary)
            if showSetup { setupHelp }
        }
    }

    private var setupHelp: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("1. No build needed — the add-on is ready in the repository:").font(.caption)
            Text("2. Brave/Chrome: brave://extensions → Developer mode → Load unpacked → browser-extension/chrome").font(.caption)
            Text("   Firefox: the signed .xpi from the GitHub Releases page, or about:debugging → Load Temporary Add-on → browser-extension/firefox/manifest.json").font(.caption)
            Text("3. Open the add-on's options, paste the browser key, Save.").font(.caption)
        }
        .padding(8).background(.quaternary.opacity(0.5), in: RoundedRectangle(cornerRadius: 8))
    }

    private func sleep(_ b: BrowserInfo, _ site: BrowserSite?) {
        Task {
            await loader.perform {
                let n = try await api.sleepTabs(browser: b.id, site: site)
                await MainActor.run { note = n == 0 ? "Nothing to sleep" : "\(n) tab\(n == 1 ? "" : "s") going to sleep within ~30 s" }
            }
        }
    }

    private func tabs(_ b: BrowserInfo, _ action: TabAction, _ ids: [Int]) {
        Task {
            await loader.perform {
                let n = try await api.tabAction(browser: b.id, action, tabIds: ids)
                if action == .focus { await MainActor.run { BrowserApp.activate(b.id) } }
                let message: String? = switch action {
                case .close: "Closing \(n) tab\(n == 1 ? "" : "s")…"
                case .reload: "Reloading…"
                case .focus: nil
                case .sleep: "\(n) tab\(n == 1 ? "" : "s") going to sleep"
                }
                await MainActor.run { note = n == 0 ? "That tab is gone" : message }
                try? await Task.sleep(for: .seconds(2))   // the add-on acts and reports back
            }
        }
    }

    private func save(_ change: @escaping (inout BrowserSettings) -> Void) {
        guard var s = loader.value?.settings else { return }
        change(&s)
        let next = s
        Task { await loader.perform { _ = try await api.setBrowserSettings(next) } }
    }

    private func copyKey() {
        Task {
            if let key = try? await api.browserKey() {
                NSPasteboard.general.clearContents()
                NSPasteboard.general.setString(key, forType: .string)
                note = "Browser key copied — paste it in the add-on's options"
            }
        }
    }
}

enum BrowserApp {
    static let bundleIDs = ["brave": "com.brave.Browser", "firefox": "org.mozilla.firefox", "chrome": "com.google.Chrome", "safari": "com.apple.Safari"]

    @MainActor static func activate(_ browser: String) {
        guard let id = bundleIDs[browser] else { return }
        NSRunningApplication.runningApplications(withBundleIdentifier: id).first?.activate()
    }
}

/// One site (host + container): favicon, awake dots, Sleep / Close all; opens into its tabs.
private struct SiteRow: View {
    let site: BrowserSite
    let act: (TabAction, [Int]) -> Void
    let sleepSite: () -> Void
    @State private var open = false
    @State private var confirmClose = false

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 8) {
                Button { open.toggle() } label: {
                    Image(systemName: "chevron.right").rotationEffect(.degrees(open ? 90 : 0)).font(.caption2).frame(width: 10)
                }
                .buttonStyle(.borderless).disabled(site.items.isEmpty)
                FavIcon(source: site.favIcon, size: 16)
                Text(site.label).font(.callout).lineLimit(1)
                Spacer()
                awakeDots
                Text("\(site.awake)/\(site.tabs) awake").font(.caption).monospacedDigit().foregroundStyle(.secondary)
                    .frame(width: 80, alignment: .trailing)
                Button("Sleep", action: sleepSite).disabled(site.awake == 0)
                if !site.items.isEmpty {
                    Button(role: .destructive) { confirmClose = true } label: { Image(systemName: "xmark.circle") }
                        .help("Close all \(site.tabs) tabs of this site")
                }
            }
            .controlSize(.small)
            .contentShape(Rectangle())
            .onTapGesture { if !site.items.isEmpty { open.toggle() } }
            if open {
                ForEach(site.items) { TabRow(tab: $0, act: act) }.padding(.leading, 26)
            }
        }
        .padding(.vertical, 2)
        .confirmationDialog("Close all \(site.tabs) tabs of \(site.label)?", isPresented: $confirmClose) {
            Button("Close \(site.tabs) tabs", role: .destructive) { act(.close, site.items.map(\.id)) }
        } message: { Text("Pinned tabs are closed too. The browser's Reopen Closed Tab brings them back.") }
    }

    private var awakeDots: some View {
        HStack(spacing: 2) {
            ForEach(0..<min(site.tabs, 8), id: \.self) { i in
                Circle().fill(i < site.awake ? Theme.amber : Theme.color(.vscode).opacity(0.5)).frame(width: 6, height: 6)
            }
        }
        .help("amber = awake, blue = asleep")
    }
}

private struct TabRow: View {
    let tab: BrowserTab
    let act: (TabAction, [Int]) -> Void

    var body: some View {
        HStack(spacing: 8) {
            FavIcon(source: tab.favIcon, size: 14).opacity(tab.discarded ? 0.45 : 1)
            Text(tab.title.isEmpty ? "Untitled" : tab.title).font(.caption).lineLimit(1).truncationMode(.tail)
                .foregroundStyle(tab.discarded ? .secondary : .primary)
            if tab.active { Image(systemName: "eye.fill").font(.caption2).foregroundStyle(Theme.green).help("Visible tab") }
            if tab.pinned { Image(systemName: "pin.fill").font(.caption2).foregroundStyle(.secondary).help("Pinned") }
            if tab.audible { Image(systemName: "speaker.wave.2.fill").font(.caption2).foregroundStyle(Theme.amber).help("Playing audio") }
            if tab.discarded { Image(systemName: "moon.zzz.fill").font(.caption2).foregroundStyle(Theme.color(.vscode)).help("Asleep") }
            Spacer()
            if tab.lastAccessed > 0 {
                Text(Date(timeIntervalSince1970: tab.lastAccessed / 1000), format: .relative(presentation: .numeric))
                    .font(.caption2).foregroundStyle(.tertiary)
            }
            HStack(spacing: 2) {
                Button { act(.focus, [tab.id]) } label: { Image(systemName: "arrow.up.forward.app") }.help("Show this tab")
                Button { act(.reload, [tab.id]) } label: { Image(systemName: "arrow.clockwise") }.help("Reload")
                Button { act(.sleep, [tab.id]) } label: { Image(systemName: "moon.zzz") }.help("Sleep (free its memory)")
                    .disabled(tab.discarded || tab.active || tab.audible)
                Button(role: .destructive) { act(.close, [tab.id]) } label: { Image(systemName: "xmark") }.help("Close tab")
            }
            .buttonStyle(.borderless).controlSize(.small)
        }
        .padding(.vertical, 1)
    }
}

/// Site icon from the add-on: an inline data: image or an http(s) URL; a globe when there is none.
struct FavIcon: View {
    let source: String?
    var size: CGFloat = 16

    var body: some View {
        Group {
            if let source, source.hasPrefix("data:"), let img = Self.decode(source) {
                Image(nsImage: img).resizable()
            } else if let source, let url = URL(string: source), url.scheme?.hasPrefix("http") == true {
                AsyncImage(url: url) { phase in
                    if let image = phase.image { image.resizable() } else { placeholder }
                }
            } else {
                placeholder
            }
        }
        .frame(width: size, height: size)
        .clipShape(RoundedRectangle(cornerRadius: 3))
    }

    private var placeholder: some View { Image(systemName: "globe").resizable().foregroundStyle(.tertiary) }

    static func decode(_ dataURL: String) -> NSImage? {
        guard let comma = dataURL.firstIndex(of: ","), dataURL[..<comma].hasSuffix(";base64"),
              let data = Data(base64Encoded: String(dataURL[dataURL.index(after: comma)...])) else { return nil }
        return NSImage(data: data)
    }
}
