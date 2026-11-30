import Foundation

public enum SessionSource: String, Codable, Sendable { case orca, vscode, terminal }

public struct Session: Codable, Sendable, Identifiable, Hashable {
    public let pid: Int
    public let source: SessionSource
    public let cwd: String?
    public let repo: String?
    public let worktree: String?
    public let selfMB, mcpMB, jobsMB, otherMB, totalMB: Double
    public let idleSec: Double?
    /// Controlling terminal and hosting app (newer daemons only).
    public var tty: String? = nil
    public var host: String? = nil
    /// Host catalogue id ("ghostty", "cursor"…), its kind, and what runs in between ("tmux", "Neovim").
    public var hostId: String? = nil
    public var hostKind: String? = nil
    public var via: [String]? = nil
    public var branch: String? = nil
    public var id: Int { pid }

    public var reveal: RevealTarget? { RevealTarget.for(host: host, tty: tty, cwd: cwd) }

    public init(pid: Int, source: SessionSource, cwd: String?, repo: String?, worktree: String?,
                selfMB: Double, mcpMB: Double = 0, jobsMB: Double = 0, otherMB: Double = 0, totalMB: Double, idleSec: Double?) {
        self.pid = pid; self.source = source; self.cwd = cwd; self.repo = repo; self.worktree = worktree
        self.selfMB = selfMB; self.mcpMB = mcpMB; self.jobsMB = jobsMB; self.otherMB = otherMB; self.totalMB = totalMB
        self.idleSec = idleSec
    }
}

public struct AppFamily: Codable, Sendable, Identifiable {
    public let family: FamilyID
    public let processCount: Int
    public let footprintMB, compressedMB: Double
    public let processes: [ProcessUsage]
    public var id: FamilyID { family }
}

/// One application with all its helper processes summed.
public struct TopApp: Codable, Sendable, Identifiable, Hashable {
    public let bundlePath: String
    public let name: String
    public let memoryMB: Double
    public let cpu: Double
    public let processCount: Int
    public let mainPid: Int
    public let family: FamilyID
    public let `protected`: Bool
    public var id: String { bundlePath }
}

public struct Profile: Codable, Sendable, Identifiable, Hashable {
    public let signature: String
    public let p90MB: Double
    public let runs: Int
    public let lastSeen: Double
    public let avgDurationMs: Double
    public let pinned: Bool
    public let runs7d: Int
    public let trendPct: Double?
    public let lastPeakMB: Double
    public var id: String { signature }

    public init(signature: String, p90MB: Double = 0, runs: Int = 0, lastSeen: Double = 0, avgDurationMs: Double = 0,
                pinned: Bool = false, runs7d: Int = 0, trendPct: Double? = nil, lastPeakMB: Double = 0) {
        self.signature = signature; self.p90MB = p90MB; self.runs = runs; self.lastSeen = lastSeen
        self.avgDurationMs = avgDurationMs; self.pinned = pinned; self.runs7d = runs7d; self.trendPct = trendPct
        self.lastPeakMB = lastPeakMB
    }
}

public struct Limits: Codable, Sendable, Equatable {
    public var paused: Bool
    public var capNormal, capPressured: Int
    public var safetyMB, defaultEstimateMB: Double
    public var maxWaitSec: Int

    public init(paused: Bool = false, capNormal: Int = 2, capPressured: Int = 1, safetyMB: Double = 1024,
                defaultEstimateMB: Double = 2048, maxWaitSec: Int = 540) {
        self.paused = paused; self.capNormal = capNormal; self.capPressured = capPressured
        self.safetyMB = safetyMB; self.defaultEstimateMB = defaultEstimateMB; self.maxWaitSec = maxWaitSec
    }
}

/// Only non-nil fields are sent.
public struct LimitsPatch: Encodable, Sendable, Equatable {
    public var paused: Bool?
    public var capNormal, capPressured: Int?
    public var safetyMB, defaultEstimateMB: Double?
    public var maxWaitSec: Int?

    public init(paused: Bool? = nil, capNormal: Int? = nil, capPressured: Int? = nil, safetyMB: Double? = nil,
                defaultEstimateMB: Double? = nil, maxWaitSec: Int? = nil) {
        self.paused = paused; self.capNormal = capNormal; self.capPressured = capPressured
        self.safetyMB = safetyMB; self.defaultEstimateMB = defaultEstimateMB; self.maxWaitSec = maxWaitSec
    }
}

public struct HeavyRule: Codable, Sendable, Identifiable, Equatable {
    public var id: String
    public var pattern: String
    public var enabled: Bool
    public var builtin: Bool
    public var description: String

