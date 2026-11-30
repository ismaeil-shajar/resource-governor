import Foundation

public struct QueueRow: Identifiable, Sendable {
    public let job: Job
    /// Normalized command (signature after "::").
    public let title: String
    /// "repo · worktree"
    public let place: String
    public let waitSec: Double
    public let needs: String
    public let fits: Bool
    public let canRunNow, canMove, canCancel: Bool
    public var id: String { job.id }
}

func commandTitle(_ signature: String) -> String {
    guard let r = signature.range(of: "::") else { return signature }
    return String(signature[r.upperBound...])
}

public enum QueueRows {
    public static func build(_ q: QueueView, now: Date) -> (running: [QueueRow], waiting: [QueueRow], reserved: [QueueRow]) {
        func row(_ j: Job) -> QueueRow {
            let headroom = q.headroomMB
            let dir = URL(fileURLWithPath: j.cwd).lastPathComponent
            let needs = headroom.map { "needs ~\(Format.gb(j.predictedMB)) · \(Format.gb(max($0, 0))) free" }
                ?? "needs ~\(Format.gb(j.predictedMB))"
            return QueueRow(
                job: j, title: commandTitle(j.signature),
                place: j.repo.map { "\($0) · \(dir)" } ?? dir,
                waitSec: max(0, now.timeIntervalSince1970 - j.enqueuedAt / 1000),
                needs: needs, fits: headroom.map { j.predictedMB <= $0 } ?? true,
                canRunNow: j.state == .queued, canMove: j.state == .queued,
                canCancel: j.state == .queued || j.state == .reserved)
        }
        return (q.running.map(row), q.waiting.filter { $0.state == .queued }.map(row),
                q.waiting.filter { $0.state == .reserved }.map(row))
    }
}
