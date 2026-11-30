import XCTest
@testable import GovernorCore

final class ClaudeUsageTests: XCTestCase {
    private let json = """
    {"limits":{"fiveHour":{"usedPct":31,"resetsAt":1800003600000},"sevenDay":null,"updatedAt":1800000000000},
     "sessions":[{"sessionId":"s1","pid":4242,"cwd":"/w/svc","model":"Opus 5.5","contextPct":88,"contextSize":200000,"costUsd":1.25,
                  "linesAdded":3,"linesRemoved":1,"agents":[{"id":"a","type":"Explore","startedAt":1}],"compactions":0,"lastCompactAt":null,
                  "updatedAt":1,"suggestion":{"level":"urgent","text":"Context 88% — run /compact now"}}],
     "suggestions":[{"level":"warn","text":"5-hour limit 81%"}]}
    """

    func testDecodesDaemonView() throws {
        let v = try JSONDecoder().decode(UsageView.self, from: Data(json.utf8))
        XCTAssertTrue(v.isReporting)
        XCTAssertEqual(v.forPid(4242)?.agents.count, 1)
        XCTAssertEqual(v.forPid(4242)?.suggestion?.level, .urgent)
        XCTAssertNil(v.forPid(1))
        XCTAssertNil(v.limits.sevenDay)
        XCTAssertEqual(v.suggestions.first?.level, .warn)
    }

    func testNotReportingWhenEmpty() {
        XCTAssertFalse(UsageView(limits: ClaudeLimits(fiveHour: nil, sevenDay: nil, updatedAt: nil), sessions: [], suggestions: []).isReporting)
    }

    func testResetText() {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        XCTAssertEqual(RateWindow(usedPct: 1, resetsAt: 1_800_002_400_000).resetText(now: now), "resets in 40 min")
        XCTAssertEqual(RateWindow(usedPct: 1, resetsAt: 1_800_010_800_000).resetText(now: now), "resets in 3 h")
        XCTAssertNil(RateWindow(usedPct: 1, resetsAt: 1_799_000_000_000).resetText(now: now))
        XCTAssertNil(RateWindow(usedPct: 1, resetsAt: nil).resetText(now: now))
    }

    func testSessionWindowFields() throws {
        let s = try JSONDecoder().decode(Session.self, from: Data("""
        {"pid":7,"source":"terminal","cwd":"/w","repo":null,"worktree":null,"selfMB":1,"mcpMB":0,"jobsMB":0,"otherMB":0,
         "totalMB":1,"idleSec":null,"tty":"ttys004","host":"Terminal"}
        """.utf8))
        XCTAssertEqual(s.reveal, .terminalTab(app: "Terminal", tty: "/dev/ttys004"))
        let old = try JSONDecoder().decode(Session.self, from: Data("""
        {"pid":7,"source":"terminal","cwd":"/w","repo":null,"worktree":null,"selfMB":1,"mcpMB":0,"jobsMB":0,"otherMB":0,"totalMB":1,"idleSec":null}
        """.utf8))
        XCTAssertNil(old.reveal)
    }
}
