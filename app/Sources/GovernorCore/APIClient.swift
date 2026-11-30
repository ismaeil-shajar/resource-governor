import Foundation

public enum GovernorError: Error, Equatable {
    case unauthorized, unreachable, badResponse
    /// 503 from the daemon; the code is "warming_up" or "stale".
    case unavailable(String)
    /// 400 with the daemon's error code and the offending field or rule id.
    case badRequest(code: String, field: String?)
    /// 404 — usually a daemon older than the app.
    case notFound
    /// 409 with the daemon's error code (e.g. "not_waiting").
    case conflict(String)
    /// 403 — the daemon refuses (e.g. "protected" system process, "not_permitted" another user's process).
    case forbidden(String)
}

/// Text shown to the user for an API error.
public func errorMessage(_ error: Error) -> String {
    switch error as? GovernorError {
    case .conflict("not_waiting"): return "That job is no longer waiting"
    case .conflict("not_a_test"): return "That process is no longer a running test"
    case .conflict("changed"): return "That process changed (its pid was reused) — refresh and try again"
    case .conflict("docker_failed"): return "Docker refused the action"
    case .conflict("in_use"): return "Something is running from that folder — stop it first"
    case .conflict("failed"): return "Couldn't free it — see the daemon log"
    case .conflict(let code): return "Refused: \(code)"
    case .forbidden("protected"): return "That is a system process — Governor won't signal it"
    case .forbidden("not_permitted"): return "That process belongs to another user"
    case .forbidden(let code): return "Refused: \(code)"
    case .badRequest("unsafe", let id): return "Pattern \(id ?? "") could backtrack catastrophically"
    case .badRequest("invalid", let id): return "Pattern \(id ?? "") is not a valid regular expression"
    case .badRequest("matches_everything", let id): return "Pattern \(id ?? "") matches every command"
    case .badRequest("too_long", let id): return "Pattern \(id ?? "") is too long (max 300)"
    case .badRequest("builtin_readonly", let id): return "Built-in rule \(id ?? "") can only be turned on or off"
    case .badRequest("duplicate_id", let id): return "Two rules share the id \(id ?? "")"
    case .badRequest("out_of_range", let f): return "\(f ?? "value") is out of range"
    case .badRequest(let code, _): return "Rejected: \(code)"
    case .notFound: return "Needs a newer governor daemon"
    case .unreachable: return "Governor offline"
    case .unauthorized: return "Auth error — reinstall the daemon (scripts/install-daemon.sh)"
    case .unavailable("stale"): return "Sampling stalled — numbers may be out of date"
    case .unavailable: return "Collecting first sample…"
    case .badResponse: return "Unexpected response from the governor"
    case nil: return error.localizedDescription
    }
}

