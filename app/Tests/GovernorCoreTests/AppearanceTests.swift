import XCTest
@testable import GovernorCore

final class AppearanceTests: XCTestCase {
    func testDefaultsToDarkAndReadsStoredChoice() {
        let d = UserDefaults(suiteName: "appearance-test-\(UUID())")!
        XCTAssertEqual(AppearanceMode.load(d), .dark)
        d.set("light", forKey: AppearanceMode.key)
        XCTAssertEqual(AppearanceMode.load(d), .light)
        d.set("purple", forKey: AppearanceMode.key)
        XCTAssertEqual(AppearanceMode.load(d), .dark)
    }
}
