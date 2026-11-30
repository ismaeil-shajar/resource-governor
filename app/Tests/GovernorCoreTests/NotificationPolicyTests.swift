import XCTest
@testable import GovernorCore

final class NotificationPolicyTests: XCTestCase {
    let t0 = Date(timeIntervalSince1970: 10_000)
    func q(_ jobs: [Job]) -> QueueView { QueueView(running: [], waiting: jobs, externalHeavy: 0, paused: false, headroomMB: 1024) }
    func snap(_ p: Pressure) -> Snapshot { .sample(pressure: p) }
    var prefs: NotificationPrefs { var p = NotificationPrefs(); p.waitMinutes = 5; return p }

    func testWaitNotifiesOncePerJob() {
        var policy = NotificationPolicy()
        let waiting = q([job("j1", .queued, enqueuedAt: (t0.timeIntervalSince1970 - 360) * 1000)])
        let first = policy.evaluate(now: t0, state: .online, snapshot: snap(.normal), queue: waiting, prefs: prefs)
        XCTAssertEqual(first.map(\.id), ["wait-j1"])
        XCTAssertTrue(first[0].title.hasPrefix("Waiting 6m"))
        for i in 1...20 {
            XCTAssertTrue(policy.evaluate(now: t0.addingTimeInterval(Double(i) * 3), state: .online, snapshot: snap(.normal), queue: waiting, prefs: prefs).isEmpty)
        }
        _ = policy.evaluate(now: t0, state: .online, snapshot: snap(.normal), queue: q([]), prefs: prefs)
        let next = q([job("j2", .queued, enqueuedAt: (t0.timeIntervalSince1970 - 400) * 1000)])
        XCTAssertEqual(policy.evaluate(now: t0, state: .online, snapshot: snap(.normal), queue: next, prefs: prefs).map(\.id), ["wait-j2"])
    }

    func testOfflineAndDisabledSendNothing() {
        var policy = NotificationPolicy()
        let waiting = q([job("j1", .queued, enqueuedAt: 0)])
        XCTAssertTrue(policy.evaluate(now: t0, state: .offline, snapshot: snap(.critical), queue: waiting, prefs: prefs).isEmpty)
        var off = prefs; off.enabled = false
        XCTAssertTrue(policy.evaluate(now: t0, state: .online, snapshot: snap(.critical), queue: waiting, prefs: off).isEmpty)
    }

    func testCriticalCooldown() {
        var policy = NotificationPolicy()
        func at(_ min: Double, _ p: Pressure) -> [GovNotification] {
            policy.evaluate(now: t0.addingTimeInterval(min * 60), state: .online, snapshot: snap(p), queue: q([]), prefs: prefs)
        }
        XCTAssertEqual(at(0, .warn).count, 0)
        XCTAssertEqual(at(1, .critical).count, 1)
        XCTAssertEqual(at(2, .warn).count, 0)
        XCTAssertEqual(at(5, .critical).count, 0)
        XCTAssertEqual(at(6, .warn).count, 0)
        XCTAssertEqual(at(17, .critical).count, 1)
    }

    func testCriticalAtLaunchNotifiesOnce() {
        var policy = NotificationPolicy()
        XCTAssertEqual(policy.evaluate(now: t0, state: .online, snapshot: snap(.critical), queue: q([]), prefs: prefs).count, 1)
        XCTAssertEqual(policy.evaluate(now: t0.addingTimeInterval(3), state: .online, snapshot: snap(.critical), queue: q([]), prefs: prefs).count, 0)
    }

    func testCooldownSurvivesRelaunch() {
        // A critical alert 5 min before the app relaunched: no new alert at launch, one after the 15-min cooldown.
        var policy = NotificationPolicy(lastCritical: t0.addingTimeInterval(-300))
        XCTAssertEqual(policy.evaluate(now: t0, state: .online, snapshot: snap(.critical), queue: q([]), prefs: prefs).count, 0)
        _ = policy.evaluate(now: t0.addingTimeInterval(60), state: .online, snapshot: snap(.warn), queue: q([]), prefs: prefs)
        XCTAssertEqual(policy.evaluate(now: t0.addingTimeInterval(601), state: .online, snapshot: snap(.critical), queue: q([]), prefs: prefs).count, 1)
        XCTAssertEqual(policy.lastCriticalAt, t0.addingTimeInterval(601))
    }

    func testCriticalOffOnlyWaits() {
        var policy = NotificationPolicy()
        var p = prefs; p.critical = false
        let waiting = q([job("j1", .queued, enqueuedAt: 0)])
        XCTAssertEqual(policy.evaluate(now: t0, state: .online, snapshot: snap(.critical), queue: waiting, prefs: p).map(\.id), ["wait-j1"])
    }
}
