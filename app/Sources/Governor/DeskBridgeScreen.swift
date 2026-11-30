import SwiftUI
import GovernorCore

/// DeskBridge: link to the Linux machine (clipboard, links, VS Code, files, terminal, VPN proxy).
struct DeskBridgeScreen: View {
    let store: Store
    @State private var message: String?
    @State private var host = ""

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                if let message { Banner(text: message, color: Theme.green) }
                if let b = store.bridge {
                    statusCard(b)
                    if b.enabled { actions(b) } else { offCard }
                    setupCard(b)
                    linuxCard
                } else {
                    ProgressView().frame(maxWidth: .infinity, minHeight: 200)
                }
            }
            .padding(20)
        }
        .navigationTitle("DeskBridge")
    }

    private func statusCard(_ b: BridgeStatus) -> some View {
        Card(title: "Link to Linux") {
            HStack(spacing: 12) {
                Circle().fill(b.connected ? Theme.green : Theme.red).frame(width: 12, height: 12)
                VStack(alignment: .leading, spacing: 3) {
                    Text(b.headline).font(.title3.weight(.semibold))
                    if !b.connected && !b.error.isEmpty { Text(b.error).font(.caption).foregroundStyle(.secondary).lineLimit(2) }
                    Text(b.enabled ? "On" : "Off — nothing is syncing").font(.caption).foregroundStyle(.secondary)
                }
                Spacer()
                VStack(alignment: .trailing, spacing: 3) {
                    Text(b.paused ? "Clipboard paused" : "Clipboard syncing").font(.caption)
                        .foregroundStyle(b.paused ? Theme.amber : Theme.green)
                    Text(verbatim: "VPN proxy socks5://127.0.0.1:\(b.socksPort)").font(.caption.monospaced()).foregroundStyle(.secondary)
                }
            }
        }
    }

    private func actions(_ b: BridgeStatus) -> some View {
        Card(title: "Actions") {
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 230), spacing: 10)], spacing: 10) {
                action(b.paused ? "Resume clipboard sync" : "Pause clipboard sync", b.paused ? "play.circle" : "pause.circle", "toggle-pause")
                action("Open copied link on Linux", "link", "send-url")
                action("Open VS Code on Linux", "chevron.left.forwardslash.chevron.right", "code")
                action("Browse Linux files", "folder", "files")
                action("Terminal on Linux", "terminal", "terminal")
                action("Browser through Linux VPN", "globe", "browser")
            }
            Text("Pause clipboard sync before copying passwords — everything copied while syncing goes to the other machine.")
                .font(.caption).foregroundStyle(.secondary).padding(.top, 4)
        }
    }

    private func action(_ title: String, _ icon: String, _ cmd: String) -> some View {
        Button { run(cmd) } label: {
            Label(title, systemImage: icon).frame(maxWidth: .infinity, alignment: .leading)
        }
        .controlSize(.large)
    }

    private var offCard: some View {
        Card(title: "Turned off") {
            Text("DeskBridge is off: no clipboard sync and no VPN proxy. Turn it on to connect to Linux.")
                .font(.callout).foregroundStyle(.secondary)
            Button("Turn on") { Task { if var f = store.features { f.deskbridge = true; await store.setFeatures(f) } } }
                .buttonStyle(.borderedProminent).padding(.top, 4)
        }
    }

    /// The Linux half, for new users: what to install there and how to pair (the SSH key needs one password prompt).
    private var linuxCard: some View {
        Card(title: "First time? Set up the Linux machine") {
            VStack(alignment: .leading, spacing: 6) {
                Text("1. On Linux, from the Resource Governor repository: deskbridge-linux/install.sh  (or the .deb on Ubuntu/Debian)")
                Text("2. On this Mac, in Terminal: gov bridge setup user@linux-host  — creates and copies an SSH key (asks the Linux password once), checks the link and turns DeskBridge on.")
                Text("Only SSH is used: nothing new is opened on the network.").foregroundStyle(.secondary)
            }
            .font(.caption).textSelection(.enabled)
        }
    }

    private func setupCard(_ b: BridgeStatus) -> some View {
        Card(title: "Linux machine") {
            HStack {
                TextField(b.host.isEmpty ? "user@linux-host" : b.host, text: $host).textFieldStyle(.roundedBorder).frame(maxWidth: 280)
                Button("Save") { run("setup", ["host": host]) }.disabled(host.isEmpty)
                Spacer()
            }
            Text("Using user@hostname.local survives IP changes on most networks.").font(.caption).foregroundStyle(.secondary)
        }
    }

    private func run(_ action: String, _ args: [String: String] = [:]) {
        Task { message = await store.bridgeAction(action, args) }
    }
}