public protocol GovernorAPI: Sendable {
    func health() async throws -> Bool
    func snapshot() async throws -> Snapshot
    func history(minutes: Int) async throws -> [HistoryPoint]
    func queue() async throws -> QueueView
    func setPaused(_ paused: Bool) async throws
    // Phase 4 screens
    func sessions() async throws -> [Session]
    func apps() async throws -> [AppFamily]
    /// Applications with their helpers summed, largest first.
    func topApps() async throws -> [TopApp]
    func profiles() async throws -> [Profile]
    func setPinned(_ signature: String, _ pinned: Bool) async throws
    func limits() async throws -> Limits
    func updateLimits(_ patch: LimitsPatch) async throws -> Limits
    func heavyRules() async throws -> HeavyRulesResponse
    func saveHeavyRules(_ rules: [HeavyRule]) async throws -> [HeavyRule]
    func testHeavyRule(_ command: String) async throws -> RuleTestResult
    func timeline(hours: Int) async throws -> [MinutePoint]
    func jobEvents(hours: Int, limit: Int) async throws -> [JobEvent]
    func runNow(_ id: String) async throws -> Job
    func moveJob(_ id: String, _ to: MoveDirection) async throws -> Job
    func cancelJob(_ id: String) async throws -> Job
    func engines() async throws -> EngineStatus
    func tests() async throws -> [TestRun]
    func stopTest(_ pid: Int, force: Bool) async throws
    func stopAllTests(force: Bool) async throws -> [Int]
    func browsers() async throws -> BrowsersView
    /// Sleep every inactive tab (site == nil) or one site's tabs.
    func sleepTabs(browser: String, site: BrowserSite?) async throws -> Int
    func setBrowserSettings(_ s: BrowserSettings) async throws -> BrowserSettings
    /// Close / reload / focus / sleep specific tabs (the add-on runs it within ~2 s). Returns how many were queued.
    func tabAction(browser: String, _ action: TabAction, tabIds: [Int]) async throws -> Int
    func browserKey() async throws -> String
    func features() async throws -> FeatureFlags
    func setFeatures(_ f: FeatureFlags) async throws -> FeatureFlags
    func bridge() async throws -> BridgeStatus
    /// Run a DeskBridge action (send-url, toggle-pause, setup, code, files, terminal, browser).
    func bridgeAction(_ action: String, _ args: [String: String]) async throws -> BridgeActionResult
    // Servers screen + generic process actions
    func servers(fresh: Bool) async throws -> ServersView
    /// Signal a process tree. `expectArgs` (its command line) guards against a reused pid.
    func processAction(_ pid: Int, _ action: ProcessAction, expectArgs: String?) async throws
    func containerAction(_ id: String, _ action: ContainerAction) async throws
    /// Claude limits and per-session context / agents (from the gov status line and plugin hooks).
    func claudeUsage() async throws -> UsageView
    /// Apps that host Claude sessions (installed / running / sessions) and the user's selection.
    func hosts() async throws -> HostsView
    func setHosts(_ selected: [String]) async throws -> HostsView
    /// One entry per repo worktree with everything running in it.
    func workspaces() async throws -> [Workspace]
    /// Stop servers, containers and tests in a workspace (and its Claude sessions when asked).
    func stopWorkspace(_ root: String, sessions: Bool) async throws -> [String]
    // Disk
    func disk() async throws -> DiskView
    func testdb() async throws -> TestDbView
    /// action: release (id), repo (repo + enabled), stop, reset-templates
    func testdbAction(_ action: String, id: String?, repo: String?, enabled: Bool?) async throws
    func scanDisk() async throws
    func freeDisk(_ id: String) async throws -> DiskFreeResult
}

public struct BridgeActionResult: Codable, Sendable { public let ok: Bool; public let message: String }

/// Fakes override only what a test needs; anything else behaves like an older daemon.
public extension GovernorAPI {
    func sessions() async throws -> [Session] { throw GovernorError.notFound }
    func apps() async throws -> [AppFamily] { throw GovernorError.notFound }
    func topApps() async throws -> [TopApp] { throw GovernorError.notFound }
    func profiles() async throws -> [Profile] { throw GovernorError.notFound }
    func setPinned(_ signature: String, _ pinned: Bool) async throws { throw GovernorError.notFound }
    func limits() async throws -> Limits { throw GovernorError.notFound }
    func updateLimits(_ patch: LimitsPatch) async throws -> Limits { throw GovernorError.notFound }
    func heavyRules() async throws -> HeavyRulesResponse { throw GovernorError.notFound }
    func saveHeavyRules(_ rules: [HeavyRule]) async throws -> [HeavyRule] { throw GovernorError.notFound }
    func testHeavyRule(_ command: String) async throws -> RuleTestResult { throw GovernorError.notFound }
    func timeline(hours: Int) async throws -> [MinutePoint] { throw GovernorError.notFound }
    func jobEvents(hours: Int, limit: Int) async throws -> [JobEvent] { throw GovernorError.notFound }
    func runNow(_ id: String) async throws -> Job { throw GovernorError.notFound }
    func moveJob(_ id: String, _ to: MoveDirection) async throws -> Job { throw GovernorError.notFound }
    func cancelJob(_ id: String) async throws -> Job { throw GovernorError.notFound }
    func engines() async throws -> EngineStatus { throw GovernorError.notFound }
    func tests() async throws -> [TestRun] { throw GovernorError.notFound }
    func stopTest(_ pid: Int, force: Bool) async throws { throw GovernorError.notFound }
    func stopAllTests(force: Bool) async throws -> [Int] { throw GovernorError.notFound }
    func browsers() async throws -> BrowsersView { throw GovernorError.notFound }
    func sleepTabs(browser: String, site: BrowserSite?) async throws -> Int { throw GovernorError.notFound }
    func setBrowserSettings(_ s: BrowserSettings) async throws -> BrowserSettings { throw GovernorError.notFound }
    func tabAction(browser: String, _ action: TabAction, tabIds: [Int]) async throws -> Int { throw GovernorError.notFound }
    func browserKey() async throws -> String { throw GovernorError.notFound }
    func features() async throws -> FeatureFlags { throw GovernorError.notFound }
    func setFeatures(_ f: FeatureFlags) async throws -> FeatureFlags { throw GovernorError.notFound }
    func bridge() async throws -> BridgeStatus { throw GovernorError.notFound }
    func bridgeAction(_ action: String, _ args: [String: String]) async throws -> BridgeActionResult { throw GovernorError.notFound }
    func servers(fresh: Bool) async throws -> ServersView { throw GovernorError.notFound }
    func processAction(_ pid: Int, _ action: ProcessAction, expectArgs: String?) async throws { throw GovernorError.notFound }
    func containerAction(_ id: String, _ action: ContainerAction) async throws { throw GovernorError.notFound }
    func claudeUsage() async throws -> UsageView { throw GovernorError.notFound }
    func hosts() async throws -> HostsView { throw GovernorError.notFound }
    func setHosts(_ selected: [String]) async throws -> HostsView { throw GovernorError.notFound }
    func workspaces() async throws -> [Workspace] { throw GovernorError.notFound }
    func stopWorkspace(_ root: String, sessions: Bool) async throws -> [String] { throw GovernorError.notFound }
    func disk() async throws -> DiskView { throw GovernorError.notFound }
    func testdb() async throws -> TestDbView { throw GovernorError.notFound }
    func testdbAction(_ action: String, id: String?, repo: String?, enabled: Bool?) async throws { throw GovernorError.notFound }
    func scanDisk() async throws { throw GovernorError.notFound }
    func freeDisk(_ id: String) async throws -> DiskFreeResult { throw GovernorError.notFound }
}

