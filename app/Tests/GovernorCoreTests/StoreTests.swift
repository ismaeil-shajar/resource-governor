import XCTest
@testable import GovernorCore

final class FakeAPI: GovernorAPI, @unchecked Sendable {
    var snapshotError: GovernorError?
    var healthy = true
    func health() async throws -> Bool {
        if !healthy { throw GovernorError.unreachable }
        return true
    }
    func snapshot() async throws -> Snapshot {
        if let e = snapshotError { throw e }
        return .sample()
    }
    func history(minutes: Int) async throws -> [HistoryPoint] { [] }
    func queue() async throws -> QueueView { QueueView(running: [], waiting: [], externalHeavy: 0, paused: false) }
    func setPaused(_ paused: Bool) async throws {}
}

@MainActor
final class StoreTests: XCTestCase {
    func testOnline() async {
        let store = Store(api: FakeAPI())
        await store.refresh()
        XCTAssertEqual(store.state, .online)
        XCTAssertNotNil(store.snapshot)
    }

    func testAuthError() async {
        let api = FakeAPI(); api.snapshotError = .unauthorized
        let store = Store(api: api)
        await store.refresh()
        XCTAssertEqual(store.state, .authError)
    }

    func testStaleSamplingShowsStale() async {
        let api = FakeAPI(); api.snapshotError = .unavailable("stale")
        let store = Store(api: api)
        await store.refresh()
        XCTAssertEqual(store.state, .stale)
    }

    func testWarmingUpShowsConnecting() async {
        let api = FakeAPI(); api.snapshotError = .unavailable("warming_up")
        let store = Store(api: api)
        await store.refresh()
        XCTAssertEqual(store.state, .connecting)
    }

    func testOfflineThenRecovers() async {
        let api = FakeAPI(); api.healthy = false
        let store = Store(api: api)
        await store.refresh()
        XCTAssertEqual(store.state, .offline)
        api.healthy = true
        await store.refresh()
        XCTAssertEqual(store.state, .online)
    }
}
