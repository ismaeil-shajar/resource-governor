import Foundation

public enum HostKind: String, Codable, Sendable { case terminal, editor, agent }

/// An app that can host Claude Code sessions, as the daemon reports it.
public struct HostApp: Codable, Sendable, Identifiable, Hashable {
    public let id: String
    public let name: String
    public let kind: HostKind
    public let bundleId: String
    /// "tty" (exact tab), "folder" (the folder's window) or "app".
    public let reveal: String
    public let installed: Bool
    public let running: Bool
    public let sessions: Int
}

public struct HostsView: Codable, Sendable {
    public let hosts: [HostApp]
    public let otherSessions: Int
    /// The apps the user said they use; nil until they've been asked.
    public let selected: [String]?

    /// Pre-ticked in the picker: apps with sessions now, then running or installed terminals/editors/agents.
    public var suggested: [String] {
        if let selected { return selected }
        return hosts.filter { $0.sessions > 0 || $0.running }.map(\.id)
    }
}

/// Mirror of the daemon's catalogue for revealing windows (names match the daemon's host names).
public enum HostCatalog {
    public enum Style: Sendable { case tty, folder, app }
    public static let byName: [String: (bundleID: String, style: Style)] = [
        "Terminal": ("com.apple.Terminal", .tty), "iTerm": ("com.googlecode.iterm2", .tty),
        "VS Code": ("com.microsoft.VSCode", .folder), "Cursor": ("com.todesktop.230313mzl4w4u92", .folder),
        "Windsurf": ("com.exafunction.windsurf", .folder), "Zed": ("dev.zed.Zed", .folder),
        "Orca": ("com.stablyai.orca", .app), "Claude": ("com.anthropic.claudefordesktop", .app),
        "Ghostty": ("com.mitchellh.ghostty", .app), "Warp": ("dev.warp.Warp-Stable", .app),
        "WezTerm": ("com.github.wez.wezterm", .app), "kitty": ("net.kovidgoyal.kitty", .app),
        "Alacritty": ("org.alacritty", .app), "Hyper": ("co.zeit.hyper", .app), "Tabby": ("org.tabby", .app),
        "Rio": ("com.raphaelamorim.rio", .app), "JetBrains IDE": ("com.jetbrains.intellij", .app),
    ]
}

/// Sessions of one host app, split per repo / worktree.
public struct HostSection: Identifiable, Sendable {
    public let id: String
    /// Nil = no known app (ssh, launchd, an unlisted terminal).
    public let hostId: String?
    public let name: String
    public let groups: [SessionGroup]
    public var count: Int { groups.reduce(0) { $0 + $1.sessions.count } }
    public var totalMB: Double { groups.reduce(0) { $0 + $1.totalMB } }
}

public enum HostSections {
    /// Apps the user picked come first, in their order; other apps with sessions next; unknown last ("Other").
    public static func build(_ all: [Session], selected: [String]?) -> [HostSection] {
        let byHost = Dictionary(grouping: all) { $0.hostId ?? legacyHostId($0) }
        let order = (selected ?? []) + byHost.keys.compactMap { $0 }.filter { !(selected ?? []).contains($0) }.sorted()
        var out: [HostSection] = []
        for id in order {
            guard let list = byHost[id], !list.isEmpty else { continue }
            out.append(HostSection(id: id, hostId: id, name: list.first?.host ?? id, groups: groups(list)))
        }
        if let rest = byHost[nil], !rest.isEmpty {
            out.append(HostSection(id: "other", hostId: nil, name: "Other (ssh, background, unlisted apps)", groups: groups(rest)))
        }
        return out
    }

    /// Older daemons only say orca / vscode / terminal.
    static func legacyHostId(_ s: Session) -> String? {
        if s.host != nil { return nil }
        switch s.source { case .orca: return "orca"; case .vscode: return "vscode"; case .terminal: return nil }
    }

    static func groups(_ list: [Session]) -> [SessionGroup] {
        Dictionary(grouping: list) { title(for: $0) }.map { title, sessions in
            SessionGroup(id: title, source: sessions[0].source, title: title, sessions: sessions.sorted { $0.totalMB > $1.totalMB })
        }.sorted { $0.totalMB > $1.totalMB }
    }

    /// "repo · worktree", "repo", or the folder name.
    public static func title(for s: Session) -> String {
        let dir = s.cwd.map { URL(fileURLWithPath: $0).lastPathComponent }
        let base = s.repo ?? dir ?? "—"
        if let wt = s.worktree, wt != base { return "\(base) · \(wt)" }
        return base
    }
}
