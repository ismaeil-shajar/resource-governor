import XCTest
@testable import GovernorCore

private func fixture<T: Decodable>(_ name: String, as: T.Type) throws -> T {
    let url = try XCTUnwrap(Bundle.module.url(forResource: name, withExtension: "json", subdirectory: "Fixtures"))
    return try JSONDecoder().decode(T.self, from: Data(contentsOf: url))
}

final class Phase4ModelsTests: XCTestCase {
    func testEveryFixtureDecodes() throws {
        struct Sessions: Decodable { let sessions: [Session] }
        struct Apps: Decodable { let families: [AppFamily] }
        struct Timeline: Decodable { let points: [MinutePoint] }
        struct Events: Decodable { let events: [JobEvent] }
        XCTAssertFalse(try fixture("sessions", as: Sessions.self).sessions.isEmpty)
        XCTAssertFalse(try fixture("apps", as: Apps.self).families.isEmpty)
        XCTAssertFalse(try fixture("profiles", as: [Profile].self).isEmpty)
        XCTAssertEqual(try fixture("limits", as: Limits.self).capNormal, 2)
        XCTAssertEqual(try fixture("heavy-rules", as: HeavyRulesResponse.self).rules.first?.id, "pkg-scripts")
        XCTAssertEqual(try fixture("rule-test", as: RuleTestResult.self).ruleId, "compose-up")
        XCTAssertFalse(try fixture("timeline", as: Timeline.self).points.isEmpty)
        let events = try fixture("job-events", as: Events.self).events
        XCTAssertTrue(events.contains { $0.kind == .finished })
        let q = try fixture("queue-v4", as: QueueView.self)
        XCTAssertEqual(q.running.count, 1)
        XCTAssertNotNil(q.headroomMB)
        XCTAssertNotNil(q.waiting.first?.seq)
    }

    func testPhase2QueueStillDecodes() throws {
        let q = try fixture("queue", as: QueueView.self)
        XCTAssertEqual(q.external, [])
        XCTAssertNil(q.headroomMB)
    }

    func testUnknownEventKind() throws {
        let k = try JSONDecoder().decode([JobEventKind].self, from: Data(#"["paused_by_alien","run_now"]"#.utf8))
        XCTAssertEqual(k, [.unknown, .runNow])
    }

    func testLimitsPatchEncodesOnlySetFields() throws {
        let data = try JSONEncoder().encode(LimitsPatch(capNormal: 3))
        XCTAssertEqual(String(decoding: data, as: UTF8.self), #"{"capNormal":3}"#)
    }

    func testDurationAndMB() {
        XCTAssertEqual(Format.duration(45), "45s")
        XCTAssertEqual(Format.duration(240), "4m")
        XCTAssertEqual(Format.duration(4320), "1h 12m")
        XCTAssertEqual(Format.duration(183600), "2d 3h")
        XCTAssertEqual(Format.mb(850), "850 MB")
        XCTAssertEqual(Format.mb(2048), "2.0G")
    }

    func testErrorMessages() {
        XCTAssertEqual(errorMessage(GovernorError.conflict("not_waiting")), "That job is no longer waiting")
        XCTAssertEqual(errorMessage(GovernorError.badRequest(code: "unsafe", field: "custom-1")), "Pattern custom-1 could backtrack catastrophically")
        XCTAssertEqual(errorMessage(GovernorError.badRequest(code: "out_of_range", field: "maxWaitSec")), "maxWaitSec is out of range")
        XCTAssertEqual(errorMessage(GovernorError.notFound), "Needs a newer governor daemon")
        XCTAssertEqual(errorMessage(GovernorError.unreachable), "Governor offline")
    }
}

final class CountingFetch: @unchecked Sendable {
    var calls = 0
    var fail = false
    func next() throws -> Int {
        calls += 1
        if fail { throw GovernorError.unreachable }
        return calls
    }
}

@MainActor
final class LoaderTests: XCTestCase {
    func testValueThenFailureKeepsValue() async {
        let f = CountingFetch()
        let loader = Loader(every: nil) { try f.next() }
        await loader.reload()
        XCTAssertEqual(loader.value, 1)
        XCTAssertNil(loader.error)
        f.fail = true
        await loader.reload()
        XCTAssertEqual(loader.value, 1)
        XCTAssertEqual(loader.error, "Governor offline")
    }

    func testPerformFailureSetsErrorAndReloads() async {
        let f = CountingFetch()
        let loader = Loader(every: nil) { try f.next() }
        await loader.reload()
        await loader.perform { throw GovernorError.conflict("not_waiting") }
        XCTAssertEqual(loader.error, "That job is no longer waiting")
        XCTAssertEqual(f.calls, 2)
    }

    func testOldDaemonShowsNeedsNewer() async {
        let api: GovernorAPI = FakeAPI()
        let loader = Loader(every: nil) { try await api.sessions() }
        await loader.reload()
        XCTAssertEqual(loader.error, "Needs a newer governor daemon")
    }
}
