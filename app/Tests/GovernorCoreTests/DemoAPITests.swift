import XCTest
@testable import GovernorCore

/// The demo dataset (`--demo`, screenshots) must decode for every screen.
final class DemoAPITests: XCTestCase {
    func testEveryScreenHasDemoData() async throws {
        let api = DemoGovernorAPI()
        _ = try await api.snapshot()
        let history = try await api.history(minutes: 60), queue = try await api.queue()
        let sessions = try await api.sessions(), usage = try await api.claudeUsage(), hosts = try await api.hosts()
        let workspaces = try await api.workspaces(), servers = try await api.servers(fresh: false), disk = try await api.disk()
        let top = try await api.topApps(), apps = try await api.apps(), browsers = try await api.browsers(), tests = try await api.tests()
        let profiles = try await api.profiles(), timeline = try await api.timeline(hours: 24), events = try await api.jobEvents(hours: 24, limit: 50)
        let testdb = try await api.testdb()
        _ = try await api.engines(); _ = try await api.features(); _ = try await api.bridge()
        _ = try await api.limits(); _ = try await api.heavyRules(); _ = try await api.testHeavyRule("pnpm test")
        XCTAssertFalse(history.isEmpty)
        XCTAssertEqual(queue.waiting.count, 2)
        XCTAssertEqual(sessions.count, 6)
        XCTAssertEqual(usage.sessions.count, 6)
        XCTAssertNotNil(hosts.selected)
        XCTAssertEqual(workspaces.count, 4)
        XCTAssertGreaterThan(servers.servers.count, 5)
        XCTAssertFalse(disk.staleItems.isEmpty)
        XCTAssertFalse(top.isEmpty || apps.isEmpty || profiles.isEmpty || timeline.isEmpty || events.isEmpty)
        XCTAssertFalse(browsers.browsers[0].sites[0].items.isEmpty)
        XCTAssertEqual(tests.count, 1)
        XCTAssertTrue(testdb.enabled)
    }

    func testDemoDataHasNoRealPaths() async throws {
        let api = DemoGovernorAPI()
        let a = try await api.sessions().compactMap(\.cwd)
        let b = try await api.servers(fresh: false).servers.compactMap(\.cwd)
        let c = try await api.disk().items.map(\.path)
        XCTAssertTrue((a + b + c).allSatisfy { $0.hasPrefix("/Users/dev/") }, "demo paths must use the fictional /Users/dev")
    }
}
