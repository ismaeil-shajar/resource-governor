import XCTest
@testable import GovernorCore

final class ServersTests: XCTestCase {
    private func entry(group: ServerGroup = .dev, kind: String = "process", ports: [Int] = [5173], repo: String? = "web",
                       branch: String? = "main", worktree: String? = nil, host: String? = "iTerm", tty: String? = "ttys012",
                       cwd: String? = "/w/web", project: String? = nil, orphan: String? = nil) -> ServerEntry {
        ServerEntry(id: "p:1", kind: kind, group: group, name: "node vite", detail: "node vite", ports: ports, localOnly: true,
                    pid: 1, containerId: nil, cwd: cwd, repo: repo, branch: branch, worktree: worktree, host: host, tty: tty,
                    background: tty == nil, claudePid: nil, memoryMB: 100, cpu: 0, uptimeSec: 60, project: project,
                    suspended: false, orphan: orphan, protected: false)
    }

    func testLiveFixtureDecodes() throws {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "servers", withExtension: "json", subdirectory: "Fixtures"))
        let v = try JSONDecoder().decode(ServersView.self, from: Data(contentsOf: url))
        XCTAssertFalse(v.servers.isEmpty)
    }

    func testPlaceAndNames() {
        XCTAssertEqual(entry().place, "web (main)")
        let orca = entry(worktree: "feat-x", host: "Orca", cwd: "/o/svc/feat-x")
        XCTAssertEqual(orca.place, "web · feat-x (main)")
        XCTAssertEqual(orca.worktreeName, "feat-x")
        XCTAssertNil(entry(worktree: "web").worktreeName)
        XCTAssertEqual(entry(repo: nil, branch: nil, cwd: "/tmp/demo").folderName, "demo")
        XCTAssertEqual(entry(repo: nil, branch: nil, cwd: nil, project: "svc").place, "svc")
    }

    func testRunsInAndReveal() {
        XCTAssertEqual(entry().runsIn, "iTerm · ttys012")
        XCTAssertEqual(entry(host: nil, tty: nil).runsIn, "detached")
        XCTAssertEqual(entry().reveal, .terminalTab(app: "iTerm", tty: "/dev/ttys012"))
        XCTAssertEqual(entry(host: "VS Code", tty: nil).reveal, .openFolder(bundleID: "com.microsoft.VSCode", path: "/w/web"))
        XCTAssertEqual(entry(host: "Orca", tty: "ttys005").reveal, .activateBundle(bundleID: "com.stablyai.orca", name: "Orca"))
        XCTAssertNil(entry(host: nil).reveal)
    }

    func testSectionsOrderFilterAndOrphans() {
        let list = [entry(group: .docker, ports: [6379], repo: "svc"), entry(), entry(group: .system, ports: [5000], repo: nil, branch: nil, orphan: nil),
                    entry(group: .dev, ports: [3000], repo: "api", branch: "feat/pay", orphan: "its folder was deleted")]
        XCTAssertEqual(ServerSections.build(list).map(\.group), [.dev, .docker, .system])
        XCTAssertEqual(ServerSections.build(list, query: "517").first?.servers.count, 1)
        XCTAssertEqual(ServerSections.build(list, query: "feat/").first?.servers.first?.ports, [3000])
        XCTAssertEqual(ServerSections.orphans(list).count, 1)
        XCTAssertEqual(errorMessage(GovernorError.forbidden("protected")), "That is a system process — Governor won't signal it")
    }
}
