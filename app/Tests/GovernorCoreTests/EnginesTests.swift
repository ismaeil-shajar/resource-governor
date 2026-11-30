import XCTest
@testable import GovernorCore

final class EnginesTests: XCTestCase {
    func testSecurityAndMacOSFamiliesDecode() throws {
        let f = try JSONDecoder().decode([FamilyID].self, from: Data(#"["security","macos","other"]"#.utf8))
        XCTAssertEqual(f, [.security, .macos, .other])
    }

    func testKiriAndUnknownFamiliesDecode() throws {
        let f = try JSONDecoder().decode([FamilyID].self, from: Data(#"["kiri","docker","martian"]"#.utf8))
        XCTAssertEqual(f, [.kiri, .docker, .other])
    }

    func testEngineStatusFixture() throws {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "engines", withExtension: "json", subdirectory: "Fixtures"))
        let s = try JSONDecoder().decode(EngineStatus.self, from: Data(contentsOf: url))
        XCTAssertEqual(s.cliEngine, .kiri)
        XCTAssertEqual(s.engines.map(\.name), ["Docker Desktop", "Kiri"])
        XCTAssertNotNil(s.warning)
    }

    func testUnknownEngineId() throws {
        let s = try JSONDecoder().decode(EngineStatus.self, from: Data(#"{"cliEngine":"colima","testcontainersEngine":"docker","engines":[],"warning":null}"#.utf8))
        XCTAssertEqual(s.cliEngine, .other)
    }
}
