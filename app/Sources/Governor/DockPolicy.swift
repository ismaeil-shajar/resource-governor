import AppKit
import GovernorCore

/// Shows the app in the Dock / ⌘-Tab only while a normal window (the main window) is open.
@MainActor
enum DockPolicy {
    private static var observer: NSObjectProtocol?

    static func start() {
        AppearanceMode.load().apply()
        guard observer == nil else { return }
        observer = NotificationCenter.default.addObserver(forName: NSWindow.willCloseNotification, object: nil, queue: .main) { note in
            let closing = note.object as? NSWindow
            // Defer: the closing window is still in NSApp.windows during willClose.
            DispatchQueue.main.async {
                MainActor.assumeIsolated {
                    let open = NSApp.windows.contains { $0 !== closing && $0.isVisible && $0.styleMask.contains(.titled) }
                    if !open { NSApp.setActivationPolicy(.accessory) }
                }
            }
        }
    }

    static func windowOpened() {
        NSApp.setActivationPolicy(.regular)
        NSApp.activate()
    }
}
