import Foundation

public enum Trend: Equatable, Sendable { case up(Int), down(Int), flat, unknown }

public struct ProfileRow: Identifiable, Sendable {
    public let profile: Profile
    public let command: String
    public let repo: String
    public let trend: Trend
    public var id: String { profile.signature }

    public init(_ p: Profile) {
        profile = p
        if let r = p.signature.range(of: "::") {
            repo = String(p.signature[..<r.lowerBound]); command = String(p.signature[r.upperBound...])
        } else {
            repo = "—"; command = p.signature
        }
        switch p.trendPct {
        case nil: trend = .unknown
        case let t? where abs(t) < 10: trend = .flat
        case let t? where t > 0: trend = .up(Int(t.rounded()))
        case let t?: trend = .down(Int((-t).rounded()))
        }
    }
}
