import SwiftUI
import Charts
import GovernorCore

struct HistoryScreen: View {
    let api: GovernorAPI
    let totalMB: Double
    @State private var hours = 24
    @State private var points: Loader<[MinutePoint]>
    @State private var events: Loader<[JobEvent]>
    @State private var filter = EventFilter.all

    enum EventFilter: String, CaseIterable { case all = "All", waits = "Waits", runs = "Runs", cancelled = "Cancelled" }

    init(api: GovernorAPI, totalMB: Double = 0) {
        self.api = api
        self.totalMB = totalMB
        _points = State(initialValue: Loader(every: .seconds(30)) { try await api.timeline(hours: 24) })
        _events = State(initialValue: Loader(every: .seconds(30)) { try await api.jobEvents(hours: 24, limit: 2000) })
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                Picker("Range", selection: $hours) {
                    Text("1 hour").tag(1); Text("24 hours").tag(24); Text("7 days").tag(168)
                }
                .pickerStyle(.segmented).frame(maxWidth: 320)
                if let err = points.error ?? events.error { Banner(text: err) }
                let pts = points.value ?? []
                let evs = events.value ?? []
                let s = HistorySummary.compute(points: pts, events: evs)
                HStack(spacing: 12) {
                    KPI(title: "Critical", value: Format.duration(Double(s.criticalMinutes) * 60), color: s.criticalMinutes > 0 ? Theme.red : nil)
                    KPI(title: "Warning", value: Format.duration(Double(s.warnMinutes) * 60), color: s.warnMinutes > 0 ? Theme.amber : nil)
                    KPI(title: "Jobs queued", value: "\(s.jobsQueued)", detail: "\(s.jobsAdmitted) admitted")
                    KPI(title: "Avg wait", value: Format.duration(s.avgWaitSec), detail: "longest \(Format.duration(s.longestWaitSec))")
                }
                Card(title: "Memory") {
                    StableChart(points: Downsample.worst(pts, maxPoints: 720), totalMB: totalMB)
                        .equatable()
                        .frame(height: 240)
                }
                Card(title: "Events") {
                    Picker("", selection: $filter) { ForEach(EventFilter.allCases, id: \.self) { Text($0.rawValue).tag($0) } }
                        .pickerStyle(.segmented).frame(maxWidth: 360)
                    let shown = evs.filter(matches)
                    if shown.isEmpty { Text("No events").foregroundStyle(.secondary).frame(maxWidth: .infinity, minHeight: 40) }
                    ForEach(shown.prefix(300)) { eventRow($0) }
                }
            }
            .padding(20)
        }
        .navigationTitle("History")
        .task(id: hours) {
            let h = hours
            points = Loader(every: .seconds(30)) { try await api.timeline(hours: h) }
            events = Loader(every: .seconds(30)) { try await api.jobEvents(hours: h, limit: 2000) }
            async let a: Void = points.run()
            async let b: Void = events.run()
            _ = await (a, b)
        }
    }

    private func matches(_ e: JobEvent) -> Bool {
        switch filter {
        case .all: true
        case .waits: e.kind == .queued || e.kind == .admitted || e.kind == .reserved || e.kind == .resumed
        case .runs: e.kind == .started || e.kind == .finished || e.kind == .runNow
        case .cancelled: e.kind == .cancelled || e.kind == .expired
        }
    }

    private func color(_ k: JobEventKind) -> Color {
        switch k {
        case .queued, .reserved, .resumed, .moved: Theme.amber
        case .admitted, .started, .runNow: Theme.green
        case .finished: Theme.color(.vscode)
        case .cancelled, .expired: Theme.red
        case .unknown: .secondary
        }
    }

    private func eventRow(_ e: JobEvent) -> some View {
        HStack(spacing: 10) {
            Text(Date(timeIntervalSince1970: e.ts / 1000), format: .dateTime.month().day().hour().minute())
                .font(.caption.monospacedDigit()).foregroundStyle(.secondary).frame(width: 110, alignment: .leading)
            Text(e.kind.rawValue).font(.caption2.weight(.semibold))
                .padding(.horizontal, 6).padding(.vertical, 2)
                .background(color(e.kind).opacity(0.2), in: Capsule()).foregroundStyle(color(e.kind))
                .frame(width: 80, alignment: .leading)
            Text(commandTitleOf(e.signature)).font(.callout).lineLimit(1)
            Text(e.repo).font(.caption).foregroundStyle(.secondary)
            Spacer()
            if let w = e.detail?.waitedMs { Text("waited \(Format.duration(w / 1000))").font(.caption) }
            if let p = e.detail?.peakMB { Text("peak \(Format.mb(p))").font(.caption) }
            if let c = e.detail?.exitCode { Text("exit \(c)").font(.caption).foregroundStyle(c == 0 ? Theme.green : Theme.red) }
        }
        .padding(.vertical, 3)
    }

    private func commandTitleOf(_ sig: String) -> String {
        sig.range(of: "::").map { String(sig[$0.upperBound...]) } ?? sig
    }
}

/// Redraws only when the data changes — the window re-renders every 3 s for the store, and re-laying out
/// Swift Charts each time caused ~100 MB transient spikes.
private struct StableChart: View, Equatable {
    let points: [MinutePoint]
    let totalMB: Double

    nonisolated static func == (a: StableChart, b: StableChart) -> Bool { a.points == b.points && a.totalMB == b.totalMB }

    var body: some View {
        HistoryChart(points: points.map {
            HistoryPoint(ts: $0.ts, pressure: $0.pressure, usedMB: $0.usedMB, swapUsedMB: $0.swapUsedMB)
        }, totalMB: totalMB)
    }
}
