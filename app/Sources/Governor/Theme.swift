import SwiftUI
import GovernorCore

extension Color {
    init(hex: UInt32) {
        self.init(.sRGB,
                  red: Double((hex >> 16) & 0xff) / 255,
                  green: Double((hex >> 8) & 0xff) / 255,
                  blue: Double(hex & 0xff) / 255)
    }
}

enum Theme {
    static let amber = Color(hex: 0xffb547)
    static let red = Color(hex: 0xff6b6b)
    static let green = Color(hex: 0x4cd98a)

    static func color(_ family: FamilyID) -> Color {
        switch family {
        case .tests: Color(hex: 0xff6b6b)
        case .browsers: Color(hex: 0xff9f43)
        case .vscode: Color(hex: 0x6ea8ff)
        case .claudeCLI, .claudeVSCode: Color(hex: 0xc58cff)
        case .docker: Color(hex: 0x4cd98a)
        case .kiri: Color(hex: 0x2fd3c6)
        case .security: Color(hex: 0xe0607e)
        case .macos: Color(hex: 0x8e8e93)
        case .mcp: Color(hex: 0x2ec4b6)
        case .orca: Color(hex: 0xffd166)
        case .other: Color(hex: 0x555555)
        }
    }

    static func color(_ pressure: Pressure) -> Color {
        switch pressure {
        case .normal: green
        case .warn: amber
        case .critical: red
        }
    }

    static func label(_ family: FamilyID) -> String {
        switch family {
        case .tests: "Tests"
        case .mcp: "MCP"
        case .claudeCLI: "Claude CLI"
        case .claudeVSCode: "Claude (VSCode)"
        case .vscode: "VSCode"
        case .orca: "Orca"
        case .docker: "Docker Desktop"
        case .kiri: "Kiri"
        case .security: "Security agents"
        case .macos: "macOS"
        case .browsers: "Browsers"
        case .other: "Other apps"
        }
    }

    static func label(_ pressure: Pressure) -> String {
        switch pressure {
        case .normal: "Normal"
        case .warn: "Warning"
        case .critical: "Critical"
        }
    }

    /// Gradient used for memory bars: green → amber → red.
    static let usageGradient = LinearGradient(colors: [green, amber, red], startPoint: .leading, endPoint: .trailing)
}

/// Rounded bar filled to `fraction` with the usage gradient.
struct UsageBar: View {
    let fraction: Double
    var height: CGFloat = 10

    var body: some View {
        GeometryReader { geo in
            ZStack(alignment: .leading) {
                Capsule().fill(.quaternary)
                Capsule()
                    .fill(Theme.usageGradient)
                    .frame(width: geo.size.width * min(max(fraction, 0), 1))
            }
        }
        .frame(height: height)
        .animation(.easeOut(duration: 0.4), value: fraction)
    }
}

/// Short state message for offline / auth error, nil when online.
func connectionMessage(_ state: ConnectionState) -> String? {
    switch state {
    case .online: nil
    case .connecting: "Connecting to governor…"
    case .offline: "Governor offline — retrying every 3 s"
    case .authError: "Auth error — reinstall the daemon (scripts/install-daemon.sh)"
    case .stale: "Sampling stalled — numbers may be out of date"
    }
}
