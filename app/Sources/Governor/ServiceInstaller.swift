import AppKit
import SwiftUI
import GovernorCore

/// Installs the background service from inside the app (DMG builds carry it in Contents/Resources/governor):
/// a per-user LaunchAgent that runs governord with the Node ≥ 24 already on the Mac, plus the `gov` command.
/// Developer builds (scripts/bundle-app.sh) don't carry it and use scripts/install.sh instead.
enum ServiceInstaller {
    static let label = "com.resourcegovernor.daemon"

    /// Contents/Resources/governor when this build carries the service.
    static var bundledRoot: URL? {
        guard let r = Bundle.main.resourceURL?.appendingPathComponent("governor"),
              FileManager.default.fileExists(atPath: r.appendingPathComponent("daemon/dist/main.js").path) else { return nil }
        return r
    }

    static var plistURL: URL {
        FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/LaunchAgents/\(label).plist")
    }

    static var isInstalled: Bool { FileManager.default.fileExists(atPath: plistURL.path) }

    /// True when the app is somewhere a LaunchAgent can keep pointing at (not the DMG, not App Translocation).
    static var isInStableLocation: Bool {
        let p = Bundle.main.bundlePath
        return !p.hasPrefix("/Volumes/") && !p.contains("/AppTranslocation/")
    }

    /// Path of a Node ≥ 24 the service would use, or nil (same search as the launcher: nvm, then Homebrew).
    static func findNode() -> String? {
        guard let root = bundledRoot else { return nil }
        let out = run("/bin/bash", ["-c", "source \"$0\" --source-only && resolve_node", root.appendingPathComponent("scripts/governord-launch.sh").path])
        return out.status == 0 ? out.text.trimmingCharacters(in: .whitespacesAndNewlines) : nil
    }

    enum Failure: Error, LocalizedError {
        case notBundled, wrongLocation, noNode, launchctl(String), notHealthy
        var errorDescription: String? {
            switch self {
            case .notBundled: "This build doesn't include the service — run scripts/install.sh from the repository."
            case .wrongLocation: "Move Governor to your Applications folder first, then open it from there."
            case .noNode: "Node.js 24 or newer is needed. Install it with Homebrew (brew install node) or nvm, then try again."
            case .launchctl(let m): "macOS refused to start the service: \(m)"
            case .notHealthy: "The service started but doesn't answer yet — see ~/Library/Logs/ResourceGovernor/daemon.log"
            }
        }
    }

    /// Write the LaunchAgent, (re)start it, link `gov` into ~/.local/bin, and wait until it answers.
    static func install() async throws {
        guard let root = bundledRoot else { throw Failure.notBundled }
        guard isInStableLocation else { throw Failure.wrongLocation }
        guard findNode() != nil else { throw Failure.noNode }
        let fm = FileManager.default
        let home = fm.homeDirectoryForCurrentUser
        let logs = home.appendingPathComponent("Library/Logs/ResourceGovernor")
        try fm.createDirectory(at: logs, withIntermediateDirectories: true)
        try fm.createDirectory(at: plistURL.deletingLastPathComponent(), withIntermediateDirectories: true)
        let template = try String(contentsOf: root.appendingPathComponent("launchd/\(label).plist.template"), encoding: .utf8)
        try template.replacingOccurrences(of: "__ROOT__", with: root.path).replacingOccurrences(of: "__LOGS__", with: logs.path)
            .write(to: plistURL, atomically: true, encoding: .utf8)

        let domain = "gui/\(getuid())"
        _ = run("/bin/launchctl", ["bootout", "\(domain)/\(label)"])
        for _ in 0..<20 where run("/bin/launchctl", ["print", "\(domain)/\(label)"]).status == 0 { try await Task.sleep(for: .milliseconds(250)) }
        let boot = run("/bin/launchctl", ["bootstrap", domain, plistURL.path])
        if boot.status != 0 { throw Failure.launchctl(boot.text.trimmingCharacters(in: .whitespacesAndNewlines)) }

        // `gov` CLI (also used by the Claude Code plugin and the status line).
        let bin = home.appendingPathComponent(".local/bin")
        try? fm.createDirectory(at: bin, withIntermediateDirectories: true)
        let gov = bin.appendingPathComponent("gov")
        try? fm.removeItem(at: gov)
        try? fm.createSymbolicLink(at: gov, withDestinationURL: root.appendingPathComponent("daemon/dist/cli.js"))

        for _ in 0..<40 {
            if (try? await HTTPGovernorAPI().health()) == true { return }
            try await Task.sleep(for: .milliseconds(500))
        }
        throw Failure.notHealthy
    }

    @discardableResult
    static func run(_ cmd: String, _ args: [String]) -> (status: Int32, text: String) {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: cmd)
        p.arguments = args
        let pipe = Pipe()
        p.standardOutput = pipe
        p.standardError = pipe
        do { try p.run() } catch { return (1, error.localizedDescription) }
        let data = pipe.fileHandleForReading.readDataToEndOfFile()
        p.waitUntilExit()
        return (p.terminationStatus, String(data: data, encoding: .utf8) ?? "")
    }
}

/// First launch of a DMG install: one button sets up the background service.
struct ServiceSetupSheet: View {
    let done: () -> Void
    @State private var working = false
    @State private var error: String?
    @State private var node: String?? = .none

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(spacing: 12) {
                Image(nsImage: NSApp.applicationIconImage).resizable().frame(width: 56, height: 56)
                VStack(alignment: .leading, spacing: 3) {
                    Text("Set up Resource Governor").font(.title2.weight(.semibold))
                    Text("Install the small background service that watches memory, sessions and ports.").foregroundStyle(.secondary)
                }
            }
            VStack(alignment: .leading, spacing: 6) {
                check(ServiceInstaller.isInStableLocation, "In the Applications folder",
                      "Drag Governor to Applications, eject the disk image, and open it from there.")
                switch node {
                case .none: Label("Looking for Node.js…", systemImage: "hourglass").foregroundStyle(.secondary)
                case .some(let path): check(path != nil, path.map { "Node.js found (\($0))" } ?? "Node.js 24 or newer",
                                             "Install it: brew install node  (or nvm install 24), then click Install again.")
                }
                Label("Runs for your user only, starts at login, listens on 127.0.0.1 only. No admin password.", systemImage: "lock.shield")
                    .font(.caption).foregroundStyle(.secondary)
            }
            if let error { Text(error).font(.callout).foregroundStyle(Theme.red).fixedSize(horizontal: false, vertical: true) }
            HStack {
                Button("Later", action: done).keyboardShortcut(.cancelAction)
                Spacer()
                if working { ProgressView().controlSize(.small) }
                Button("Install") { install() }.keyboardShortcut(.defaultAction).disabled(working)
            }
        }
        .padding(22)
        .frame(width: 500)
        .task { node = .some(ServiceInstaller.findNode()) }
    }

    private func check(_ ok: Bool, _ title: String, _ fix: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Label(title, systemImage: ok ? "checkmark.circle.fill" : "exclamationmark.circle.fill")
                .foregroundStyle(ok ? Theme.green : Theme.amber)
            if !ok { Text(fix).font(.caption).foregroundStyle(.secondary).padding(.leading, 26) }
        }
    }

    private func install() {
        working = true
        error = nil
        Task {
            do { try await ServiceInstaller.install(); done() } catch {
                self.error = error.localizedDescription
                node = .some(ServiceInstaller.findNode())
            }
            working = false
        }
    }
}
