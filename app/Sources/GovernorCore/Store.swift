import Foundation
import Observation

public enum ConnectionState: Equatable, Sendable {
    case connecting, online, offline, authError
    /// Daemon is up but its newest sample is old (sampling stalled, e.g. `top` timing out under swap).
    case stale
}

@MainActor
@Observable
public final class Store {
    public private(set) var state: ConnectionState = .connecting
    public private(set) var snapshot: Snapshot?
    public private(set) var history: [HistoryPoint] = []
    public private(set) var queue: QueueView?
    public private(set) var engines: EngineStatus?
    public private(set) var features: FeatureFlags?
    public private(set) var bridge: BridgeStatus?
    /// Last queue action's error, shown until the next action.
    public private(set) var actionError: String?

    public let api: GovernorAPI
    private let pollInterval: Duration
    private var task: Task<Void, Never>?
    private var lastHistoryFetch: Date = .distantPast

    public init(api: GovernorAPI, pollInterval: Duration = .seconds(3)) {
        self.api = api
        self.pollInterval = pollInterval
    }

    public func refresh() async {
        do {
            _ = try await api.health()
            snapshot = try await api.snapshot()
            state = .online
            if let q = try? await api.queue() { queue = q }
            if let e = try? await api.engines() { engines = e }
            if let f = try? await api.features() { features = f }
            if let b = try? await api.bridge() { bridge = b }
            if Date().timeIntervalSince(lastHistoryFetch) >= 30 {
                history = (try? await api.history(minutes: 60)) ?? history
                lastHistoryFetch = Date()
            }
        } catch GovernorError.unauthorized {
            state = .authError
        } catch GovernorError.unavailable(let code) {
            state = code == "stale" ? .stale : .connecting
        } catch {
            state = .offline
        }
    }

    public func togglePause() async {
        guard let q = queue else { return }
        try? await api.setPaused(!q.paused)
        if let fresh = try? await api.queue() { queue = fresh }
    }

    public func setFeatures(_ f: FeatureFlags) async {
        if let saved = try? await api.setFeatures(f) { features = saved }
        await refresh()
    }

    /// Run a DeskBridge action; returns the message to show.
    @discardableResult
    public func bridgeAction(_ action: String, _ args: [String: String] = [:]) async -> String {
        let msg: String
        do { msg = try await api.bridgeAction(action, args).message } catch { msg = errorMessage(error) }
        await refresh()
        return msg
    }

    public func runNow(_ id: String) async { await act { try await self.api.runNow(id) } }
    public func move(_ id: String, _ to: MoveDirection) async { await act { try await self.api.moveJob(id, to) } }
    public func cancel(_ id: String) async { await act { try await self.api.cancelJob(id) } }

    private func act(_ action: () async throws -> Job) async {
        do {
            _ = try await action()
            actionError = nil
        } catch GovernorError.notFound {
            // Job actions exist on every daemon that has a queue, so a 404 means the job itself is gone.
            actionError = "That job is no longer in the queue — the governor may have restarted"
        } catch {
            actionError = errorMessage(error)
        }
        await refresh()
    }

    public func start() {
        guard task == nil else { return }
        task = Task { [weak self] in
            while !Task.isCancelled {
                await self?.refresh()
                try? await Task.sleep(for: self?.pollInterval ?? .seconds(3))
            }
        }
    }

    public func stop() {
        task?.cancel()
        task = nil
    }
}
