import SwiftUI
import GovernorCore

extension RiskLevel {
    var color: Color {
        switch self { case .safe: Theme.green; case .balanced: Theme.amber; case .risky: Theme.red }
    }
    var symbol: String {
        switch self {
        case .safe: "checkmark.shield.fill"
        case .balanced: "exclamationmark.shield.fill"
        case .risky: "xmark.shield.fill"
        }
    }
}

struct LimitsScreen: View {
    let api: GovernorAPI
    let totalRamMB: Double
    @State private var original: Limits?
    @State private var draft = LimitsDraft(Limits())
    @State private var error: String?
    @State private var prefs = NotificationPrefs.load(.standard)

    init(api: GovernorAPI, totalRamMB: Double = 18432) {
        self.api = api
        self.totalRamMB = totalRamMB
    }

    var body: some View {
        Form {
            if let error { SwiftUI.Section { Text(error).foregroundStyle(Theme.red) } }
            SwiftUI.Section { OverallRisk(risk: LimitsRisk.overall(draft.limits, totalRamMB: totalRamMB), paused: draft.limits.paused) }

            SwiftUI.Section("Queue") {
                Toggle("Paused — new heavy jobs wait", isOn: $draft.limits.paused)
                RiskStepper(title: "Heavy jobs at once", detail: "normal memory pressure",
                            value: $draft.limits.capNormal, range: 1...8, unit: "jobs",
                            risk: { LimitsRisk.capNormal($0, totalRamMB: totalRamMB) })
                RiskStepper(title: "Heavy jobs at once", detail: "warning / critical pressure",
                            value: $draft.limits.capPressured, range: 1...max(1, draft.limits.capNormal), unit: "jobs",
                            risk: { LimitsRisk.capPressured($0) })
                Text("One heavy job always runs, even under pressure.").font(.caption).foregroundStyle(.secondary)
            }
            SwiftUI.Section("Memory") {
                RiskSlider(title: "Safety margin", detail: "kept free for you and the system",
                           value: $draft.limits.safetyMB, range: 0...8192, step: 256, format: Format.gb,
                           risk: { LimitsRisk.safety($0) })
                RiskSlider(title: "Estimate for new commands", detail: "until their real peak is learned",
                           value: $draft.limits.defaultEstimateMB, range: 128...16384, step: 128, format: Format.gb,
                           risk: { LimitsRisk.estimate($0) })
            }
            SwiftUI.Section("Waiting") {
                RiskSlider(title: "Longest wait in the queue", detail: "then the agent is told to re-run",
                           value: Binding(get: { Double(draft.limits.maxWaitSec) }, set: { draft.limits.maxWaitSec = Int($0) }),
                           range: 60...540, step: 30, format: { Format.duration($0) },
                           risk: { LimitsRisk.maxWait(Int($0)) })
                Text("Claude's Bash tool stops at 10 min; agents re-run to keep their place.")
                    .font(.caption).foregroundStyle(.secondary)
            }
            SwiftUI.Section("Notifications") {
                Toggle("Notify me", isOn: $prefs.enabled)
                RiskStepper(title: "Notify when a job waits longer than", detail: nil,
                            value: $prefs.waitMinutes, range: 1...60, unit: "min", risk: nil)
                    .disabled(!prefs.enabled)
                Toggle("When memory pressure turns critical", isOn: $prefs.critical).disabled(!prefs.enabled)
            }
        }
        .formStyle(.grouped)
        .navigationTitle("Limits")
        .onChange(of: draft.limits.capNormal) { draft.clamp() }
        .onChange(of: prefs) { prefs.save(.standard) }
        .toolbar {
            ToolbarItemGroup {
                Button("Revert") { if let original { draft = LimitsDraft(original); error = nil } }
                    .disabled(original.map { draft.patch(from: $0) == nil } ?? true)
                Button("Apply") { Task { await apply() } }
                    .buttonStyle(.borderedProminent)
                    .disabled(original.map { draft.patch(from: $0) == nil } ?? true)
            }
        }
        .task { await load() }
    }

    private func load() async {
        do {
            let l = try await api.limits()
            original = l; draft = LimitsDraft(l); error = nil
        } catch { self.error = errorMessage(error) }
    }

    private func apply() async {
        guard let original, let patch = draft.patch(from: original) else { return }
        do {
            let l = try await api.updateLimits(patch)
            self.original = l; draft = LimitsDraft(l); error = nil
        } catch { self.error = errorMessage(error) }
    }
}

/// Banner summarising the riskiest setting.
private struct OverallRisk: View {
    let risk: RiskAssessment
    let paused: Bool

    var body: some View {
        HStack(spacing: 14) {
            Image(systemName: risk.level.symbol).font(.system(size: 30)).foregroundStyle(risk.level.color)
            VStack(alignment: .leading, spacing: 3) {
                Text("Overall: \(risk.level.label)").font(.title3.weight(.semibold)).foregroundStyle(risk.level.color)
                Text(paused ? "Queue is paused — no new heavy jobs start." : risk.reason)
                    .font(.callout).foregroundStyle(.secondary)
            }
            Spacer()
            HStack(spacing: 4) {
                ForEach([RiskLevel.safe, .balanced, .risky], id: \.self) { l in
                    Capsule().fill(l.color.opacity(l == risk.level ? 1 : 0.18)).frame(width: 34, height: 8)
                }
            }
        }
        .padding(.vertical, 6)
    }
}

/// Coloured value badge + risk caption, shared by steppers and sliders.
private struct RiskCaption: View {
    let risk: RiskAssessment

    var body: some View {
        Label {
            Text("\(risk.level.label) — \(risk.reason)")
        } icon: {
            Image(systemName: risk.level.symbol)
        }
        .font(.caption)
        .foregroundStyle(risk.level.color)
    }
}

