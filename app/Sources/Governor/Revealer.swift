import AppKit
import GovernorCore

/// Brings the window that runs a server to the front: the exact Terminal / iTerm tab (by tty), the editor
/// window for its folder, or just the hosting app.
enum Revealer {
    @MainActor
    static func reveal(_ target: RevealTarget) -> String? {
        switch target {
        case .terminalTab(let app, let tty):
            return runScript(app == "iTerm" ? iTermScript(tty) : terminalScript(tty))
        case .openFolder(let bundleID, let path):
            guard let appURL = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleID) else { return "App not found" }
            NSWorkspace.shared.open([URL(fileURLWithPath: path)], withApplicationAt: appURL, configuration: NSWorkspace.OpenConfiguration())
            return nil
        case .activateBundle(let bundleID, let name):
            if let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleID) {
                NSWorkspace.shared.openApplication(at: url, configuration: NSWorkspace.OpenConfiguration())
                return nil
            }
            return reveal(.activate(app: name))
        case .activate(let app):
            let p = Process()
            p.executableURL = URL(fileURLWithPath: "/usr/bin/open")
            p.arguments = ["-a", app]
            do { try p.run() } catch { return "Couldn't open \(app)" }
            return nil
        }
    }

    static func openInBrowser(port: Int) {
        if let url = URL(string: "http://localhost:\(port)") { NSWorkspace.shared.open(url) }
    }

    /// Returns an error message, or nil on success.
    @MainActor
    private static func runScript(_ source: String) -> String? {
        var err: NSDictionary?
        let result = NSAppleScript(source: source)?.executeAndReturnError(&err)
        if err != nil { return "macOS blocked it — allow Governor under Privacy & Security › Automation" }
        return result?.booleanValue == false ? "That tab is gone" : nil
    }

    private static func quoted(_ s: String) -> String { "\"\(s.replacingOccurrences(of: "\"", with: ""))\"" }

    private static func terminalScript(_ tty: String) -> String {
        """
        tell application "Terminal"
            repeat with w in windows
                repeat with t in tabs of w
                    if tty of t is \(quoted(tty)) then
                        set selected tab of w to t
                        set index of w to 1
                        activate
                        return true
                    end if
                end repeat
            end repeat
            return false
        end tell
        """
    }

    private static func iTermScript(_ tty: String) -> String {
        """
        tell application "iTerm"
            repeat with w in windows
                repeat with t in tabs of w
                    repeat with s in sessions of t
                        if tty of s is \(quoted(tty)) then
                            select w
                            tell t to select
                            tell s to select
                            activate
                            return true
                        end if
                    end repeat
                end repeat
            end repeat
            return false
        end tell
        """
    }
}
