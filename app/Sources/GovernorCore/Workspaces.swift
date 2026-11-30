import Foundation

public struct WorkspaceSession: Codable, Sendable, Identifiable, Hashable {
    public let pid: Int
    public let host: String?
    public let tty: String?
    public let memoryMB: Double
    public let idleSec: Double?
    public let contextPct: Double?
    public let agents: Int
    public let costUsd: Double?
    public let model: String?
    public var id: Int { pid }
}

public struct WorkspaceServer: Codable, Sendable, Identifiable, Hashable {
    public let id: String
    public let name: String
    public let ports: [Int]
    public let pid: Int?
    public let containerId: String?
    public let memoryMB: Double
    public let orphan: String?
}

public struct WorkspaceTest: Codable, Sendable, Identifiable, Hashable {
    public let pid: Int
    public let command: String
    public let memoryMB: Double
    public var id: Int { pid }
}

public struct Workspace: Codable, Sendable, Identifiable, Hashable {
    public let root: String
    public let repo: String?
    public let branch: String?
    public let worktree: String?
    public let sessions: [WorkspaceSession]
    public let servers: [WorkspaceServer]
    public let containers: [WorkspaceServer]
    public let tests: [WorkspaceTest]
    public let memoryMB: Double
    public let diskMB: Double
    public let costUsd: Double
    public let maxContextPct: Double?
    public var id: String { root }

    public var title: String { repo ?? URL(fileURLWithPath: root).lastPathComponent }
    public var agents: Int { sessions.reduce(0) { $0 + $1.agents } }
    public var ports: [Int] { (servers + containers).flatMap(\.ports).sorted() }
    /// Something besides Claude sessions that "Stop everything" would stop.
    public var hasRunning: Bool { !servers.isEmpty || !containers.isEmpty || !tests.isEmpty }
    /// Window of its most recently active session.
    public var reveal: RevealTarget? {
        sessions.sorted { ($0.idleSec ?? .infinity) < ($1.idleSec ?? .infinity) }
            .lazy.compactMap { RevealTarget.for(host: $0.host, tty: $0.tty, cwd: self.root) }.first
    }
}

public struct WorkspaceStopResult: Codable, Sendable { public let stopped: [String] }
