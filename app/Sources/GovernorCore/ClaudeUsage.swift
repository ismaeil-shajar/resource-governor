import Foundation

public struct RateWindow: Codable, Sendable, Equatable {
    public let usedPct: Double
    /// Epoch milliseconds.
    public let resetsAt: Double?

    public init(usedPct: Double, resetsAt: Double?) { self.usedPct = usedPct; self.resetsAt = resetsAt }

    /// "resets in 40 min" / "resets in 3 h", nil when unknown or past.
    public func resetText(now: Date = .now) -> String? {
        guard let resetsAt else { return nil }
        let min = Int(((resetsAt / 1000) - now.timeIntervalSince1970) / 60)
        guard min >= 0 else { return nil }
        return min >= 120 ? "resets in \(min / 60) h" : "resets in \(min) min"
    }
}

public struct ClaudeLimits: Codable, Sendable, Equatable {
    public let fiveHour: RateWindow?
    public let sevenDay: RateWindow?
    public let updatedAt: Double?
}

public enum SuggestionLevel: String, Codable, Sendable { case info, warn, urgent }
public struct UsageSuggestion: Codable, Sendable, Equatable, Hashable {
    public let level: SuggestionLevel
    public let text: String
}

public struct SubagentInfo: Codable, Sendable, Equatable, Hashable {
    public let id: String
    public let type: String
    public let startedAt: Double
}

public struct ClaudeSessionUsage: Codable, Sendable, Identifiable, Equatable {
    public let sessionId: String
    public let pid: Int?
    public let cwd: String?
    public let model: String?
    public let contextPct: Double?
    public let contextSize: Double?
    public let costUsd: Double?
    public let agents: [SubagentInfo]
    public let compactions: Int
    public let suggestion: UsageSuggestion?
    public var id: String { sessionId }
}

public struct UsageView: Codable, Sendable {
    public let limits: ClaudeLimits
    public let sessions: [ClaudeSessionUsage]
    public let suggestions: [UsageSuggestion]

    public init(limits: ClaudeLimits, sessions: [ClaudeSessionUsage], suggestions: [UsageSuggestion]) {
        self.limits = limits; self.sessions = sessions; self.suggestions = suggestions
    }

    /// Usage reported for a Claude process (the most recently updated report wins when several share a pid).
    public func forPid(_ pid: Int) -> ClaudeSessionUsage? { sessions.first { $0.pid == pid } }

    /// True once any session has reported through the gov status line.
    public var isReporting: Bool { limits.updatedAt != nil || !sessions.isEmpty }
}
