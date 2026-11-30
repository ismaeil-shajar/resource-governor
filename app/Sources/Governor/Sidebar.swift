import SwiftUI

enum Section: String, CaseIterable, Identifiable, Hashable {
    case overview = "Overview", workspaces = "Workspaces", queue = "Queue", sessions = "Sessions", servers = "Servers", disk = "Disk", testdb = "Test databases", deskbridge = "DeskBridge",
         apps = "Apps", commands = "Commands"
    case limits = "Limits", heavy = "Heavy commands", history = "History", features = "Features"
    case guide = "Guide"

    var id: String { rawValue }

    static let main: [Section] = [.overview, .workspaces, .queue, .sessions, .servers, .disk, .testdb, .deskbridge, .apps, .commands]
    static let rules: [Section] = [.limits, .heavy, .history, .features]

    var symbol: String {
        switch self {
        case .overview: "gauge.with.dots.needle.67percent"
        case .queue: "list.number"
        case .sessions: "sparkles"
        case .workspaces: "square.stack.3d.up"
        case .servers: "network"
        case .disk: "internaldrive"
        case .testdb: "cylinder.split.1x2"
        case .apps: "square.grid.2x2"
        case .commands: "terminal"
        case .limits: "slider.horizontal.3"
        case .heavy: "scalemass"
        case .history: "clock.arrow.circlepath"
        case .deskbridge: "arrow.left.arrow.right"
        case .features: "switch.2"
        case .guide: "questionmark.circle"
        }
    }
}

struct Sidebar: View {
    @Binding var selection: Section
    var badges: [Section: Int] = [:]

    var body: some View {
        List(selection: $selection) {
            ForEach(Section.main) { s in
                Label(s.rawValue, systemImage: s.symbol)
                    .badge(badges[s] ?? 0)
                    .tag(s)
            }
            SwiftUI.Section("Rules") {
                ForEach(Section.rules) { s in
                    Label(s.rawValue, systemImage: s.symbol).tag(s)
                }
            }
            SwiftUI.Section("Help") {
                Label(Section.guide.rawValue, systemImage: Section.guide.symbol).tag(Section.guide)
            }
        }
        .listStyle(.sidebar)
        .navigationSplitViewColumnWidth(min: 170, ideal: 190)
    }
}
