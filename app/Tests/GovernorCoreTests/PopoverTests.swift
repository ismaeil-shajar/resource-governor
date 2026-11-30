import XCTest
@testable import GovernorCore

final class PopoverTests: XCTestCase {
    func b(_ connected: Bool, enabled: Bool = true, time: Double? = 1_000) -> BridgeStatus {
        BridgeStatus(host: "u@h", connected: connected, error: "", time: time, paused: false, socksPort: 1080, enabled: enabled)
    }

    func testBridgeIndicator() {
        let on = FeatureFlags(deskbridge: true, kiri: false, browserTabs: true)
        let off = FeatureFlags(deskbridge: false, kiri: false, browserTabs: true)
        XCTAssertEqual(BridgeIndicator.of(features: on, bridge: b(true)), .connected)
        XCTAssertEqual(BridgeIndicator.of(features: on, bridge: b(false)), .disconnected)
        XCTAssertEqual(BridgeIndicator.of(features: off, bridge: b(true, enabled: false)), .hidden)
        XCTAssertEqual(BridgeIndicator.of(features: nil, bridge: nil), .hidden)
    }

    func testMenuBarSuffix() {
        XCTAssertEqual(BridgeIndicator.connected.menuSuffix(paused: false), " ⇄")
        XCTAssertEqual(BridgeIndicator.connected.menuSuffix(paused: true), " ⇄ paused")
        XCTAssertEqual(BridgeIndicator.disconnected.menuSuffix(paused: false), " ⇄ off")
        XCTAssertEqual(BridgeIndicator.hidden.menuSuffix(paused: true), "")
    }

    func testConnectedFor() {
        let now = Date(timeIntervalSince1970: 1_000 + 2 * 3600 + 14 * 60)
        XCTAssertEqual(b(true).connectedFor(now: now), "connected 2h 14m")
        XCTAssertNil(b(false).connectedFor(now: now))
        XCTAssertNil(b(true, time: nil).connectedFor(now: now))
    }
}
