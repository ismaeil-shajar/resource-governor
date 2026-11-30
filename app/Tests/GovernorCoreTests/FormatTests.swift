import XCTest
@testable import GovernorCore

final class FormatTests: XCTestCase {
    func testGB() {
        XCTAssertEqual(Format.gb(9420), "9.2G")
        XCTAssertEqual(Format.gb(512), "0.5G")
    }

    func testSwap() {
        let s = Snapshot.sample(swapUsedMB: 18447.69, swapTotalMB: 19456)
        XCTAssertEqual(Format.swap(s), "18.0 / 19.0G")
    }

    func testUsedPercent() {
        XCTAssertEqual(Format.usedPercent(Snapshot.sample(totalRamMB: 18432, usedMB: 11660)), 63)
    }
}

extension Snapshot {
    static func sample(totalRamMB: Double = 18432, usedMB: Double = 9000, swapUsedMB: Double = 0, swapTotalMB: Double = 0, pressure: Pressure = .normal) -> Snapshot {
        Snapshot(ts: 0, totalRamMB: totalRamMB, pressure: pressure, swapUsedMB: swapUsedMB, swapTotalMB: swapTotalMB,
                 freeMB: 400, compressorMB: 1000, usedMB: usedMB, families: [], top: [], claudeSessions: 0)
    }
}

final class ProcessNameTests: XCTestCase {
    func testNamesWithSpaces() {
        XCTAssertEqual(Format.processName("/Applications/Visual Studio Code.app/Contents/Frameworks/Code Helper (Plugin).app/Contents/MacOS/Code Helper (Plugin) --type=utility"), "Code Helper (Plugin)")
        XCTAssertEqual(Format.processName("/Library/Application Support/Foo/pmd"), "pmd")
        XCTAssertEqual(Format.processName("node /x/jest/bin/jest.js --config a.json"), "node")
        XCTAssertEqual(Format.processName("claude --plugin-dir /a b"), "claude")
        XCTAssertEqual(Format.processName("/System/Library/Frameworks/Virtualization.framework/Versions/A/XPCServices/com.apple.Virtualization.VirtualMachine.xpc/Contents/MacOS/com.apple.Virtualization.VirtualMachine"), "Container VM")
        XCTAssertEqual(Format.processName("/Users/me/.local/share/claude/versions/2.1.332 --resume"), "claude")
        XCTAssertEqual(Format.processName("2.1.332"), "claude")
    }
}