    public init(id: String, pattern: String, enabled: Bool = true, builtin: Bool = false, description: String = "") {
        self.id = id; self.pattern = pattern; self.enabled = enabled; self.builtin = builtin; self.description = description
    }
}

public struct HeavyRulesResponse: Codable, Sendable {
    public let rules: [HeavyRule]
    public let hookPrefixes: [String]
}

public struct RuleTestResult: Codable, Sendable, Equatable {
    public let heavy: Bool
    public let ruleId: String?
    public let signature: String
    public let interceptedByHook: Bool
}

public struct MinutePoint: Codable, Sendable, Identifiable, Equatable {
    public let ts: Double
    public let pressure: Pressure
    public let usedMB, swapUsedMB: Double
    public var id: Double { ts }

    public init(ts: Double, pressure: Pressure, usedMB: Double, swapUsedMB: Double = 0) {
        self.ts = ts; self.pressure = pressure; self.usedMB = usedMB; self.swapUsedMB = swapUsedMB
    }
}

public enum JobEventKind: String, Codable, Sendable {
    case queued, admitted, started, finished, reserved, resumed, cancelled, expired, moved, unknown
    case runNow = "run_now"

    public init(from decoder: Decoder) throws {
        self = JobEventKind(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .unknown
    }
}

public struct JobEventDetail: Codable, Sendable, Equatable {
    public let exitCode: Int?
    public let peakMB: Double?
    public let waitedMs: Double?
    public let position: Int?

    public init(exitCode: Int? = nil, peakMB: Double? = nil, waitedMs: Double? = nil, position: Int? = nil) {
        self.exitCode = exitCode; self.peakMB = peakMB; self.waitedMs = waitedMs; self.position = position
    }
}

public struct JobEvent: Codable, Sendable, Identifiable, Equatable {
    public let ts: Double
    public let jobId, signature, repo, cwd, session: String
    public let kind: JobEventKind
    public let detail: JobEventDetail?
    public var id: String { "\(jobId)-\(kind.rawValue)-\(ts)" }

    public init(ts: Double, jobId: String, kind: JobEventKind, signature: String = "r::cmd", repo: String = "r",
                cwd: String = "/w", session: String = "s", detail: JobEventDetail? = nil) {
        self.ts = ts; self.jobId = jobId; self.kind = kind; self.signature = signature; self.repo = repo
        self.cwd = cwd; self.session = session; self.detail = detail
    }
}

public enum MoveDirection: String, Codable, Sendable { case up, down, top }

public enum EngineID: String, Codable, Sendable {
    case docker, kiri, other
    public init(from decoder: Decoder) throws {
        self = EngineID(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .other
    }
}

public struct ContainerEngine: Codable, Sendable, Identifiable {
    public let id: EngineID
    public let name: String
    public let running: Bool
    public let footprintMB: Double

    public init(id: EngineID, name: String, running: Bool, footprintMB: Double) {
        self.id = id; self.name = name; self.running = running; self.footprintMB = footprintMB
    }
}

/// Which container engine the docker CLI and Testcontainers use, each engine's memory, and advice.
public struct EngineStatus: Codable, Sendable {
    public let cliEngine: EngineID
    public let testcontainersEngine: EngineID
    public let engines: [ContainerEngine]
    public let warning: String?

    public init(cliEngine: EngineID, testcontainersEngine: EngineID, engines: [ContainerEngine], warning: String?) {
        self.cliEngine = cliEngine; self.testcontainersEngine = testcontainersEngine; self.engines = engines; self.warning = warning
    }
}

/// A running test command (top-level test process) and where it came from.
public struct TestRun: Codable, Sendable, Identifiable {
    public let pid: Int
    public let command: String
    public let source: SessionSource
    public let worktree: String?
    public let claudePid: Int?
    public let cwd: String?
    public let repo: String?
    public let memoryMB: Double
    public let processCount: Int
    public var id: Int { pid }

    /// "Orca · repo · worktree", "VSCode · folder", "Terminal · repo".
    public var place: String {
        let dir = cwd.map { URL(fileURLWithPath: $0).lastPathComponent }
        let label = switch source { case .orca: "Orca"; case .vscode: "VSCode"; case .terminal: "Terminal" }
        let tail = worktree ?? (repo == dir ? nil : dir)
        return [label, repo, tail].compactMap { $0 }.joined(separator: " · ")
    }

    public var startedBy: String? { claudePid.map { "Claude session \($0)" } }
}

public struct BrowserTab: Codable, Sendable, Identifiable, Hashable {
    public let id: Int
    public let windowId: Int
    public let title: String
    public let favIcon: String?
    public let active, pinned, audible, discarded: Bool
    /// Epoch ms (0 = unknown).
    public let lastAccessed: Double
}

public enum TabAction: String, Sendable { case sleep, close, reload, focus }

public struct BrowserSite: Codable, Sendable, Identifiable, Hashable {
    public let host: String
    public let container: String?
    public let tabs: Int
    public let awake: Int
    /// Newer daemons: the site's favicon and its tabs (most recent first).
    public var favIcon: String? = nil
    public var items: [BrowserTab] = []

