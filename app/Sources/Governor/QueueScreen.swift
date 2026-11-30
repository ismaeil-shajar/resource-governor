import SwiftUI
import GovernorCore

struct QueueScreen: View {
    let store: Store
    @State private var confirmRunNow: QueueRow?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                if let msg = connectionMessage(store.state) { Banner(text: msg) }
                if let err = store.actionError { Banner(text: err, color: Theme.red) }
                RunningTestsCard(api: store.api)
                if let q = store.queue {
                    let rows = QueueRows.build(q, now: .now)
                    header(q)
                    Card(title: "Running", trailing: "\(rows.running.count + q.external.count)") {
                        if rows.running.isEmpty && q.external.isEmpty { empty("Nothing running") }
                        ForEach(rows.running) { r in
                            JobRowView(row: r, pill: (.running, r.job.forced == true ? "forced" : r.job.state.rawValue),
                                       trailing: "peak \(Format.gb(r.job.peakMB))")
                        }
                        ForEach(q.external) { e in
                            HStack(spacing: 10) {
                                Pill(kind: .external, text: "external").frame(minWidth: 54)
                                Text(Format.processName(e.args)).font(.callout).lineLimit(1).help(e.args)
                                Spacer()
                                Text(Format.gb(e.footprintMB)).font(.caption).monospacedDigit().foregroundStyle(.secondary)
                            }.padding(.vertical, 6)
                        }
                    }
                    Card(title: "Waiting", trailing: "\(rows.waiting.count)") {
                        if rows.waiting.isEmpty { empty("No jobs waiting") }
                        ForEach(rows.waiting) { r in
                            JobRowView(row: r, pill: (.waiting, "#\(r.job.position ?? 0)"),
                                       trailing: "\(Format.duration(r.waitSec)) · \(r.needs)") { act($0, r) }
                        }
                    }
                    if !rows.reserved.isEmpty {
                        Card(title: "Held for retry", trailing: "\(rows.reserved.count)") {
                            ForEach(rows.reserved) { r in
                                JobRowView(row: r, pill: (.reserved, "held"),
                                           trailing: expires(r.job)) { act($0, r) }
                            }
                        }
                    }
                }
            }
            .padding(20)
        }
        .navigationTitle("Queue")
        .confirmationDialog("Memory pressure is critical", isPresented: Binding(
            get: { confirmRunNow != nil }, set: { if !$0 { confirmRunNow = nil } }), presenting: confirmRunNow) { r in
            Button("Run now anyway") { Task { await store.runNow(r.id) } }
        } message: { _ in Text("Starting another heavy job now may slow the Mac down a lot.") }
    }

    private func header(_ q: QueueView) -> some View {
        HStack(spacing: 12) {
            KPI(title: "Running", value: "\(q.running.count)", detail: "\(q.external.count) external")
            KPI(title: "Waiting", value: "\(q.waiting.count)", detail: "in line", color: q.waiting.isEmpty ? nil : Theme.amber)
            KPI(title: "Free for jobs", value: q.headroomMB.map { Format.gb(max($0, 0)) } ?? "—", detail: "after safety margin")
            // Same tile shape as the KPIs, so the row lines up.
            VStack(alignment: .leading, spacing: 4) {
                Text("Queue").font(.caption).foregroundStyle(.secondary)
                HStack {
                    Text(q.paused ? "Paused" : "Open").font(.title2.weight(.semibold))
                        .foregroundStyle(q.paused ? Theme.amber : Theme.green)
                    Spacer()
                    Button(q.paused ? "Resume" : "Pause") { Task { await store.togglePause() } }
                        .controlSize(.small)
                }
                Text(q.paused ? "new heavy jobs wait" : "jobs start when memory allows")
                    .font(.caption2).foregroundStyle(.tertiary).lineLimit(1)
            }
            .padding(12)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .background(.background.secondary, in: RoundedRectangle(cornerRadius: 12))
        }
        .fixedSize(horizontal: false, vertical: true)
    }

    private func act(_ a: QueueAction, _ r: QueueRow) {
        switch a {
        case .runNow:
            if store.snapshot?.pressure == .critical { confirmRunNow = r } else { Task { await store.runNow(r.id) } }
        case .up: Task { await store.move(r.id, .up) }
        case .down: Task { await store.move(r.id, .down) }
        case .cancel: Task { await store.cancel(r.id) }
        }
    }

    private func expires(_ j: Job) -> String {
        guard let until = j.reservedUntil else { return "waiting for retry" }
        return "waiting for retry · expires in \(Format.duration(max(0, until / 1000 - Date.now.timeIntervalSince1970)))"
    }

    private func empty(_ text: String) -> some View {
        Text(text).font(.callout).foregroundStyle(.secondary).frame(maxWidth: .infinity, minHeight: 40)
    }
}
