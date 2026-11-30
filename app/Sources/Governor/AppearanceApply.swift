import AppKit
import SwiftUI
import GovernorCore

extension AppearanceMode {
    /// nil = follow macOS.
    var colorScheme: ColorScheme? {
        switch self {
        case .dark: .dark
        case .light: .light
        case .system: nil
        }
    }

    /// Sets the whole app (window chrome, menus, popover) to this look.
    @MainActor func apply() {
        // NSApplication.shared, not NSApp: NSApp is still nil in App.init.
        NSApplication.shared.appearance = switch self {
        case .dark: NSAppearance(named: .darkAqua)
        case .light: NSAppearance(named: .aqua)
        case .system: nil
        }
    }
}
