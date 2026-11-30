import Foundation

public enum ServerGroup: String, Codable, Sendable, CaseIterable {
    case dev, tests, testContainers = "test-containers", docker, claude, apps, system

    public var title: String {
        switch self {
        case .dev: "Dev servers"
        case .tests: "Started by tests"
        case .testContainers: "Test containers"
        case .docker: "Docker"
        case .claude: "Claude & MCP"
        case .apps: "Apps"
        case .system: "System"
        }
    }

    /// Groups shown collapsed by default: rarely what you came to stop.
    public var collapsedByDefault: Bool { self == .claude || self == .apps || self == .system }
}

public struct ServerEntry: Codable, Sendable, Identifiable, Hashable {
    public let id: String
    public let kind: String
    public let group: ServerGroup
    public let name: String
    public let detail: String
    public let ports: [Int]
    public let localOnly: Bool
    public let pid: Int?
    public let containerId: String?
    public let cwd: String?
    public let repo: String?
    public let branch: String?
    public let worktree: String?
    public let host: String?
    public let tty: String?
    public let background: Bool
    public let claudePid: Int?
    public let memoryMB: Double
    public let cpu: Double
    public let uptimeSec: Int?
    public let project: String?
    public let suspended: Bool
    public let orphan: String?
    public let `protected`: Bool

    public var isContainer: Bool { kind == "container" }

    /// "web (main)", "svc · feat-x (feat/x)", or the folder name.
    public var place: String {
        let folder = cwd.map { URL(fileURLWithPath: $0).lastPathComponent }
        let base = repo ?? folder
        let tail = worktree.flatMap { $0 == base ? nil : $0 }
        let main = [base, tail].compactMap { $0 }.joined(separator: " · ")
        guard !main.isEmpty else { return project ?? "—" }
        return branch.map { "\(main) (\($0))" } ?? main
    }

    /// Repo name, else the folder name.
    public var folderName: String? { repo ?? cwd.map { URL(fileURLWithPath: $0).lastPathComponent } }

    /// Orca worktree, when it differs from the repo name.
    public var worktreeName: String? { worktree.flatMap { $0 == folderName ? nil : $0 } }

    /// "iTerm · ttys012", "Orca · background", "detached".
    public var runsIn: String {
        if isContainer { return "container" }
        let where_ = host ?? "detached"
        return background ? (host == nil ? where_ : "\(where_) · background") : "\(where_) · \(tty ?? "")"
    }

    /// How to bring the window that runs it to the front, if any.
    public var reveal: RevealTarget? { isContainer ? nil : RevealTarget.for(host: host, tty: tty, cwd: cwd) }
}

public enum RevealTarget: Equatable, Sendable {
    /// Select the Terminal / iTerm tab whose tty matches.
    case terminalTab(app: String, tty: String)
    /// Open (focus) the editor window for a folder.
    case openFolder(bundleID: String, path: String)
    case activate(app: String)

    /// Bring an app forward by bundle id (falls back to its name).
    case activateBundle(bundleID: String, name: String)

    /// Exact Terminal/iTerm tab by tty, the editor window for the folder, else the hosting app.
    public static func `for`(host: String?, tty: String?, cwd: String?) -> RevealTarget? {
        guard let host else { return nil }
        guard let entry = HostCatalog.byName[host] else { return .activate(app: host) }
        switch entry.style {
        case .tty: return tty.map { .terminalTab(app: host, tty: "/dev/\($0)") } ?? .activateBundle(bundleID: entry.bundleID, name: host)
        case .folder: return cwd.map { .openFolder(bundleID: entry.bundleID, path: $0) } ?? .activateBundle(bundleID: entry.bundleID, name: host)
        case .app: return .activateBundle(bundleID: entry.bundleID, name: host)
        }
    }
}

public struct ServersView: Codable, Sendable {
    public let servers: [ServerEntry]
    public let scannedAt: Double?
    public let docker: Bool
}

public enum ProcessAction: String, Sendable { case stop, kill, suspend, resume }
public enum ContainerAction: String, Sendable { case stop, restart, kill, remove }

public struct ServerSection: Identifiable, Sendable {
    public let group: ServerGroup
    public let servers: [ServerEntry]
    public var id: String { group.rawValue }
    public var memoryMB: Double { servers.reduce(0) { $0 + $1.memoryMB } }
}

public enum ServerSections {
    /// Non-empty groups in display order; `query` filters by port, name, repo, branch or command.
    public static func build(_ servers: [ServerEntry], query: String = "") -> [ServerSection] {
        let q = query.trimmingCharacters(in: .whitespaces).lowercased()
        let shown = q.isEmpty ? servers : servers.filter { s in
            s.ports.contains { String($0).hasPrefix(q) }
                || [s.name, s.detail, s.repo, s.branch, s.worktree, s.project, s.host].contains { $0?.lowercased().contains(q) ?? false }
        }
        return ServerGroup.allCases.compactMap { g in
            let list = shown.filter { $0.group == g }
            return list.isEmpty ? nil : ServerSection(group: g, servers: list)
        }
    }

    public static func orphans(_ servers: [ServerEntry]) -> [ServerEntry] { servers.filter { $0.orphan != nil } }
}
