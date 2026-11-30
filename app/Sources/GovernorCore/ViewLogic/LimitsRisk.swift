import Foundation

public enum RiskLevel: Int, Comparable, Sendable {
    case safe, balanced, risky
    public static func < (a: RiskLevel, b: RiskLevel) -> Bool { a.rawValue < b.rawValue }
    public var label: String { switch self { case .safe: "Safe"; case .balanced: "Balanced"; case .risky: "Risky" } }
}

public struct RiskAssessment: Equatable, Sendable {
    public let level: RiskLevel
    public let reason: String
}

/// How risky each limit is for this Mac. Typical heavy job ≈ 2 GB (the default estimate for unknown commands).
public enum LimitsRisk {
    static let typicalJobMB = 2048.0

    /// Share of RAM that `cap` typical jobs could take at once.
    public static func capNormal(_ cap: Int, totalRamMB: Double) -> RiskAssessment {
        let share = Double(cap) * typicalJobMB / max(totalRamMB, 1)
        let gb = Int((totalRamMB / 1024).rounded())
        let need = Int((Double(cap) * typicalJobMB / 1024).rounded())
        switch share {
        case ..<0.25: return RiskAssessment(level: .safe, reason: "\(cap) × ~2 GB ≈ \(need) GB of your \(gb) GB")
        case ..<0.45: return RiskAssessment(level: .balanced, reason: "\(cap) × ~2 GB ≈ \(need) GB — fine unless browsers and VSCode are heavy")
        default: return RiskAssessment(level: .risky, reason: "\(cap) × ~2 GB ≈ \(need) GB can fill your \(gb) GB and start swapping")
        }
    }

    public static func capPressured(_ cap: Int) -> RiskAssessment {
        switch cap {
        case ...1: RiskAssessment(level: .safe, reason: "One at a time while memory is tight")
        case 2: RiskAssessment(level: .balanced, reason: "Two jobs while memory is already tight")
        default: RiskAssessment(level: .risky, reason: "\(cap) jobs while memory is tight — the Mac will likely slow down")
        }
    }

    public static func safety(_ mb: Double) -> RiskAssessment {
        switch mb {
        case ..<512: RiskAssessment(level: .risky, reason: "Almost no room left for you — apps may freeze")
        case ..<1536: RiskAssessment(level: .balanced, reason: "Some room kept for your own apps")
        default: RiskAssessment(level: .safe, reason: "Plenty of room kept for your own apps")
        }
    }

    public static func estimate(_ mb: Double) -> RiskAssessment {
        switch mb {
        case ..<1024: RiskAssessment(level: .risky, reason: "New commands assumed small — big ones may start when they don't fit")
        case ..<2048: RiskAssessment(level: .balanced, reason: "Moderate guess until the real peak is learned")
        default: RiskAssessment(level: .safe, reason: "Cautious guess until the real peak is learned")
        }
    }

    public static func maxWait(_ sec: Int) -> RiskAssessment {
        sec < 180
            ? RiskAssessment(level: .balanced, reason: "Agents give up quickly and re-run more often")
            : RiskAssessment(level: .safe, reason: "Agents wait patiently for their turn")
    }

    /// The riskiest setting decides.
    public static func overall(_ l: Limits, totalRamMB: Double) -> RiskAssessment {
        [capNormal(l.capNormal, totalRamMB: totalRamMB), capPressured(l.capPressured), safety(l.safetyMB),
         estimate(l.defaultEstimateMB), maxWait(l.maxWaitSec)].max { $0.level < $1.level }!
    }
}