private struct ErrorBody: Decodable { let error: String; let field: String?; let id: String? }

/// Accepts any JSON scalar; used where only the request's success matters.
struct AnyCodableValue: Decodable {
    init(from decoder: Decoder) throws {}
}

public final class HTTPGovernorAPI: GovernorAPI {
    /// GOV_DATA_DIR / GOV_PORT point the app at a second, isolated daemon (development), like the CLI.
    public static let defaultTokenURL = ProcessInfo.processInfo.environment["GOV_DATA_DIR"]
        .map { URL(fileURLWithPath: $0).appendingPathComponent("token") }
        ?? FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Application Support/ResourceGovernor/token")
    public static let defaultBaseURL = URL(string: "http://127.0.0.1:\(ProcessInfo.processInfo.environment["GOV_PORT"] ?? "47800")")!

    private let baseURL: URL
    private let tokenURL: URL
    private let session: URLSession

    public init(baseURL: URL = HTTPGovernorAPI.defaultBaseURL, tokenURL: URL = HTTPGovernorAPI.defaultTokenURL) {
        self.baseURL = baseURL
        self.tokenURL = tokenURL
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 5
        self.session = URLSession(configuration: config)
    }

    public func health() async throws -> Bool {
        let (_, response) = try await send("/v1/health", authorized: false)
        return response.statusCode == 200
    }

    public func snapshot() async throws -> Snapshot {
        try await get("/v1/snapshot")
    }

    public func history(minutes: Int) async throws -> [HistoryPoint] {
        struct Body: Decodable { let points: [HistoryPoint] }
        let body: Body = try await get("/v1/history?minutes=\(minutes)")
        return body.points
    }

    public func queue() async throws -> QueueView {
        try await get("/v1/queue")
    }

    // MARK: phase 4

    public func sessions() async throws -> [Session] {
        struct B: Decodable { let sessions: [Session] }
        let b: B = try await get("/v1/sessions"); return b.sessions
    }
    public func apps() async throws -> [AppFamily] {
        struct B: Decodable { let families: [AppFamily] }
        let b: B = try await get("/v1/apps"); return b.families
    }
    public func topApps() async throws -> [TopApp] {
        struct B: Decodable { let apps: [TopApp] }
        let b: B = try await get("/v1/apps/top"); return b.apps
    }
    public func profiles() async throws -> [Profile] { try await get("/v1/profiles") }
    public func setPinned(_ signature: String, _ pinned: Bool) async throws {
        struct Body: Encodable { let signature: String; let pinned: Bool }
        let _: [String: AnyCodableValue] = try await get("/v1/profiles/pin", method: "POST",
            body: try JSONEncoder().encode(Body(signature: signature, pinned: pinned)))
    }
    public func limits() async throws -> Limits { try await get("/v1/limits") }
    public func updateLimits(_ patch: LimitsPatch) async throws -> Limits {
        try await get("/v1/limits", method: "PATCH", body: try JSONEncoder().encode(patch))
    }
    public func heavyRules() async throws -> HeavyRulesResponse { try await get("/v1/heavy-rules") }
    public func saveHeavyRules(_ rules: [HeavyRule]) async throws -> [HeavyRule] {
        struct Body: Codable { let rules: [HeavyRule] }
        let b: Body = try await get("/v1/heavy-rules", method: "PUT", body: try JSONEncoder().encode(Body(rules: rules)))
        return b.rules
    }
    public func testHeavyRule(_ command: String) async throws -> RuleTestResult {
        try await get("/v1/heavy-rules/test", method: "POST", body: try JSONEncoder().encode(["command": command]))
    }
    public func timeline(hours: Int) async throws -> [MinutePoint] {
        struct B: Decodable { let points: [MinutePoint] }
        let b: B = try await get("/v1/timeline?hours=\(hours)"); return b.points
    }
    public func jobEvents(hours: Int, limit: Int) async throws -> [JobEvent] {
        struct B: Decodable { let events: [JobEvent] }
        let b: B = try await get("/v1/job-events?hours=\(hours)&limit=\(limit)"); return b.events
    }
    public func runNow(_ id: String) async throws -> Job { try await get("/v1/jobs/\(id)/run-now", method: "POST") }
    public func moveJob(_ id: String, _ to: MoveDirection) async throws -> Job {
        try await get("/v1/jobs/\(id)/move", method: "POST", body: try JSONEncoder().encode(["to": to.rawValue]))
    }
    public func cancelJob(_ id: String) async throws -> Job { try await get("/v1/jobs/\(id)/cancel", method: "POST") }

