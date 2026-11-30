import Foundation

/// Shared test databases (GET /v1/testdb).
public struct TestDbView: Codable, Sendable, Equatable {
    public struct Installed: Codable, Sendable, Equatable { public let postgres: String?; public let redis: String? }
    public struct Server: Codable, Sendable, Equatable { public let running: Bool; public let port: Int; public let version: String? }
    public struct Status: Codable, Sendable, Equatable {
        public let installed: Installed
        public let postgres: Server
        public let redis: Server
    }
    public struct Lease: Codable, Sendable, Equatable, Identifiable {
        public let id: String
        public let repo: String
        public let cwd: String
        public let pid: Int
        public let command: String
        public let database: String?
        public let redisIndex: Int?
        public let createdAt: Double
    }
    public struct Template: Codable, Sendable, Equatable, Identifiable {
        public let name: String
        public let repo: String
        public let createdAt: Double
        public let lastUsed: Double
        public var id: String { name }
    }

    public let enabled: Bool
    public let status: Status
    public let leases: [Lease]
    public let templates: [Template]
    public let disabledRepos: [String]

    /// One line for the screen header.
    public var headline: String {
        if status.installed.postgres == nil || status.installed.redis == nil { return "Postgres or Redis is not installed" }
        if !enabled { return "Off — e2e runs start their own containers" }
        if leases.isEmpty { return status.postgres.running ? "Ready — no test runs right now" : "Starts with the next e2e run" }
        return "\(leases.count) test run\(leases.count == 1 ? "" : "s") using shared databases"
    }

    /// What to install, if anything.
    public var missing: [String] {
        var m: [String] = []
        if status.installed.postgres == nil { m.append("brew install postgresql@18") }
        if status.installed.redis == nil { m.append("brew install redis") }
        return m
    }

    /// Lease's folder name (worktree), for the list.
    public static func place(_ l: Lease) -> String { URL(fileURLWithPath: l.cwd).lastPathComponent }
}
