import Foundation

/// The window/popover look, chosen in Features. Stored per Mac in UserDefaults.
public enum AppearanceMode: String, CaseIterable, Sendable {
    case dark, light, system

    public static let key = "appearance"
    /// The owner's choice before this became a setting.
    public static let `default`: AppearanceMode = .dark

    public var label: String {
        switch self {
        case .dark: "Dark"
        case .light: "Light"
        case .system: "Same as macOS"
        }
    }

    public static func load(_ defaults: UserDefaults = .standard) -> AppearanceMode {
        defaults.string(forKey: key).flatMap(AppearanceMode.init(rawValue:)) ?? .default
    }
}
