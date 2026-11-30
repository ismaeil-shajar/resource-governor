import Foundation

public struct LimitsDraft: Equatable, Sendable {
    public var limits: Limits

    public init(_ l: Limits) { limits = l }

    /// Same ranges the daemon enforces; capPressured ≤ capNormal.
    public mutating func clamp() {
        limits.capNormal = min(max(limits.capNormal, 1), 8)
        limits.capPressured = min(max(limits.capPressured, 1), limits.capNormal)
        limits.safetyMB = min(max(limits.safetyMB, 0), 8192)
        limits.defaultEstimateMB = min(max(limits.defaultEstimateMB, 128), 16384)
        limits.maxWaitSec = min(max(limits.maxWaitSec, 60), 540)
    }

    /// Only the changed fields, or nil when nothing changed.
    public func patch(from o: Limits) -> LimitsPatch? {
        let l = limits
        let p = LimitsPatch(
            paused: l.paused != o.paused ? l.paused : nil,
            capNormal: l.capNormal != o.capNormal ? l.capNormal : nil,
            capPressured: l.capPressured != o.capPressured ? l.capPressured : nil,
            safetyMB: l.safetyMB != o.safetyMB ? l.safetyMB : nil,
            defaultEstimateMB: l.defaultEstimateMB != o.defaultEstimateMB ? l.defaultEstimateMB : nil,
            maxWaitSec: l.maxWaitSec != o.maxWaitSec ? l.maxWaitSec : nil)
        return p == LimitsPatch() ? nil : p
    }
}

public struct NotificationPrefs: Equatable, Sendable {
    public var enabled = true
    public var waitMinutes = 5
    public var critical = true

    public init() {}

    public static func load(_ d: UserDefaults) -> NotificationPrefs {
        var p = NotificationPrefs()
        if d.object(forKey: "notify.enabled") != nil { p.enabled = d.bool(forKey: "notify.enabled") }
        if d.object(forKey: "notify.waitMinutes") != nil { p.waitMinutes = d.integer(forKey: "notify.waitMinutes") }
        if d.object(forKey: "notify.critical") != nil { p.critical = d.bool(forKey: "notify.critical") }
        return p
    }

    public func save(_ d: UserDefaults) {
        d.set(enabled, forKey: "notify.enabled")
        d.set(waitMinutes, forKey: "notify.waitMinutes")
        d.set(critical, forKey: "notify.critical")
    }
}
