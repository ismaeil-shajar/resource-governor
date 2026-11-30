import XCTest
@testable import GovernorCore

final class PaletteSearchTests: XCTestCase {
    let entries: [PaletteSearch.Entry] = [
        .init(title: "Stop all tests", keywords: "jest vitest kill"),
        .init(title: "Free port 3000 — node server", keywords: "web main"),
        .init(title: "Quit Slack", keywords: "app"),
        .init(title: "Force quit Slack", keywords: "app kill"),
        .init(title: "Stop everything in billing-service · feat-x", keywords: "feat/x workspace"),
    ]

    func testRanking() {
        XCTAssertEqual(PaletteSearch.rank(entries, query: "3000").first, 1)
        XCTAssertEqual(PaletteSearch.rank(entries, query: "slack").prefix(2).sorted(), [2, 3])
        XCTAssertEqual(PaletteSearch.rank(entries, query: "slack").first, 2, "shorter title wins the tie")
        XCTAssertEqual(PaletteSearch.rank(entries, query: "force slack"), [3])
        XCTAssertEqual(PaletteSearch.rank(entries, query: "feat/x").first, 4, "keyword match")
        XCTAssertEqual(PaletteSearch.rank(entries, query: "jest"), [0])
        XCTAssertEqual(PaletteSearch.rank(entries, query: "sbsrv").first, 4, "letters in order")
        XCTAssertEqual(PaletteSearch.rank(entries, query: "zzz"), [])
        XCTAssertEqual(PaletteSearch.rank(entries, query: ""), [0, 1, 2, 3, 4])
    }
}
