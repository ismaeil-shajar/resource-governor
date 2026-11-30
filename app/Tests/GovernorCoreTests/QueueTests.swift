import XCTest
@testable import GovernorCore

final class QueueDecodingTests: XCTestCase {
    func testDecodesRealQueue() throws {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "queue", withExtension: "json", subdirectory: "Fixtures"))
        let q = try JSONDecoder().decode(QueueView.self, from: Data(contentsOf: url))
        XCTAssertEqual(q.running.count, 1)
        XCTAssertEqual(q.waiting.count, 1)
        XCTAssertEqual(q.waiting.first?.position, 1)
        XCTAssertEqual(q.waiting.first?.state, .queued)
        XCTAssertFalse(q.paused)
    }
}

final class QueueAPI: GovernorAPI, @unchecked Sendable {
    var queueResult: QueueView? = QueueView(running: [], waiting: [], externalHeavy: 0, paused: false)
    var pausedCalls: [Bool] = []
    func health() async throws -> Bool { true }
    func snapshot() async throws -> Snapshot { .sample() }
    func history(minutes: Int) async throws -> [HistoryPoint] { [] }
    func queue() async throws -> QueueView {
        guard let q = queueResult else { throw GovernorError.badResponse }
        return q
    }
    func setPaused(_ paused: Bool) async throws { pausedCalls.append(paused) }
}

@MainActor
final class StoreQueueTests: XCTestCase {
    func testRefreshLoadsQueue() async {
        let store = Store(api: QueueAPI())
        await store.refresh()
        XCTAssertNotNil(store.queue)
    }

    func testQueueFailureKeepsOnline() async {
        let api = QueueAPI(); api.queueResult = nil
        let store = Store(api: api)
        await store.refresh()
        XCTAssertEqual(store.state, .online)
        XCTAssertNil(store.queue)
    }

    func testTogglePause() async {
        let api = QueueAPI()
        let store = Store(api: api)
        await store.refresh()
        await store.togglePause()
        XCTAssertEqual(api.pausedCalls, [true])
    }
}
