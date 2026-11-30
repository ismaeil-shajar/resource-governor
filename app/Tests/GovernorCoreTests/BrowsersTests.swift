import XCTest
@testable import GovernorCore

final class BrowsersTests: XCTestCase {
    func testDecodeAndLabels() throws {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "browsers", withExtension: "json", subdirectory: "Fixtures"))
        let v = try JSONDecoder().decode(BrowsersView.self, from: Data(contentsOf: url))
        XCTAssertEqual(v.browsers.map(\.name), ["Firefox", "Brave"])
        XCTAssertEqual(v.browsers[0].tabSummary, "9 tabs · 6 awake · 3 asleep")
        XCTAssertEqual(v.browsers[1].tabSummary, "add-on not connected")
        XCTAssertEqual(v.browsers[0].sites[0].label, "console.aws.amazon.com · acme-prod")
        XCTAssertEqual(v.settings.neverSleep, ["mail.google.com"])
    }
}

final class BrowserTabsTests: XCTestCase {
    func testSiteWithTabsAndOldFormat() throws {
        let new = try JSONDecoder().decode(BrowserSite.self, from: Data("""
        {"host":"a.com","container":null,"tabs":2,"awake":1,"favIcon":"https://a.com/f.ico",
         "items":[{"id":7,"windowId":1,"title":"Inbox","favIcon":null,"active":true,"pinned":false,"audible":false,"discarded":false,"lastAccessed":5}]}
        """.utf8))
        XCTAssertEqual(new.items.first?.title, "Inbox")
        XCTAssertEqual(new.favIcon, "https://a.com/f.ico")
        let old = try JSONDecoder().decode(BrowserSite.self, from: Data(#"{"host":"a.com","container":null,"tabs":2,"awake":1}"#.utf8))
        XCTAssertTrue(old.items.isEmpty)
        XCTAssertNil(old.favIcon)
    }
}

final class TopAppsTests: XCTestCase {
    func testDecode() throws {
        let a = try JSONDecoder().decode(TopApp.self, from: Data(#"{"bundlePath":"/Applications/Slack.app","name":"Slack","memoryMB":1200,"cpu":26,"processCount":2,"mainPid":11,"family":"other","protected":false}"#.utf8))
        XCTAssertEqual(a.id, "/Applications/Slack.app")
        XCTAssertFalse(a.protected)
    }
}
