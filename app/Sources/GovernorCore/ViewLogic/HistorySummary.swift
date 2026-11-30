import Foundation

public struct HistorySummary: Equatable, Sendable {
    public let criticalMinutes, warnMinutes, jobsQueued, jobsAdmitted: Int
    public let avgWaitSec, longestWaitSec: Double

    public init(criticalMinutes: Int, warnMinutes: Int, jobsQueued: Int, jobsAdmitted: Int, avgWaitSec: Double, longestWaitSec: Double) {
        self.criticalMinutes = criticalMinutes; self.warnMinutes = warnMinutes; self.jobsQueued = jobsQueued
        self.jobsAdmitted = jobsAdmitted; self.avgWaitSec = avgWaitSec; self.longestWaitSec = longestWaitSec
    }

    public static func compute(points: [MinutePoint], events: [JobEvent]) -> HistorySummary {
        let waits = events.filter { $0.kind == .admitted }.compactMap { $0.detail?.waitedMs }.map { $0 / 1000 }
        return HistorySummary(
            criticalMinutes: points.filter { $0.pressure == .critical }.count,
            warnMinutes: points.filter { $0.pressure == .warn }.count,
            jobsQueued: events.filter { $0.kind == .queued }.count,
            jobsAdmitted: events.filter { $0.kind == .admitted }.count,
            avgWaitSec: waits.isEmpty ? 0 : waits.reduce(0, +) / Double(waits.count),
            longestWaitSec: waits.max() ?? 0)
    }
}

public enum Downsample {
    private static func rank(_ p: Pressure) -> Int { switch p { case .normal: 0; case .warn: 1; case .critical: 2 } }

    /// Fixed-size buckets keeping the worst pressure and the max used/swap, stamped with the bucket's first ts.
    public static func worst(_ pts: [MinutePoint], maxPoints: Int) -> [MinutePoint] {
        guard pts.count > maxPoints, maxPoints > 0 else { return pts }
        return (0..<maxPoints).map { b in
            let bucket = pts[(b * pts.count / maxPoints)..<((b + 1) * pts.count / maxPoints)]
            return MinutePoint(ts: bucket.first!.ts,
                               pressure: bucket.map(\.pressure).max { rank($0) < rank($1) }!,
                               usedMB: bucket.map(\.usedMB).max()!,
                               swapUsedMB: bucket.map(\.swapUsedMB).max()!)
        }
    }
}
