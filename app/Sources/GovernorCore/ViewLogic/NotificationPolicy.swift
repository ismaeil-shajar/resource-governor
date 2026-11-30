import Foundation

public struct GovNotification: Equatable, Sendable {
    public let id: String
    public let title: String
    public let body: String
}

/// Decides which notifications to post; one per waiting job, at most one critical alert per cooldown, none offline.
public struct NotificationPolicy: Sendable {
    private let criticalCooldown: TimeInterval
    private var notifiedJobs = Set<String>()
    private var lastPressure: Pressure?
    private var lastCritical: Date?

    /// When the last critical alert was shown — save it so the cooldown survives an app relaunch.
    public var lastCriticalAt: Date? { lastCritical }

    public init(criticalCooldown: TimeInterval = 900, lastCritical: Date? = nil) {
        self.criticalCooldown = criticalCooldown
        self.lastCritical = lastCritical
    }

    public mutating func evaluate(now: Date, state: ConnectionState, snapshot: Snapshot?, queue: QueueView?,
                                  prefs: NotificationPrefs) -> [GovNotification] {
        guard prefs.enabled, state == .online else { return [] }
        var out: [GovNotification] = []

        if let q = queue {
            let waiting = q.waiting.filter { $0.state == .queued || $0.state == .reserved }
            notifiedJobs.formIntersection(waiting.map(\.id))   // forget jobs that left the queue
            for j in waiting where !notifiedJobs.contains(j.id) {
                let waited = now.timeIntervalSince1970 - j.enqueuedAt / 1000
                guard waited >= Double(prefs.waitMinutes * 60) else { continue }
                notifiedJobs.insert(j.id)
                let free = q.headroomMB.map { ", \(Format.gb(max($0, 0))) free" } ?? ""
                out.append(GovNotification(id: "wait-\(j.id)",
                                           title: "Waiting \(Format.duration(waited)) — \(commandTitle(j.signature))",
                                           body: "\(j.repo ?? URL(fileURLWithPath: j.cwd).lastPathComponent) · needs ~\(Format.gb(j.predictedMB))\(free)"))
            }
        }

        if let s = snapshot {
            let becameCritical = s.pressure == .critical && lastPressure != .critical
            if prefs.critical, becameCritical, lastCritical.map({ now.timeIntervalSince($0) >= criticalCooldown }) ?? true {
                lastCritical = now
                let biggest = s.families.filter { $0.family != .other }.max { $0.footprintMB < $1.footprintMB }
                out.append(GovNotification(id: "critical-\(Int(now.timeIntervalSince1970))",
                                           title: "Memory pressure critical",
                                           body: "Swap \(Format.swap(s))" + (biggest.map { " · biggest: \($0.family.rawValue) \(Format.gb($0.footprintMB))" } ?? "")))
            }
            lastPressure = s.pressure
        }
        return out
    }
}
