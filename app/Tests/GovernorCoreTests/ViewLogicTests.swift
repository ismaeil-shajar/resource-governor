import XCTest
@testable import GovernorCore

func job(_ id: String, _ state: JobState, signature: String = "svc::pnpm test:e2e", cwd: String = "/w/checkout-base",
         repo: String? = "svc", enqueuedAt: Double = 0, predictedMB: Double = 2048, position: Int? = nil) -> Job {
    let json: [String: Any?] = ["id": id, "command": "pnpm test:e2e", "cwd": cwd, "signature": signature, "state": state.rawValue,
                                "enqueuedAt": enqueuedAt, "predictedMB": predictedMB, "peakMB": 0, "position": position, "repo": repo]
    let data = try! JSONSerialization.data(withJSONObject: json.compactMapValues { $0 })
    return try! JSONDecoder().decode(Job.self, from: data)
}

final class QueueRowsTests: XCTestCase {
    func testBucketsAndActions() {
        let q = QueueView(running: [job("r1", .running), job("a1", .admitted)],
                          waiting: [job("w1", .queued, position: 1), job("s1", .reserved, position: 2)],
                          externalHeavy: 0, paused: false, headroomMB: 1126)
        let rows = QueueRows.build(q, now: Date(timeIntervalSince1970: 60))
        XCTAssertEqual(rows.running.map(\.id), ["r1", "a1"])
        XCTAssertEqual(rows.waiting.map(\.id), ["w1"])
        XCTAssertEqual(rows.reserved.map(\.id), ["s1"])
        let w = rows.waiting[0]
        XCTAssertTrue(w.canRunNow && w.canMove && w.canCancel)
        XCTAssertEqual(w.needs, "needs ~2.0G · 1.1G free")
        XCTAssertFalse(w.fits)
        XCTAssertEqual(w.title, "pnpm test:e2e")
        XCTAssertEqual(w.place, "svc · checkout-base")
        XCTAssertEqual(w.waitSec, 60)
        XCTAssertFalse(rows.reserved[0].canRunNow)
        XCTAssertTrue(rows.reserved[0].canCancel)
        XCTAssertFalse(rows.running[0].canCancel || rows.running[0].canRunNow)
    }
}

final class ActionAPI: GovernorAPI, @unchecked Sendable {
    var refreshes = 0
    func health() async throws -> Bool { true }
    func snapshot() async throws -> Snapshot { refreshes += 1; return .sample() }
    func history(minutes: Int) async throws -> [HistoryPoint] { [] }
    func queue() async throws -> QueueView { QueueView(running: [], waiting: [], externalHeavy: 0, paused: false) }
    func setPaused(_ paused: Bool) async throws {}
    var runNowError: GovernorError = .conflict("not_waiting")
    func runNow(_ id: String) async throws -> Job { throw runNowError }
}

@MainActor
final class StoreActionTests: XCTestCase {
    func testRunNowConflictShowsMessageAndRefreshes() async {
        let api = ActionAPI()
        let store = Store(api: api)
        await store.runNow("x")
        XCTAssertEqual(store.actionError, "That job is no longer waiting")
        XCTAssertEqual(api.refreshes, 1)
    }

    func testUnknownJobAfterRestartSaysSo() async {
        let api = ActionAPI(); api.runNowError = .notFound
        let store = Store(api: api)
        await store.runNow("old-id")
        XCTAssertEqual(store.actionError, "That job is no longer in the queue — the governor may have restarted")
    }
}

final class SessionGroupsTests: XCTestCase {
    func s(_ pid: Int, _ src: SessionSource, repo: String?, wt: String?, cwd: String?, mb: Double) -> Session {
        Session(pid: pid, source: src, cwd: cwd, repo: repo, worktree: wt, selfMB: mb, totalMB: mb, idleSec: nil)
    }

    func testGroupingAndOrder() {
        let groups = SessionGroups.build([
            s(1, .orca, repo: "svc", wt: "checkout-base", cwd: "/o/checkout-base", mb: 300),
            s(2, .orca, repo: "svc", wt: "checkout-base", cwd: "/o/checkout-base", mb: 200),
            s(3, .orca, repo: "svc", wt: "fix-bugs", cwd: "/o/fix-bugs", mb: 100),
            s(4, .vscode, repo: "svc", wt: nil, cwd: "/p/svc", mb: 900),
            s(5, .terminal, repo: nil, wt: nil, cwd: nil, mb: 50),
        ])
        XCTAssertEqual(groups.map(\.title), ["svc · checkout-base", "svc · fix-bugs", "svc", "Terminal"])
        XCTAssertEqual(groups.map(\.source), [.orca, .orca, .vscode, .terminal])
        XCTAssertEqual(groups[0].totalMB, 500)
        XCTAssertEqual(groups[0].sessions.map(\.pid), [1, 2])
    }
}

