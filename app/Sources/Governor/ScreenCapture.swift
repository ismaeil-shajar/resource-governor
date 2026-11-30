import AppKit
import SwiftUI
import GovernorCore

/// `Governor --capture <dir>`: launches with the demo data, walks through the main screens, the ⌃⌥G palette, the ⌃⌥R rewrite panel and the
/// menu-bar popover, saves each as a PNG, then quits. Used for the README screenshots (docs/screenshots).
/// The app draws its own windows into images, so no Screen Recording permission is needed.
@MainActor
enum ScreenCapture {
    static let selectSection = Notification.Name("GovernorCaptureSelectSection")

    nonisolated static var outputDir: URL? {
        let args = CommandLine.arguments
        guard let i = args.firstIndex(of: "--capture"), i + 1 < args.count else { return nil }
        return URL(fileURLWithPath: args[i + 1], isDirectory: true)
    }

    /// Screens in README order: (file name, sidebar section).
    static let screens: [(String, Section)] = [("overview", .overview), ("sessions", .sessions)]

    static func run(store: Store, into dir: URL) {
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        Task { @MainActor in
            guard let window = await waitForMainWindow() else { fail("main window never opened"); return }
            window.setContentSize(NSSize(width: 1240, height: 800))
            window.center()
            try? await Task.sleep(for: .seconds(2.5))
            for (name, section) in screens {
                NotificationCenter.default.post(name: selectSection, object: section.rawValue)
                try? await Task.sleep(for: .seconds(2.2))      // screen loads its (demo) data
                save(window, dir.appendingPathComponent("\(name).png"))
            }
            // Command palette with a query typed in.
            PaletteController.shared.show()
            try? await Task.sleep(for: .seconds(1.5))
            if let panel = NSApp.windows.first(where: { $0 is NSPanel && $0.isVisible }) { save(panel, dir.appendingPathComponent("palette.png")) }
            PaletteController.shared.close()
            // Rewrite with Claude (⌃⌥R) with a finished rewrite.
            RewriteController.shared.showDemo(
                text: "hey team, i think we should of moved the release to thursday cause the tests was failing alot yesterday and nobody had time to look in to it",
                result: "Hi team, I suggest we move the release to Thursday. The tests failed repeatedly yesterday, and no one had time to investigate.",
                style: .formal, sourceName: "Slack")
            try? await Task.sleep(for: .seconds(1.5))
            if let panel = NSApp.windows.first(where: { $0 is NSPanel && $0.isVisible }) { save(panel, dir.appendingPathComponent("rewrite.png")) }
            RewriteController.shared.close()
            // Menu-bar popover, drawn in a plain window (the real one only opens from a click).
            let popover = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 360, height: 640), styleMask: [.borderless], backing: .buffered, defer: false)
            popover.contentView = NSHostingView(rootView: MenuBarPopover(store: store).frame(width: 360).fixedSize(horizontal: false, vertical: true)
                .background(Color(nsColor: .windowBackgroundColor)))
            popover.setContentSize(popover.contentView!.fittingSize)
            popover.orderFront(nil)
            try? await Task.sleep(for: .seconds(3))
            save(popover, dir.appendingPathComponent("menubar.png"), frameOnly: false)
            print("saved screenshots to \(dir.path)")
            NSApp.terminate(nil)
        }
    }

    private static func waitForMainWindow() async -> NSWindow? {
        for _ in 0..<60 {
            // The title follows the current screen ("Overview"…); the SwiftUI scene id stays "main".
            if let w = NSApp.windows.first(where: { ($0.identifier?.rawValue.hasPrefix("main") ?? false) && $0.isVisible }) { return w }
            if let w = NSApp.windows.first(where: { !($0 is NSPanel) && $0.styleMask.contains(.titled) && $0.isVisible && $0.frame.width > 600 }) { return w }
            try? await Task.sleep(for: .milliseconds(250))
        }
        return nil
    }

    /// Draws the window (with its title bar and toolbar) into a PNG at the screen's scale.
    private static func save(_ window: NSWindow, _ url: URL, frameOnly: Bool = true) {
        guard let view = frameOnly ? (window.contentView?.superview ?? window.contentView) : window.contentView,
              let rep = view.bitmapImageRepForCachingDisplay(in: view.bounds) else { return }
        view.cacheDisplay(in: view.bounds, to: rep)
        try? rep.representation(using: .png, properties: [:])?.write(to: url)
    }

    private static func fail(_ msg: String) {
        FileHandle.standardError.write("capture failed: \(msg)\n".data(using: .utf8)!)
        NSApp.terminate(nil)
    }
}
