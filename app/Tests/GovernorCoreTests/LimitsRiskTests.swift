import XCTest
@testable import GovernorCore

final class LimitsRiskTests: XCTestCase {
    let ram = 18432.0

    func testConcurrentJobsScaleWithRAM() {
        XCTAssertEqual(LimitsRisk.capNormal(2, totalRamMB: ram).level, .safe)      // ~4 GB of 18
        XCTAssertEqual(LimitsRisk.capNormal(3, totalRamMB: ram).level, .balanced)
        XCTAssertEqual(LimitsRisk.capNormal(5, totalRamMB: ram).level, .risky)
        XCTAssertEqual(LimitsRisk.capNormal(5, totalRamMB: 65536).level, .safe)    // bigger Mac, more room
        XCTAssertTrue(LimitsRisk.capNormal(5, totalRamMB: ram).reason.contains("18"))
    }

    func testUnderPressure() {
        XCTAssertEqual(LimitsRisk.capPressured(1).level, .safe)
        XCTAssertEqual(LimitsRisk.capPressured(2).level, .balanced)
        XCTAssertEqual(LimitsRisk.capPressured(3).level, .risky)
    }

    func testSafetyMarginLowIsRisky() {
        XCTAssertEqual(LimitsRisk.safety(256).level, .risky)
        XCTAssertEqual(LimitsRisk.safety(1024).level, .balanced)
        XCTAssertEqual(LimitsRisk.safety(2048).level, .safe)
    }

    func testEstimateLowIsRisky() {
        XCTAssertEqual(LimitsRisk.estimate(512).level, .risky)
        XCTAssertEqual(LimitsRisk.estimate(1536).level, .balanced)
        XCTAssertEqual(LimitsRisk.estimate(2048).level, .safe)
    }

    func testShortWaitMeansMoreRetries() {
        XCTAssertEqual(LimitsRisk.maxWait(60).level, .balanced)
        XCTAssertEqual(LimitsRisk.maxWait(540).level, .safe)
    }

    func testOverallIsTheWorst() {
        let l = Limits(capNormal: 5, capPressured: 1, safetyMB: 2048, defaultEstimateMB: 2048, maxWaitSec: 540)
        XCTAssertEqual(LimitsRisk.overall(l, totalRamMB: ram).level, .risky)
        XCTAssertEqual(LimitsRisk.overall(Limits(), totalRamMB: ram).level, .balanced)          // default 1 GB margin
        XCTAssertEqual(LimitsRisk.overall(Limits(safetyMB: 2048), totalRamMB: ram).level, .safe)
    }
}
