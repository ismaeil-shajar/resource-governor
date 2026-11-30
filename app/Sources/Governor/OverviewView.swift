import SwiftUI
import Charts
import GovernorCore

struct OverviewView: View {
    let store: Store

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                if let message = connectionMessage(store.state) {
                    Label(message, systemImage: "exclamationmark.triangle.fill")
                        .padding(10)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(Theme.amber.opacity(0.15), in: RoundedRectangle(cornerRadius: 10))
                        .foregroundStyle(Theme.amber)
                }
                if let e = store.engines, let w = e.warning, store.state == .online, store.features?.kiri == true {
                    Banner(text: w)
                }
                if let s = store.snapshot {
                    kpis(s)
                    if let e = store.engines { EnginesCard(status: e, kiri: store.features?.kiri ?? false) }
                    Card(title: "Where your \(Format.gb(s.totalRamMB)) RAM goes",
                         trailing: "footprint incl. compressed: \(Format.gb(s.families.reduce(0) { $0 + $1.footprintMB }))") {
                        FamilyBar(families: s.families)
                    }
                    HStack(alignment: .top, spacing: 16) {
                        Card(title: "Memory over the last hour", fill: true) {
                            HistoryChart(points: store.history, totalMB: s.totalRamMB)
                        }
                        Card(title: "Queue", trailing: store.queue?.paused == true ? "paused" : nil, fill: true) {
                            QueueList(queue: store.queue) { id in Task { await store.runNow(id) } }
                        }
                        .frame(maxWidth: 340)
                        Card(title: "Top processes", fill: true) {
                            TopProcesses(processes: Array(s.top.prefix(8)))
                        }
                        .frame(maxWidth: 360)
                    }
                    .fixedSize(horizontal: false, vertical: true)
                } else if store.state == .online || store.state == .connecting {
                    ProgressView("Collecting first sample…").frame(maxWidth: .infinity, minHeight: 300)
                }
            }
            .padding(20)
            .opacity(store.state == .online ? 1 : 0.55)
        }
        .navigationTitle("Overview")
    }

    private func kpis(_ s: Snapshot) -> some View {
        HStack(spacing: 12) {
            KPI(title: "Memory pressure", value: Theme.label(s.pressure), color: Theme.color(s.pressure))
            KPI(title: "Memory used", value: "\(Format.usedPercent(s))%", detail: "\(Format.gb(s.usedMB)) of \(Format.gb(s.totalRamMB))")
            KPI(title: "Swap used", value: Format.swap(s), color: s.swapUsedMB > 1024 ? Theme.amber : nil)
            KPI(title: "Claude sessions", value: "\(s.claudeSessions)")
            if let q = store.queue {
                KPI(title: q.paused ? "Queued jobs · paused" : "Queued jobs", value: "\(q.waiting.count)",
                    detail: "\(q.running.count) running · \(q.externalHeavy) external",
                    color: q.waiting.isEmpty ? nil : Theme.amber)
            } else {
                KPI(title: "Queued jobs", value: "—")
            }
        }
        .fixedSize(horizontal: false, vertical: true)
    }
}

struct Card<Content: View>: View {
    let title: String
    var trailing: String? = nil
    /// Stretch to the row's height (cards side by side line up).
    var fill = false
    @ViewBuilder let content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text(title).font(.headline)
                Spacer()
                if let trailing { Text(trailing).font(.caption).foregroundStyle(.secondary) }
            }
            content
            if fill { Spacer(minLength: 0) }
        }
        .padding(14)
        .frame(maxWidth: .infinity, maxHeight: fill ? .infinity : nil, alignment: .topLeading)
        .background(.background.secondary, in: RoundedRectangle(cornerRadius: 12))
    }
}

struct KPI: View {
    let title: String
    let value: String
    var detail: String? = nil
    var color: Color? = nil

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(.caption).foregroundStyle(.secondary)
            Text(value).font(.title2.weight(.semibold)).monospacedDigit()
                .foregroundStyle(color ?? .primary)
                .lineLimit(1).minimumScaleFactor(0.7)
            // Always take the detail line's room so tiles in a row line up.
            Text(detail ?? " ").font(.caption2).foregroundStyle(.tertiary).lineLimit(1)
        }
        .padding(12)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(.background.secondary, in: RoundedRectangle(cornerRadius: 12))
    }
}

