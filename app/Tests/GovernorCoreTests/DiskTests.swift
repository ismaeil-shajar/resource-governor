import XCTest
@testable import GovernorCore

final class DiskTests: XCTestCase {
    private let json = """
    {"scannedAt":1800000000000,"scanning":false,"scanMs":82000,"volume":{"totalMB":471000,"freeMB":49000},"roots":["/Users/u/projects"],"staleDays":30,
     "items":[
      {"id":"artifact:/p/old/node_modules","kind":"artifact","label":"node_modules","path":"/p/old/node_modules","owner":"projects/old","sizeMB":1600,
       "lastUsedAt":1796600000000,"inUse":false,"stale":true,"action":{"type":"trash"},"note":null},
      {"id":"artifact:/p/web/node_modules","kind":"artifact","label":"node_modules","path":"/p/web/node_modules","owner":"projects/web","sizeMB":1300,
       "lastUsedAt":1800000000000,"inUse":true,"stale":false,"action":{"type":"trash"},"note":null},
      {"id":"cache:npm","kind":"cache","label":"npm cache","path":"/u/.npm/_cacache","owner":"npm","sizeMB":7000,"lastUsedAt":null,"inUse":false,"stale":false,
       "action":{"type":"command","command":"npm cache clean --force","note":"x"},"note":"x"},
      {"id":"claude:/u/.claude/plugins","kind":"claude","label":"Claude plugins","path":"/u/.claude/plugins","owner":"~/.claude","sizeMB":1200,
       "lastUsedAt":null,"inUse":true,"stale":false,"action":null,"note":null}]}
    """

    func testDecodeTotalsAndFilters() throws {
        let v = try JSONDecoder().decode(DiskView.self, from: Data(json.utf8))
        XCTAssertEqual(v.staleItems.map(\.owner), ["projects/old"])
        XCTAssertEqual(v.total { $0.kind == .artifact }, 2900)
        XCTAssertEqual(v.items.filter(DiskFilter.caches.matches).count, 1)
        XCTAssertEqual(v.items.filter(DiskFilter.stale.matches).count, 1)
        XCTAssertFalse(v.items[1].freeable, "in-use project folder")
        XCTAssertTrue(v.items[2].freeable, "caches can be cleared while used")
        XCTAssertFalse(v.items[3].freeable, "no action")
        XCTAssertEqual(v.items[0].daysUnused(now: Date(timeIntervalSince1970: 1_800_000_000)), 39)
    }
}
