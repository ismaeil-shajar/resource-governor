import Foundation

public enum Pressure: String, Codable, Sendable { case normal, warn, critical }

public enum FamilyID: String, Codable, CaseIterable, Sendable {
    case tests, mcp
    case claudeCLI = "claude-cli"
    case claudeVSCode = "claude-vscode"
    case vscode, orca, docker, kiri, browsers, security, macos, other

    /// A group the app doesn't know yet (newer daemon) shows as "other" instead of failing the whole snapshot.
    public init(from decoder: Decoder) throws {
        self = FamilyID(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .other
    }
}

public struct FamilyUsage: Codable, Hashable, Sendable {
    public let family: FamilyID
    public let processCount: Int
    public let footprintMB: Double
}

public struct ProcessUsage: Codable, Hashable, Identifiable, Sendable {
    public let pid: Int
    public let ppid: Int
    public let footprintMB: Double
    public let compressedMB: Double
    public let args: String
    public let family: FamilyID
    public var id: Int { pid }
}

public struct Snapshot: Codable, Sendable {
    public let ts: Double
    public let totalRamMB: Double
    public let pressure: Pressure
    public let swapUsedMB: Double
    public let swapTotalMB: Double
    public let freeMB: Double
    public let compressorMB: Double
    public let usedMB: Double
    public let families: [FamilyUsage]
    public let top: [ProcessUsage]
    public let claudeSessions: Int

    public init(ts: Double, totalRamMB: Double, pressure: Pressure, swapUsedMB: Double, swapTotalMB: Double,
                freeMB: Double, compressorMB: Double, usedMB: Double, families: [FamilyUsage],
                top: [ProcessUsage], claudeSessions: Int) {
        self.ts = ts; self.totalRamMB = totalRamMB; self.pressure = pressure
        self.swapUsedMB = swapUsedMB; self.swapTotalMB = swapTotalMB; self.freeMB = freeMB
        self.compressorMB = compressorMB; self.usedMB = usedMB; self.families = families
        self.top = top; self.claudeSessions = claudeSessions
    }
}

public struct HistoryPoint: Codable, Sendable, Identifiable {
    public let ts: Double
    public let pressure: Pressure
    public let usedMB: Double
    public let swapUsedMB: Double
    public var id: Double { ts }

    public init(ts: Double, pressure: Pressure, usedMB: Double, swapUsedMB: Double) {
        self.ts = ts; self.pressure = pressure; self.usedMB = usedMB; self.swapUsedMB = swapUsedMB
    }
}

public enum JobState: String, Codable, Sendable { case queued, admitted, running, reserved, done, cancelled }

public struct Job: Codable, Identifiable, Sendable, Hashable {
    public let id: String
    public let command: String
    public let cwd: String
    public let signature: String
    public let state: JobState
    public let enqueuedAt: Double
    public let predictedMB: Double
    public let peakMB: Double
    public let position: Int?
    public let seq: Int?
    public let session: String?
    public let repo: String?
    public let admittedAt: Double?
    public let reservedUntil: Double?
    public let forced: Bool?
}

public struct ExternalProc: Codable, Sendable, Hashable, Identifiable {
    public let pid: Int
    public let args: String
    public let footprintMB: Double
    public var id: Int { pid }
}

public struct QueueView: Codable, Sendable {
    public let running: [Job]
    public let waiting: [Job]
    public let externalHeavy: Int
    public let paused: Bool
    /// Phase 4+: test runs started outside the governor, and free memory after the safety margin.
    public let external: [ExternalProc]
    public let headroomMB: Double?

    public init(running: [Job], waiting: [Job], externalHeavy: Int, paused: Bool,
                external: [ExternalProc] = [], headroomMB: Double? = nil) {
        self.running = running; self.waiting = waiting; self.externalHeavy = externalHeavy; self.paused = paused
        self.external = external; self.headroomMB = headroomMB
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        running = try c.decode([Job].self, forKey: .running)
        waiting = try c.decode([Job].self, forKey: .waiting)
        externalHeavy = try c.decode(Int.self, forKey: .externalHeavy)
        paused = try c.decode(Bool.self, forKey: .paused)
        external = try c.decodeIfPresent([ExternalProc].self, forKey: .external) ?? []
        headroomMB = try c.decodeIfPresent(Double.self, forKey: .headroomMB)
    }
}
