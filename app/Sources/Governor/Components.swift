import SwiftUI
import GovernorCore

enum PillKind {
    case running, waiting, reserved, external, danger

    var colors: (bg: Color, fg: Color) {
        switch self {
        case .running: (Color(hex: 0x1f4d33), Color(hex: 0x7ff0ad))
        case .waiting: (Color(hex: 0x4d3b17), Color(hex: 0xffcf73))
        case .reserved: (Color(hex: 0x2f3550), Color(hex: 0x9db4ff))
        case .external: (Color.gray.opacity(0.25), Color.secondary)
        case .danger: (Theme.red.opacity(0.2), Theme.red)
        }
    }
}

struct Pill: View {
    let kind: PillKind
    let text: String

    var body: some View {
        Text(text)
            .font(.caption2.weight(.semibold)).monospacedDigit()
            .padding(.horizontal, 7).padding(.vertical, 2)
            .background(kind.colors.bg, in: Capsule())
            .foregroundStyle(kind.colors.fg)
    }
}

enum QueueAction { case runNow, up, down, cancel }

struct JobRowView: View {
    let row: QueueRow
    var pill: (PillKind, String)
    var trailing: String
    var actions: ((QueueAction) -> Void)?

    var body: some View {
        HStack(spacing: 10) {
            Pill(kind: pill.0, text: pill.1).frame(minWidth: 54)
            VStack(alignment: .leading, spacing: 2) {
                Text(row.title).font(.callout.weight(.medium)).lineLimit(1)
                Text(row.place).font(.caption).foregroundStyle(.secondary).lineLimit(1)
            }
            Spacer()
            Text(trailing).font(.caption).monospacedDigit()
                .foregroundStyle(row.fits || row.job.state != .queued ? Color.secondary : Theme.amber)
            if let actions {
                HStack(spacing: 4) {
                    if row.canRunNow { Button("Run now") { actions(.runNow) }.help("Start now, ignoring limits and pause") }
                    if row.canMove {
                        Button { actions(.up) } label: { Image(systemName: "arrow.up") }.help("Move up")
                        Button { actions(.down) } label: { Image(systemName: "arrow.down") }.help("Move down")
                    }
                    if row.canCancel {
                        Button(role: .destructive) { actions(.cancel) } label: { Image(systemName: "xmark") }.help("Cancel")
                    }
                }
                .buttonStyle(.borderless).controlSize(.small)
            }
        }
        .padding(.vertical, 6)
        .help("\(row.job.command)\n\(row.job.cwd)")
    }
}

/// Error/notice banner used by screens.
struct Banner: View {
    let text: String
    var color: Color = Theme.amber

    var body: some View {
        Label(text, systemImage: "exclamationmark.triangle.fill")
            .padding(10).frame(maxWidth: .infinity, alignment: .leading)
            .background(color.opacity(0.15), in: RoundedRectangle(cornerRadius: 10))
            .foregroundStyle(color)
    }
}
