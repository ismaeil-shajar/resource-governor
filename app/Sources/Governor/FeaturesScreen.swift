import SwiftUI
import ApplicationServices
import GovernorCore

/// Optional parts of Governor.
struct FeaturesScreen: View {
    let store: Store
    @AppStorage(AppearanceMode.key) private var appearanceRaw = AppearanceMode.default.rawValue

    var body: some View {
        Form {
            SwiftUI.Section {
                Picker(selection: $appearanceRaw) {
                    ForEach(AppearanceMode.allCases, id: \.rawValue) { Text($0.label).tag($0.rawValue) }
                } label: {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Appearance")
                        Text("Window and menu-bar popover.").font(.caption).foregroundStyle(.secondary)
                    }
                }
                .pickerStyle(.segmented)
                .onChange(of: appearanceRaw) { _, raw in (AppearanceMode(rawValue: raw) ?? .default).apply() }
            }
            RewriteSettings()
            if let f = store.features {
                SwiftUI.Section {
                    toggle("DeskBridge", "Link to your Linux machine: clipboard, links, VS Code, files, terminal and the VPN proxy.",
                           f.deskbridge) { on in
                        var n = f; n.deskbridge = on
                        Task { await store.setFeatures(n) }
                    }
                    toggle("Kiri container engine", "Show Kiri next to Docker Desktop in Container engines (memory, which engine docker and Testcontainers use).",
                           f.kiri) { on in var n = f; n.kiri = on; Task { await store.setFeatures(n) } }
                    toggle("Browser tabs", "Browsers panel in Apps: tabs per site from the Governor Tabs add-on, sleep inactive tabs.",
                           f.browserTabs) { on in var n = f; n.browserTabs = on; Task { await store.setFeatures(n) } }
                    toggle("Shared test databases", "e2e runs lease a database on Governor's own Postgres + Redis instead of starting Docker containers (see Test databases).",
                           f.testdb) { on in var n = f; n.testdb = on; Task { await store.setFeatures(n) } }
                } footer: {
                    Text("Turning a feature off hides it and stops what it runs; nothing is deleted.").font(.caption).foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            } else {
                ProgressView()
            }
        }
        .formStyle(.grouped)
        .navigationTitle("Features")
    }

    private func toggle(_ title: String, _ detail: String, _ value: Bool, _ set: @escaping (Bool) -> Void) -> some View {
        Toggle(isOn: Binding(get: { value }, set: set)) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                Text(detail).font(.caption).foregroundStyle(.secondary)
            }
        }
    }
}

/// Rewrite with Claude: on/off, default tone, Accessibility and Claude CLI status. Stored in the app (not the service).
private struct RewriteSettings: View {
    @AppStorage(RewriteController.enabledKey) private var enabled = true
    @AppStorage(RewriteStyle.storageKey) private var styleRaw = RewriteStyle.default.rawValue
    @State private var trusted = AXIsProcessTrusted()
    @State private var claude = ClaudeLocator.find()

    var body: some View {
        SwiftUI.Section {
            Toggle(isOn: $enabled) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Rewrite with Claude")
                    Text("Select text in any app, press ⌃⌥R: Claude Haiku rewrites it in a tone; ↩ replaces it, ⇧⌘C copies. Also in right-click → Services.")
                        .font(.caption).foregroundStyle(.secondary)
                }
            }
            .onChange(of: enabled) { _, _ in RewriteController.shared.applyEnabled() }
            if enabled {
                Picker("Tone ⌃⌥R starts with", selection: $styleRaw) {
                    ForEach(RewriteStyle.allCases) { Text($0.label).tag($0.rawValue) }
                }
                LabeledContent("Accessibility") {
                    if trusted {
                        Label("Allowed", systemImage: "checkmark.circle.fill").foregroundStyle(Theme.green)
                    } else {
                        Button("Allow…") { RewriteAccess.request() }
                    }
                }
                LabeledContent("Claude Code CLI") {
                    if let claude {
                        Text(claude).font(.caption.monospaced()).foregroundStyle(.secondary).textSelection(.enabled)
                    } else {
                        Text("Not found — install Claude Code and sign in with `claude`").font(.caption).foregroundStyle(Theme.red)
                    }
                }
            }
        } footer: {
            Text("Uses your own Claude Code sign-in (claude -p --model haiku, no tools, nothing saved). Accessibility lets ⌃⌥R copy the selection and paste the result; your clipboard is put back afterwards.")
                .font(.caption).foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .leading)
        }
        .onReceive(Timer.publish(every: 2, on: .main, in: .common).autoconnect()) { _ in trusted = AXIsProcessTrusted() }
    }
}
