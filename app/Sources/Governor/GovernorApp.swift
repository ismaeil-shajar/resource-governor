import SwiftUI
import AppKit
import GovernorCore

@main
struct GovernorApp: App {
    @State private var store: Store
    @State private var notifier: Notifier

    init() {
        // --demo: a fictional Mac (no daemon needed) — for screenshots and UI work. --capture <dir> implies it.
        let demo = CommandLine.arguments.contains("--demo") || ScreenCapture.outputDir != nil
        let store = Store(api: demo ? DemoGovernorAPI() : HTTPGovernorAPI())
        store.start()
        let notifier = Notifier(store: store)
        if !demo { notifier.start() }
        if let dir = ScreenCapture.outputDir { ScreenCapture.run(store: store, into: dir) }
        PaletteController.shared.install(store: store)
        if !demo { DispatchQueue.main.async { RewriteController.shared.install() } }   // ⌃⌥R + Services; NSApp is ready after init
        DockPolicy.start()
        _store = State(initialValue: store)
        _notifier = State(initialValue: notifier)
    }

    @AppStorage(AppearanceMode.key) private var appearanceRaw = AppearanceMode.default.rawValue
    private var appearance: AppearanceMode { AppearanceMode(rawValue: appearanceRaw) ?? .default }

    var body: some Scene {
        MenuBarExtra {
            MenuBarPopover(store: store).preferredColorScheme(appearance.colorScheme)
        } label: {
            MenuBarLabel(store: store)
        }
        .menuBarExtraStyle(.window)

        Window("Resource Governor", id: "main") {
            MainWindow(store: store)
                .frame(minWidth: 900, minHeight: 600)
                .preferredColorScheme(appearance.colorScheme)
        }
    }
}

struct MainWindow: View {
    let store: Store
    @State private var selection: Section = .overview
    /// The screen "?" was pressed on, so the guide opens there.
    @State private var guideFocus: Section?
    @State private var firstRunApps = false
    /// DMG install whose background service isn't set up yet.
    @State private var needsService = ServiceInstaller.bundledRoot != nil && !ServiceInstaller.isInstalled
    @AppStorage("askedHostApps") private var askedHostApps = false

    var body: some View {
        content
            // In the Dock and ⌘-Tab while the window is open; menu-bar only once it's closed.
            .onAppear { DockPolicy.windowOpened() }
            .onReceive(NotificationCenter.default.publisher(for: ScreenCapture.selectSection)) { note in
                if let raw = note.object as? String, let s = Section(rawValue: raw) { selection = s }
            }
            .toolbar {
                ToolbarItem(placement: .primaryAction) {
                    Button { guideFocus = selection == .guide ? nil : selection; selection = .guide } label: {
                        Label("Help", systemImage: "questionmark.circle")
                    }
                    .help("What can I do here? (Guide)")
                }
            }
            // First launch on this Mac: ask which terminals / editors Claude runs in.
            .task {
                guard !askedHostApps else { return }
                if let h = try? await store.api.hosts(), h.selected == nil { firstRunApps = true } else { askedHostApps = true }
            }
            .sheet(isPresented: $needsService) {
                ServiceSetupSheet { needsService = false }
            }
            .sheet(isPresented: $firstRunApps) {
                HostsSetup(api: store.api) { firstRunApps = false; askedHostApps = true }
            }
    }

    private var content: some View {
        NavigationSplitView {
            Sidebar(selection: $selection, badges: [
                .queue: store.queue?.waiting.count ?? 0,
                .sessions: store.snapshot?.claudeSessions ?? 0,
            ])
        } detail: {
            switch selection {
            case .overview: OverviewView(store: store)
            case .queue: QueueScreen(store: store)
            case .sessions: SessionsScreen(api: store.api)
            case .workspaces: WorkspacesScreen(api: store.api)
            case .servers: ServersScreen(api: store.api)
            case .disk: DiskScreen(api: store.api)
            case .testdb: TestDatabasesScreen(store: store)
            case .deskbridge: DeskBridgeScreen(store: store)
            case .features: FeaturesScreen(store: store)
            case .apps: AppsScreen(api: store.api, showBrowsers: store.features?.browserTabs ?? true)
            case .commands: CommandsScreen(api: store.api)
            case .limits: LimitsScreen(api: store.api, totalRamMB: store.snapshot?.totalRamMB ?? 18432)
            case .heavy: HeavyRulesScreen(api: store.api)
            case .history: HistoryScreen(api: store.api, totalMB: store.snapshot?.totalRamMB ?? 0)
            case .guide: GuideScreen(store: store, focus: guideFocus) { selection = $0 }
            }
        }
    }
}