struct FamilyBar: View {
    let families: [FamilyUsage]
    /// Bar only, thinner, no legend (menu-bar popover).
    var compact = false

    private var visible: [FamilyUsage] { families.filter { $0.footprintMB > 0 } }
    private var total: Double { max(visible.reduce(0) { $0 + $1.footprintMB }, 1) }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            GeometryReader { geo in
                HStack(spacing: 2) {
                    ForEach(visible, id: \.family) { f in
                        Rectangle()
                            .fill(Theme.color(f.family))
                            .frame(width: max(geo.size.width * f.footprintMB / total - 2, 2))
                            .help("\(Theme.label(f.family)): \(Format.gb(f.footprintMB)) · \(f.processCount) processes")
                    }
                }
            }
            .frame(height: compact ? 8 : 14)
            .clipShape(Capsule())

            if !compact {
                FlowLegend(items: visible.map { (Theme.color($0.family), "\(Theme.label($0.family)) \(Format.gb($0.footprintMB))") })
            }
        }
    }
}

struct FlowLegend: View {
    let items: [(Color, String)]

    var body: some View {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 150), alignment: .leading)], alignment: .leading, spacing: 6) {
            ForEach(items.indices, id: \.self) { i in
                HStack(spacing: 6) {
                    Circle().fill(items[i].0).frame(width: 8, height: 8)
                    Text(items[i].1).font(.caption).monospacedDigit()
                }
            }
        }
    }
}

struct HistoryChart: View {
    let points: [HistoryPoint]
    let totalMB: Double

    /// Just above RAM (or the highest point), in whole 2 GB steps — not Charts' round-up to 30 on an 18 GB Mac.
    private var yMax: Double {
        let top = max(totalMB, points.map { max($0.usedMB, $0.swapUsedMB) }.max() ?? 0) / 1024
        return (top / 2).rounded(.up) * 2 + 2
    }

    private func legend(_ c: Color, _ t: String, line: Bool) -> some View {
        HStack(spacing: 4) {
            RoundedRectangle(cornerRadius: 1).fill(c).frame(width: 12, height: line ? 2 : 8)
            Text(t)
        }
    }

    var body: some View {
        if points.count < 2 {
            Text("Building history… (updates every 30 s)")
                .font(.caption).foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, minHeight: 180)
        } else {
            VStack(alignment: .leading, spacing: 6) {
            Chart {
                ForEach(points) { p in
                    AreaMark(x: .value("Time", Date(timeIntervalSince1970: p.ts / 1000)),
                             y: .value("Swap GB", p.swapUsedMB / 1024),
                             series: .value("Series", "Swap"))
                        .foregroundStyle(Theme.amber.opacity(0.25))
                    LineMark(x: .value("Time", Date(timeIntervalSince1970: p.ts / 1000)),
                             y: .value("Used GB", p.usedMB / 1024),
                             series: .value("Series", "Used"))
                        .foregroundStyle(Theme.color(p.pressure))
                        .interpolationMethod(.monotone)
                }
                RuleMark(y: .value("RAM", totalMB / 1024))
                    .foregroundStyle(.secondary)
                    .lineStyle(StrokeStyle(lineWidth: 1, dash: [4, 4]))
                    .annotation(position: .top, alignment: .leading) {
                        Text("RAM \(Format.gb(totalMB))").font(.caption2).foregroundStyle(.secondary)
                    }
            }
            .chartYAxisLabel("GB")
            .chartYScale(domain: 0...yMax)
            .frame(minHeight: 180)
            HStack(spacing: 14) {
                legend(Theme.green, "used", line: true)
                legend(Theme.amber.opacity(0.5), "swap", line: false)
            }
            .font(.caption2).foregroundStyle(.secondary)
            }
        }
    }
}

