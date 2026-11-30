import Foundation

public enum DiskKind: String, Codable, Sendable { case artifact, cache, claude, runtime }

public struct DiskAction: Codable, Sendable, Equatable, Hashable {
    public let type: String          // "trash" | "command"
    public let command: String?
    public let note: String?
    public var isTrash: Bool { type == "trash" }
}

public struct DiskItem: Codable, Sendable, Identifiable, Equatable, Hashable {
    public let id: String
    public let kind: DiskKind
    public let label: String
    public let path: String
    public let owner: String
    public let sizeMB: Double
    /// Epoch ms.
    public let lastUsedAt: Double?
    public let inUse: Bool
    public let stale: Bool
    public let action: DiskAction?
    public let note: String?

    public func daysUnused(now: Date = .now) -> Int? {
        lastUsedAt.map { max(0, Int((now.timeIntervalSince1970 * 1000 - $0) / 86_400_000)) }
    }

    /// Can be freed from the app right now.
    public var freeable: Bool { action != nil && (!inUse || kind == .cache) }
}

public struct DiskVolume: Codable, Sendable, Equatable { public let totalMB: Double; public let freeMB: Double }

public struct DiskView: Codable, Sendable {
    public let scannedAt: Double?
    public let scanning: Bool
    public let scanMs: Double?
    public let volume: DiskVolume?
    public let items: [DiskItem]
    public let roots: [String]
    public let staleDays: Int

    public func total(_ f: (DiskItem) -> Bool) -> Double { items.filter(f).reduce(0) { $0 + $1.sizeMB } }
    /// Stale project folders, cold Claude transcripts and old Node versions: safe to trash.
    public var staleItems: [DiskItem] { items.filter { $0.stale && $0.freeable && $0.action?.isTrash == true } }
}

public struct DiskFreeResult: Codable, Sendable { public let ok: Bool; public let freedMB: Double; public let message: String }

public enum DiskFilter: String, CaseIterable, Sendable, Identifiable {
    case all = "All", stale = "Unused", projects = "Projects", caches = "Caches", claude = "Claude", runtimes = "Node"
    public var id: String { rawValue }

    public func matches(_ i: DiskItem) -> Bool {
        switch self {
        case .all: true
        case .stale: i.stale
        case .projects: i.kind == .artifact
        case .caches: i.kind == .cache
        case .claude: i.kind == .claude
        case .runtimes: i.kind == .runtime
        }
    }
}
