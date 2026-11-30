import XCTest
@testable import GovernorCore

final class BridgeFeaturesTests: XCTestCase {
    func testDecodeFeaturesAndBridge() throws {
        let f = try JSONDecoder().decode(FeatureFlags.self, from: Data(#"{"deskbridge":true,"kiri":false,"browserTabs":true}"#.utf8))
        XCTAssertEqual(f, FeatureFlags(deskbridge: true, kiri: false, browserTabs: true))
        let b = try JSONDecoder().decode(BridgeStatus.self, from: Data(#"{"host":"dev@192.168.1.50","connected":true,"error":"","time":1795982483,"paused":false,"socksPort":1080,"enabled":true}"#.utf8))
        XCTAssertEqual(b.headline, "Connected to dev@192.168.1.50")
        XCTAssertTrue(b.enabled)
    }

    func testHeadlinesAndRunner() {
        func s(_ host: String, _ c: Bool, err: String = "", enabled: Bool = true) -> BridgeStatus {
            BridgeStatus(host: host, connected: c, error: err, time: nil, paused: false, socksPort: 1080, enabled: enabled)
        }
        XCTAssertEqual(s("", false).headline, "Not set up")
        XCTAssertEqual(s("u@h", false, err: "cannot reach u@h").headline, "Not connected to u@h")
    }

    func testEnginesShownFollowKiriSwitch() {
        let status = EngineStatus(cliEngine: .docker, testcontainersEngine: .docker,
            engines: [ContainerEngine(id: .docker, name: "Docker Desktop", running: true, footprintMB: 500),
                      ContainerEngine(id: .kiri, name: "Kiri", running: false, footprintMB: 0)], warning: nil)
        XCTAssertEqual(status.visible(kiri: false).map(\.name), ["Docker Desktop"])
        XCTAssertEqual(status.visible(kiri: true).map(\.name), ["Docker Desktop", "Kiri"])
    }
}
