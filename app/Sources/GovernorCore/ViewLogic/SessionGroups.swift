import Foundation

public struct SessionGroup: Identifiable, Sendable {
    public let id: String
    public let source: SessionSource
    public let title: String
    public let sessions: [Session]
    public var totalMB: Double { sessions.reduce(0) { $0 + $1.totalMB } }
}

public enum SessionGroups {
    /// Orca → one group per repo/worktree; VSCode and terminal → one group per repo. Sections Orca, VSCode, Terminal.
    public static func build(_ all: [Session]) -> [SessionGroup] {
        let order: [SessionSource] = [.orca, .vscode, .terminal]
        return order.flatMap { source -> [SessionGroup] in
            let list = all.filter { $0.source == source }
            let keyed = Dictionary(grouping: list) { title(for: $0) }
            return keyed.map { title, sessions in
                SessionGroup(id: "\(source.rawValue):\(title)", source: source, title: title,
                             sessions: sessions.sorted { $0.totalMB > $1.totalMB })
            }.sorted { $0.totalMB > $1.totalMB }
        }
    }

    static func title(for s: Session) -> String {
        let dir = s.cwd.map { URL(fileURLWithPath: $0).lastPathComponent }
        switch s.source {
        case .orca:
            let wt = s.worktree ?? dir ?? "Orca"
            return s.repo.map { "\($0) · \(wt)" } ?? wt
        case .vscode: return s.repo ?? dir ?? "VSCode"
        case .terminal: return s.repo ?? dir ?? "Terminal"
        }
    }
}
