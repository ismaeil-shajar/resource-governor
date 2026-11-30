import XCTest
@testable import GovernorCore

final class TestDbTests: XCTestCase {
    private func view(enabled: Bool = true, leases: Int = 0, pg: String? = "18", running: Bool = true) throws -> TestDbView {
        let lease = #"{"id":"a1","repo":"svc","cwd":"/w/svc-wt","pid":9,"command":"pnpm test:e2e","database":"gov_lease_a1","redisIndex":2,"createdAt":0}"#
        let json = """
        {"enabled":\(enabled),"status":{"installed":{"postgres":\(pg.map { "\"\($0)\"" } ?? "null"),"redis":"installed"},
         "postgres":{"running":\(running),"port":54329,"version":"18"},"redis":{"running":\(running),"port":63799}},
         "leases":[\(Array(repeating: lease, count: leases).joined(separator: ","))],
         "templates":[{"name":"gov_tpl_svc_1","repo":"svc","seedHash":"1","createdAt":0,"lastUsed":0}],"disabledRepos":[]}
        """
        return try JSONDecoder().decode(TestDbView.self, from: Data(json.utf8))
    }

    func testHeadlineAndMissing() throws {
        XCTAssertEqual(try view(enabled: false).headline, "Off — e2e runs start their own containers")
        XCTAssertEqual(try view().headline, "Ready — no test runs right now")
        XCTAssertEqual(try view(running: false).headline, "Starts with the next e2e run")
        XCTAssertEqual(try view(leases: 2).headline, "2 test runs using shared databases")
        XCTAssertEqual(try view(pg: nil).missing, ["brew install postgresql@18"])
        XCTAssertEqual(TestDbView.place(try view(leases: 1).leases[0]), "svc-wt")
    }

    func testFeatureFlagsDecodeWithoutTestdb() throws {
        let f = try JSONDecoder().decode(FeatureFlags.self, from: Data(#"{"deskbridge":true,"kiri":false,"browserTabs":true}"#.utf8))
        XCTAssertFalse(f.testdb)
        let g = try JSONDecoder().decode(FeatureFlags.self, from: Data(#"{"deskbridge":true,"kiri":false,"browserTabs":true,"testdb":true}"#.utf8))
        XCTAssertTrue(g.testdb)
    }
}