    public func engines() async throws -> EngineStatus { try await get("/v1/engines") }

    public func tests() async throws -> [TestRun] {
        struct B: Decodable { let runs: [TestRun] }
        let b: B = try await get("/v1/tests"); return b.runs
    }
    public func stopTest(_ pid: Int, force: Bool) async throws {
        let _: [String: AnyCodableValue] = try await get("/v1/tests/\(pid)/stop", method: "POST",
                                                          body: try JSONEncoder().encode(["force": force]))
    }
    public func browsers() async throws -> BrowsersView { try await get("/v1/browsers") }
    public func features() async throws -> FeatureFlags { try await get("/v1/features") }
    public func setFeatures(_ f: FeatureFlags) async throws -> FeatureFlags {
        try await get("/v1/features", method: "PATCH", body: try JSONEncoder().encode(f))
    }
    public func bridge() async throws -> BridgeStatus { try await get("/v1/bridge") }
    public func bridgeAction(_ action: String, _ args: [String: String]) async throws -> BridgeActionResult {
        try await get("/v1/bridge/\(action)", method: "POST", body: try JSONEncoder().encode(args))
    }
    public func sleepTabs(browser: String, site: BrowserSite?) async throws -> Int {
        struct Target: Encodable { var inactive: Bool?; var host: String?; var container: String? }
        struct B: Decodable { let queued: Int }
        let t = site.map { Target(host: $0.host, container: $0.container) } ?? Target(inactive: true)
        let b: B = try await get("/v1/browsers/\(browser)/sleep", method: "POST", body: try JSONEncoder().encode(t))
        return b.queued
    }
    public func tabAction(browser: String, _ action: TabAction, tabIds: [Int]) async throws -> Int {
        struct Body: Encodable { let action: String; let tabIds: [Int] }
        struct B: Decodable { let queued: Int }
        let b: B = try await get("/v1/browsers/\(browser)/tabs", method: "POST",
                                 body: try JSONEncoder().encode(Body(action: action.rawValue, tabIds: tabIds)))
        return b.queued
    }
    public func setBrowserSettings(_ s: BrowserSettings) async throws -> BrowserSettings {
        try await get("/v1/browser-settings", method: "PATCH", body: try JSONEncoder().encode(s))
    }
    public func browserKey() async throws -> String {
        struct B: Decodable { let key: String }
        let b: B = try await get("/v1/browser-key"); return b.key
    }
    public func stopAllTests(force: Bool) async throws -> [Int] {
        struct B: Decodable { let stopped: [Int] }
        let b: B = try await get("/v1/tests/stop-all", method: "POST", body: try JSONEncoder().encode(["force": force]))
        return b.stopped
    }

    public func servers(fresh: Bool) async throws -> ServersView {
        try await get(fresh ? "/v1/servers?fresh=1" : "/v1/servers")
    }
    public func processAction(_ pid: Int, _ action: ProcessAction, expectArgs: String?) async throws {
        struct Body: Encodable { let expectArgs: String? }
        let _: [String: AnyCodableValue] = try await get("/v1/processes/\(pid)/\(action.rawValue)", method: "POST",
                                                          body: try JSONEncoder().encode(Body(expectArgs: expectArgs)))
    }
    public func containerAction(_ id: String, _ action: ContainerAction) async throws {
        let _: [String: AnyCodableValue] = try await get("/v1/containers/\(id)/\(action.rawValue)", method: "POST")
    }

