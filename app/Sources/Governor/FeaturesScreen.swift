import SwiftUI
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
