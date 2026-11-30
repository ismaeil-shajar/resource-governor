import XCTest
@testable import GovernorCore

final class ModelsTests: XCTestCase {
    func testDecodesRealSnapshot() throws {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "snapshot", withExtension: "json", subdirectory: "Fixtures"))
        let snap = try JSONDecoder().decode(Snapshot.self, from: Data(contentsOf: url))
        XCTAssertEqual(snap.families.count, 9)
        XCTAssertGreaterThan(snap.usedMB, 0)
        XCTAssertEqual(snap.totalRamMB, 18432)
    }

    func testFamilyIDRawValues() throws {
        let decoded = try JSONDecoder().decode([FamilyID].self, from: Data(#"["claude-cli","claude-vscode","mcp"]"#.utf8))
        XCTAssertEqual(decoded, [.claudeCLI, .claudeVSCode, .mcp])
    }
}