    public func claudeUsage() async throws -> UsageView { try await get("/v1/claude") }
    public func hosts() async throws -> HostsView { try await get("/v1/hosts") }
    public func setHosts(_ selected: [String]) async throws -> HostsView {
        try await get("/v1/hosts", method: "PATCH", body: try JSONEncoder().encode(["selected": selected]))
    }
    public func workspaces() async throws -> [Workspace] {
        struct B: Decodable { let workspaces: [Workspace] }
        let b: B = try await get("/v1/workspaces"); return b.workspaces
    }
    public func stopWorkspace(_ root: String, sessions: Bool) async throws -> [String] {
        struct Body: Encodable { let root: String; let sessions: Bool }
        let r: WorkspaceStopResult = try await get("/v1/workspaces/stop", method: "POST",
                                                   body: try JSONEncoder().encode(Body(root: root, sessions: sessions)))
        return r.stopped
    }
    public func disk() async throws -> DiskView { try await get("/v1/disk") }
    public func testdb() async throws -> TestDbView { try await get("/v1/testdb") }
    public func testdbAction(_ action: String, id: String?, repo: String?, enabled: Bool?) async throws {
        struct Body: Encodable { let id: String?; let repo: String?; let enabled: Bool? }
        struct Ignored: Decodable {}
        // Stopping drops every lease; give it time.
        let _: Ignored = try await get("/v1/testdb/\(action)", method: "POST",
                                       body: try JSONEncoder().encode(Body(id: id, repo: repo, enabled: enabled)), timeout: 120)
    }
    public func scanDisk() async throws {
        let _: [String: AnyCodableValue] = try await get("/v1/disk/scan", method: "POST")
    }
    public func freeDisk(_ id: String) async throws -> DiskFreeResult {
        // Cache prunes (Docker, pnpm) can take minutes.
        try await get("/v1/disk/free", method: "POST", body: try JSONEncoder().encode(["id": id]), timeout: 900)
    }

    public func setPaused(_ paused: Bool) async throws {
        let body = try JSONEncoder().encode(["paused": paused])
        let _: [String: AnyCodableValue] = try await get("/v1/limits", method: "PATCH", body: body)
    }

    private func get<T: Decodable>(_ path: String, method: String = "GET", body: Data? = nil, timeout: TimeInterval? = nil) async throws -> T {
        let (data, response) = try await send(path, authorized: true, method: method, body: body, timeout: timeout)
        switch response.statusCode {
        case 200: break
        case 401: throw GovernorError.unauthorized
        case 400:
            let b = try? JSONDecoder().decode(ErrorBody.self, from: data)
            throw GovernorError.badRequest(code: b?.error ?? "bad_request", field: b?.field ?? b?.id)
        case 403: throw GovernorError.forbidden((try? JSONDecoder().decode(ErrorBody.self, from: data))?.error ?? "forbidden")
        case 404: throw GovernorError.notFound
        case 409: throw GovernorError.conflict((try? JSONDecoder().decode(ErrorBody.self, from: data))?.error ?? "conflict")
        case 503:
            throw GovernorError.unavailable((try? JSONDecoder().decode(ErrorBody.self, from: data))?.error ?? "unknown")
        default: throw GovernorError.badResponse
        }
        do { return try JSONDecoder().decode(T.self, from: data) } catch { throw GovernorError.badResponse }
    }

    private func send(_ path: String, authorized: Bool, method: String = "GET", body: Data? = nil,
                      timeout: TimeInterval? = nil) async throws -> (Data, HTTPURLResponse) {
        var request = URLRequest(url: URL(string: path, relativeTo: baseURL)!)
        request.httpMethod = method
        if let timeout { request.timeoutInterval = timeout }
        if let body {
            request.httpBody = body
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        if authorized {
            guard let token = try? String(contentsOf: tokenURL, encoding: .utf8) else { throw GovernorError.unauthorized }
            request.setValue("Bearer \(token.trimmingCharacters(in: .whitespacesAndNewlines))", forHTTPHeaderField: "Authorization")
        }
        do {
            let (data, response) = try await session.data(for: request)
            guard let http = response as? HTTPURLResponse else { throw GovernorError.badResponse }
            return (data, http)
        } catch let e as GovernorError {
            throw e
        } catch {
            throw GovernorError.unreachable
        }
    }
}