private struct ValueBadge: View {
    let text: String
    let color: Color

    var body: some View {
        Text(text)
            .monospacedDigit().font(.callout.weight(.semibold))
            .padding(.horizontal, 8).padding(.vertical, 3)
            .background(color.opacity(0.18), in: RoundedRectangle(cornerRadius: 6))
            .overlay(RoundedRectangle(cornerRadius: 6).stroke(color.opacity(0.6), lineWidth: 1))
            .foregroundStyle(color)
    }
}

/// Label on the left; on the right an editable number right next to its arrows, coloured by risk.
struct RiskStepper: View {
    let title: String
    let detail: String?
    @Binding var value: Int
    let range: ClosedRange<Int>
    let unit: String
    let risk: ((Int) -> RiskAssessment)?

    var body: some View {
        let r = risk?(value)
        VStack(alignment: .leading, spacing: 6) {
            LabeledContent {
                HStack(spacing: 6) {
                    TextField("", value: Binding(get: { value },
                                                 set: { value = min(max($0, range.lowerBound), range.upperBound) }),
                              format: .number)
                        .multilineTextAlignment(.center).monospacedDigit().font(.callout.weight(.semibold))
                        .frame(width: 44)
                        .textFieldStyle(.roundedBorder)
                        .foregroundStyle(r?.level.color ?? .primary)
                    Text(unit).foregroundStyle(.secondary).frame(minWidth: 30, alignment: .leading)
                    Stepper("", value: $value, in: range).labelsHidden()
                }
            } label: {
                VStack(alignment: .leading, spacing: 2) {
                    Text(title)
                    if let detail { Text(detail).font(.caption).foregroundStyle(.secondary) }
                }
            }
            if let r {
                RiskScale(range: Double(range.lowerBound)...Double(range.upperBound), value: Double(value)) {
                    risk!(Int($0.rounded())).level
                }
                RiskCaption(risk: r)
            }
        }
    }
}

/// Slider over a coloured risk track, with its value in a coloured badge.
struct RiskSlider: View {
    let title: String
    let detail: String?
    @Binding var value: Double
    let range: ClosedRange<Double>
    let step: Double
    let format: (Double) -> String
    let risk: (Double) -> RiskAssessment

    var body: some View {
        let r = risk(value)
        VStack(alignment: .leading, spacing: 6) {
            LabeledContent {
                ValueBadge(text: format(value), color: r.level.color)
            } label: {
                VStack(alignment: .leading, spacing: 2) {
                    Text(title)
                    if let detail { Text(detail).font(.caption).foregroundStyle(.secondary) }
                }
            }
            // One control: the coloured risk bar is the slider (drag or click anywhere on it).
            RiskBarSlider(value: $value, range: range, step: step) { risk($0).level }
                .accessibilityLabel(title)
                .accessibilityValue(format(value))
            RiskCaption(risk: r)
        }
    }
}

/// The risk scale as a draggable slider, snapping to `step`.
struct RiskBarSlider: View {
    @Binding var value: Double
    let range: ClosedRange<Double>
    let step: Double
    let level: (Double) -> RiskLevel
    private let thumb: CGFloat = 16

    var body: some View {
        GeometryReader { geo in
            let span = range.upperBound - range.lowerBound
            let width = max(geo.size.width - thumb, 1)
            let x = span > 0 ? (value - range.lowerBound) / span : 0
            ZStack(alignment: .leading) {
                HStack(spacing: 0) {
                    ForEach(0..<60, id: \.self) { i in
                        Rectangle().fill(level(range.lowerBound + span * (Double(i) + 0.5) / 60).color.opacity(0.8))
                    }
                }
                .frame(height: 8)
                .clipShape(Capsule())
                .padding(.horizontal, thumb / 2)
                Circle().fill(.white).frame(width: thumb, height: thumb)
                    .shadow(color: .black.opacity(0.35), radius: 1.5, y: 0.5)
                    .overlay(Circle().stroke(level(value).color, lineWidth: 2))
                    .offset(x: max(0, min(1, x)) * width)
            }
            .frame(maxHeight: .infinity)
            .contentShape(Rectangle())
            .gesture(DragGesture(minimumDistance: 0).onChanged { g in
                let f = max(0, min(1, (g.location.x - thumb / 2) / width))
                let raw = range.lowerBound + f * span
                value = min(range.upperBound, max(range.lowerBound, (raw / step).rounded() * step))
            })
        }
        .frame(height: thumb + 4)
        .accessibilityElement()
        .accessibilityAdjustableAction { dir in
            switch dir {
            case .increment: value = min(range.upperBound, value + step)
            case .decrement: value = max(range.lowerBound, value - step)
            @unknown default: break
            }
        }
    }
}

/// A thin bar showing where along the range each risk zone lies, with a marker at the current value.
struct RiskScale: View {
    let range: ClosedRange<Double>
    let value: Double
    let level: (Double) -> RiskLevel

    var body: some View {
        GeometryReader { geo in
            let n = 40
            let span = range.upperBound - range.lowerBound
            HStack(spacing: 0) {
                ForEach(0..<n, id: \.self) { i in
                    let v = range.lowerBound + span * (Double(i) + 0.5) / Double(n)
                    Rectangle().fill(level(v).color.opacity(0.75))
                }
            }
            .clipShape(Capsule())
            .overlay(alignment: .leading) {
                let x = span > 0 ? (value - range.lowerBound) / span : 0
                Circle().fill(.white).frame(width: 9, height: 9)
                    .overlay(Circle().stroke(Color.black.opacity(0.4), lineWidth: 1))
                    .offset(x: max(0, min(1, x)) * (geo.size.width - 9))
            }
        }
        .frame(height: 9)
        .accessibilityHidden(true)
    }
}
