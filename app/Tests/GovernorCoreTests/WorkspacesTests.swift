import XCTest
@testable import GovernorCore

final class WorkspacesTests: XCTestCase {
    func testDecodeAndHelpers() throws {
        let w = try JSONDecoder().decode(Workspace.self, from: Data("""
        {"root":"/o/svc/feat-x","repo":"svc","branch":"feat/x","worktree":"feat-x",
         "sessions":[{"pid":1,"host":"Terminal","tty":"ttys003","memoryMB":400,"idleSec":900,"contextPct":72,"agents":2,"costUsd":3.5,"model":"Opus"},
                     {"pid":2,"host":"iTerm","tty":"ttys009","memoryMB":300,"idleSec":5,"contextPct":10,"agents":1,"costUsd":1,"model":"Opus"}],
         "servers":[{"id":"p:10","name":"vite","ports":[5173],"pid":10,"containerId":null,"memoryMB":200,"orphan":null}],
         "containers":[{"id":"c:abc","name":"redis","ports":[6379],"pid":null,"containerId":"abc","memoryMB":0,"orphan":null}],
         "tests":[],"memoryMB":900,"diskMB":800,"costUsd":4.5,"maxContextPct":72}
        """.utf8))
        XCTAssertEqual(w.title, "svc")
        XCTAssertEqual(w.agents, 3)
        XCTAssertEqual(w.ports, [5173, 6379])
        XCTAssertTrue(w.hasRunning)
        XCTAssertEqual(w.reveal, .terminalTab(app: "iTerm", tty: "/dev/ttys009"), "most recently active session")
    }
}