final class ProfileRowTests: XCTestCase {
    func testSplitAndTrend() {
        let r = ProfileRow(Profile(signature: "billing-service::pnpm test:e2e", trendPct: 24))
        XCTAssertEqual(r.repo, "billing-service")
        XCTAssertEqual(r.command, "pnpm test:e2e")
        XCTAssertEqual(r.trend, .up(24))
        XCTAssertEqual(ProfileRow(Profile(signature: "a::b", trendPct: -12)).trend, .down(12))
        XCTAssertEqual(ProfileRow(Profile(signature: "a::b", trendPct: 5)).trend, .flat)
        XCTAssertEqual(ProfileRow(Profile(signature: "a::b", trendPct: nil)).trend, .unknown)
        let bare = ProfileRow(Profile(signature: "make build"))
        XCTAssertEqual(bare.repo, "—")
        XCTAssertEqual(bare.command, "make build")
    }
}

final class LimitsDraftTests: XCTestCase {
    func testClampAndPatch() {
        var d = LimitsDraft(Limits(capNormal: 1, capPressured: 2, maxWaitSec: 900))
        d.clamp()
        XCTAssertEqual(d.limits.capPressured, 1)
        XCTAssertEqual(d.limits.maxWaitSec, 540)
        let orig = Limits()
        var e = LimitsDraft(orig)
        XCTAssertNil(e.patch(from: orig))
        e.limits.capNormal = 3
        XCTAssertEqual(e.patch(from: orig), LimitsPatch(capNormal: 3))
    }

    func testNotificationPrefsRoundTrip() {
        let d = UserDefaults(suiteName: "gov-test-\(UUID())")!
        XCTAssertEqual(NotificationPrefs.load(d), NotificationPrefs())
        var p = NotificationPrefs(); p.waitMinutes = 9; p.critical = false
        p.save(d)
        XCTAssertEqual(NotificationPrefs.load(d), p)
    }
}

final class RuleDraftTests: XCTestCase {
    let prefixes = ["pnpm", "npm", "npx", "yarn", "bun", "jest", "vitest", "docker"]

    func testNewRuleId() {
        let r = RuleDraft.newRule(existing: [HeavyRule(id: "custom-1", pattern: "a"), HeavyRule(id: "custom-3", pattern: "b")])
        XCTAssertEqual(r.id, "custom-2")
        XCTAssertTrue(r.enabled)
        XCTAssertEqual(r.pattern, "")
    }

    func testHookWarning() {
        XCTAssertTrue(RuleDraft.hookWarning(pattern: "\\bcargo\\s+test", prefixes: prefixes))
        XCTAssertFalse(RuleDraft.hookWarning(pattern: "\\bpnpm\\s+lint", prefixes: prefixes))
        XCTAssertFalse(RuleDraft.hookWarning(pattern: "(?:make|cargo) build", prefixes: prefixes))
        XCTAssertTrue(RuleDraft.noneEnabled([HeavyRule(id: "a", pattern: "x", enabled: false)]))
        XCTAssertFalse(RuleDraft.noneEnabled([HeavyRule(id: "a", pattern: "x")]))
        XCTAssertFalse(RuleDraft.canSave([HeavyRule(id: "custom-1", pattern: "  ")]))
        XCTAssertTrue(RuleDraft.canSave([HeavyRule(id: "custom-1", pattern: "make")]))
        XCTAssertEqual(errorMessage(GovernorError.badRequest(code: "matches_everything", field: "custom-1")),
                       "Pattern custom-1 matches every command")
    }
}

final class HistorySummaryTests: XCTestCase {
    func testSummary() {
        let pts = [Pressure.critical, .critical, .critical, .warn, .warn, .normal].enumerated()
            .map { MinutePoint(ts: Double($0.offset) * 60_000, pressure: $0.element, usedMB: 1) }
        let events = [
            JobEvent(ts: 1, jobId: "a", kind: .admitted, detail: JobEventDetail(waitedMs: 60_000)),
            JobEvent(ts: 2, jobId: "b", kind: .admitted, detail: JobEventDetail(waitedMs: 240_000)),
            JobEvent(ts: 3, jobId: "a", kind: .queued),
        ]
        let s = HistorySummary.compute(points: pts, events: events)
        XCTAssertEqual(s, HistorySummary(criticalMinutes: 3, warnMinutes: 2, jobsQueued: 1, jobsAdmitted: 2, avgWaitSec: 150, longestWaitSec: 240))
    }

    func testDownsampleKeepsWorst() {
        var pts = (0..<10_080).map { MinutePoint(ts: Double($0) * 60_000, pressure: .normal, usedMB: 1) }
        pts[5000] = MinutePoint(ts: 5000 * 60_000, pressure: .critical, usedMB: 9)
        let d = Downsample.worst(pts, maxPoints: 720)
        XCTAssertEqual(d.count, 720)
        XCTAssertEqual(d.filter { $0.pressure == .critical }.count, 1)
        XCTAssertEqual(d.map(\.usedMB).max(), 9)
        XCTAssertEqual(Downsample.worst(Array(pts.prefix(10)), maxPoints: 720).count, 10)
    }
}