struct TopProcesses: View {
    let processes: [ProcessUsage]

    var body: some View {
        VStack(spacing: 0) {
            ForEach(processes) { p in
                HStack(spacing: 8) {
                    Circle().fill(Theme.color(p.family)).frame(width: 8, height: 8)
                    Text(Format.processName(p.args)).lineLimit(1).truncationMode(.middle)
                    Spacer()
                    Text(Format.gb(p.footprintMB)).monospacedDigit().foregroundStyle(.secondary)
                }
                .font(.callout)
                .padding(.vertical, 5)
                .help(p.args)
                if p.id != processes.last?.id { Divider() }
            }
        }
    }
}

struct QueueList: View {
    let queue: QueueView?
    var runNow: ((String) -> Void)?

    var body: some View {
        if let q = queue, !(q.running.isEmpty && q.waiting.isEmpty) {
            VStack(spacing: 0) {
                ForEach(q.running) { j in
                    row(j, pill: "running", color: Theme.green, trailing: Format.gb(j.peakMB))
                }
                ForEach(q.waiting) { j in
                    HStack {
                        row(j, pill: j.state == .reserved ? "held" : "#\(j.position ?? 0)", color: Theme.amber,
                            trailing: "needs ~\(Format.gb(j.predictedMB))")
                        if j.state == .queued, let runNow {
                            Button("Run now") { runNow(j.id) }.buttonStyle(.borderless).controlSize(.small)
                        }
                    }
                }
                if q.externalHeavy > 0 {
                    Text("+ \(q.externalHeavy) test run(s) started outside the governor")
                        .font(.caption).foregroundStyle(.secondary).padding(.top, 6)
                }
            }
        } else {
            Text("No heavy jobs").font(.callout).foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, minHeight: 60)
        }
    }

    private func row(_ j: Job, pill: String, color: Color, trailing: String) -> some View {
        HStack(spacing: 8) {
            Text(pill).font(.caption2.weight(.semibold)).monospacedDigit()
                .padding(.horizontal, 6).padding(.vertical, 2)
                .background(color.opacity(0.2), in: Capsule()).foregroundStyle(color)
            VStack(alignment: .leading, spacing: 1) {
                Text(j.command).lineLimit(1).truncationMode(.tail)
                Text(URL(fileURLWithPath: j.cwd).lastPathComponent).font(.caption2).foregroundStyle(.secondary)
            }
            Spacer()
            Text(trailing).font(.caption).monospacedDigit().foregroundStyle(.secondary)
        }
        .font(.callout)
        .padding(.vertical, 5)
        .help("\(j.command)\n\(j.cwd)")
    }
}

struct EnginesCard: View {
    let status: EngineStatus
    var kiri = false

    var body: some View {
        Card(title: "Container engines") {
            HStack(spacing: 12) {
                ForEach(status.visible(kiri: kiri)) { e in
                    HStack(spacing: 10) {
                        Circle().fill(Theme.color(e.id == .kiri ? .kiri : .docker)).frame(width: 10, height: 10)
                        VStack(alignment: .leading, spacing: 3) {
                            Text(e.name).font(.callout.weight(.semibold))
                            Text(e.running ? Format.gb(e.footprintMB) : "not running")
                                .font(.caption).monospacedDigit().foregroundStyle(.secondary)
                        }
                        Spacer()
                        HStack(spacing: 5) {
                            if status.cliEngine == e.id { tag("docker CLI") }
                            if status.testcontainersEngine == e.id { tag("Testcontainers") }
                        }
                    }
                    .padding(10)
                    .frame(maxWidth: .infinity)
                    .background(Color.primary.opacity(e.running ? 0.05 : 0.02), in: RoundedRectangle(cornerRadius: 10))
                    .opacity(e.running ? 1 : 0.6)
                }
            }
        }
    }

    private func tag(_ t: String) -> some View {
        Text(t).font(.caption2.weight(.semibold))
            .padding(.horizontal, 6).padding(.vertical, 2)
            .background(Theme.green.opacity(0.18), in: Capsule()).foregroundStyle(Theme.green)
    }
}
