import XCTest
@testable import GovernorCore

final class HostsTests: XCTestCase {
    private func s(_ pid: Int, host: String?, id: String?, cwd: String, repo: String? = nil, wt: String? = nil, src: SessionSource = .terminal) -> Session {
        var x = Session(pid: pid, source: src, cwd: cwd, repo: repo, worktree: wt, selfMB: 100, totalMB: Double(pid), idleSec: nil)
        x.host = host; x.hostId = id
        return x
    }

    func testSectionsFollowTheUsersOrderThenOthersThenUnknown() {
        let list = [s(1, host: "Ghostty", id: "ghostty", cwd: "/p/web", repo: "web"),
                    s(2, host: "Zed", id: "zed", cwd: "/p/api", repo: "api"),
                    s(3, host: "Cursor", id: "cursor", cwd: "/o/svc/feat-x", repo: "svc", wt: "feat-x"),
                    s(4, host: nil, id: nil, cwd: "/tmp/x")]
        let secs = HostSections.build(list, selected: ["zed", "ghostty"])
        XCTAssertEqual(secs.map(\.id), ["zed", "ghostty", "cursor", "other"])
        XCTAssertEqual(secs[2].groups.first?.title, "svc · feat-x")
        XCTAssertEqual(secs[3].groups.first?.title, "x")
    }

    func testOldDaemonSessionsStillGroup() {
        let secs = HostSections.build([s(1, host: nil, id: nil, cwd: "/a", src: .orca), s(2, host: nil, id: nil, cwd: "/b", src: .vscode)], selected: nil)
        XCTAssertEqual(Set(secs.map(\.id)), ["orca", "vscode"])
    }

    func testRevealPerHost() {
        XCTAssertEqual(RevealTarget.for(host: "iTerm", tty: "ttys002", cwd: "/p"), .terminalTab(app: "iTerm", tty: "/dev/ttys002"))
        XCTAssertEqual(RevealTarget.for(host: "Zed", tty: nil, cwd: "/p"), .openFolder(bundleID: "dev.zed.Zed", path: "/p"))
        XCTAssertEqual(RevealTarget.for(host: "Ghostty", tty: "ttys003", cwd: "/p"), .activateBundle(bundleID: "com.mitchellh.ghostty", name: "Ghostty"))
        XCTAssertEqual(RevealTarget.for(host: "SomeNewTerm", tty: nil, cwd: nil), .activate(app: "SomeNewTerm"))
        XCTAssertNil(RevealTarget.for(host: nil, tty: "ttys1", cwd: "/p"))
    }

    func testHostsViewSuggestion() throws {
        let v = try JSONDecoder().decode(HostsView.self, from: Data("""
        {"hosts":[{"id":"ghostty","name":"Ghostty","kind":"terminal","bundleId":"com.mitchellh.ghostty","reveal":"app","installed":true,"running":true,"sessions":0},
                  {"id":"zed","name":"Zed","kind":"editor","bundleId":"dev.zed.Zed","reveal":"folder","installed":true,"running":false,"sessions":2},
                  {"id":"warp","name":"Warp","kind":"terminal","bundleId":"dev.warp.Warp-Stable","reveal":"app","installed":true,"running":false,"sessions":0}],
         "otherSessions":1,"selected":null}
        """.utf8))
        XCTAssertEqual(v.suggested, ["ghostty", "zed"])
    }
}