    private enum CodingKeys: String, CodingKey { case host, container, tabs, awake, favIcon, items }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        host = try c.decode(String.self, forKey: .host)
        container = try c.decodeIfPresent(String.self, forKey: .container)
        tabs = try c.decode(Int.self, forKey: .tabs)
        awake = try c.decode(Int.self, forKey: .awake)
        favIcon = try c.decodeIfPresent(String.self, forKey: .favIcon)
        items = try c.decodeIfPresent([BrowserTab].self, forKey: .items) ?? []
    }
    public var id: String { "\(host)|\(container ?? "")" }
    /// "host · container"
    public var label: String { [host, container].compactMap { $0 }.joined(separator: " · ") }
}

public struct BrowserInfo: Codable, Sendable, Identifiable {
    public let id: String
    public let name: String
    public let connected: Bool
    public let lastReport: Double?
    public let memoryMB: Double
    public let processCount: Int
    public let tabs, awake, asleep: Int
    public let sites: [BrowserSite]

    public var tabSummary: String {
        connected ? "\(tabs) tabs · \(awake) awake · \(asleep) asleep" : "add-on not connected"
    }
}

public struct BrowserSettings: Codable, Sendable, Equatable {
    public var autoSleepMinutes: Int
    public var neverSleep: [String]
}

public struct BrowsersView: Codable, Sendable {
    public let browsers: [BrowserInfo]
    public let settings: BrowserSettings
}

/// Optional parts of Governor (GET/PATCH /v1/features).
public struct FeatureFlags: Codable, Sendable, Equatable {
    public var deskbridge: Bool
    public var kiri: Bool
    public var browserTabs: Bool
    /// e2e runs lease a database on Governor's shared Postgres/Redis instead of starting containers.
    public var testdb: Bool

    public init(deskbridge: Bool, kiri: Bool, browserTabs: Bool, testdb: Bool = false) {
        self.deskbridge = deskbridge; self.kiri = kiri; self.browserTabs = browserTabs; self.testdb = testdb
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        deskbridge = try c.decode(Bool.self, forKey: .deskbridge)
        kiri = try c.decode(Bool.self, forKey: .kiri)
        browserTabs = try c.decode(Bool.self, forKey: .browserTabs)
        // Older daemons don't send it.
        testdb = try c.decodeIfPresent(Bool.self, forKey: .testdb) ?? false
    }
}

/// DeskBridge link state (GET /v1/bridge).
public struct BridgeStatus: Codable, Sendable, Equatable {
    public let host: String
    public let connected: Bool
    public let error: String
    public let time: Double?
    public let paused: Bool
    public let socksPort: Int
    /// DeskBridge is switched on (Governor is the Mac side; there is no other Mac app).
    public let enabled: Bool

    public init(host: String, connected: Bool, error: String, time: Double?, paused: Bool, socksPort: Int, enabled: Bool) {
        self.host = host; self.connected = connected; self.error = error; self.time = time; self.paused = paused
        self.socksPort = socksPort; self.enabled = enabled
    }

    public var headline: String {
        if host.isEmpty { return "Not set up" }
        return connected ? "Connected to \(host)" : "Not connected to \(host)"
    }
}

public extension EngineStatus {
    /// Engines to show: Kiri only when its feature is on.
    func visible(kiri: Bool) -> [ContainerEngine] { engines.filter { kiri || $0.id != .kiri } }
}

/// The ⇄ next to the memory % in the menu bar.
public enum BridgeIndicator: Equatable, Sendable {
    case connected, disconnected, hidden

    public static func of(features: FeatureFlags?, bridge: BridgeStatus?) -> BridgeIndicator {
        guard features?.deskbridge == true, let bridge else { return .hidden }
        return bridge.connected ? .connected : .disconnected
    }

    /// Appended to the menu-bar text (one line only — macOS drops extra views there). Same words as the old DeskBridge app.
    public func menuSuffix(paused: Bool) -> String {
        switch self {
        case .connected: paused ? " ⇄ paused" : " ⇄"
        case .disconnected: " ⇄ off"
        case .hidden: ""
        }
    }
}

public extension BridgeStatus {
    /// "connected 2h 14m" — status.json's time is written when the link comes up.
    func connectedFor(now: Date = .now) -> String? {
        guard connected, let time else { return nil }
        return "connected \(Format.duration(now.timeIntervalSince1970 - time))"
    }
}
