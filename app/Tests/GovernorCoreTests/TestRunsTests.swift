import XCTest
@testable import GovernorCore

final class TestRunsTests: XCTestCase {
    func testDecodeAndPlace() throws {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "tests", withExtension: "json", subdirectory: "Fixtures"))
        struct B: Decodable { let runs: [TestRun] }
        let runs = try JSONDecoder().decode(B.self, from: Data(contentsOf: url)).runs
        XCTAssertEqual(runs.map(\.place), ["Orca · billing-service · checkout-base", "VSCode · web"])
        XCTAssertEqual(runs[0].startedBy, "Claude session 11")
        XCTAssertNil(runs[1].startedBy)
    }

    func testNotATestMessage() {
        XCTAssertEqual(errorMessage(GovernorError.conflict("not_a_test")), "That process is no longer a running test")
    }
}
