import SwiftUI
import GovernorCore

struct HeavyRulesScreen: View {
    let api: GovernorAPI
    @State private var saved: [HeavyRule] = []
    @State private var rules: [HeavyRule] = []
    @State private var prefixes: [String] = []
    @State private var error: String?
    @State private var errorRule: String?
    @State private var tryCommand = ""
    @State private var result: RuleTestResult?
    @State private var testError: String?

    var body: some View {
        Form {
            if let error, errorRule == nil { SwiftUI.Section { Text(error).foregroundStyle(Theme.red) } }
            if RuleDraft.noneEnabled(rules) && !rules.isEmpty {
                SwiftUI.Section { Label("No rules enabled — nothing will be queued", systemImage: "exclamationmark.triangle.fill").foregroundStyle(Theme.amber) }
            }
            SwiftUI.Section("Rules") {
                ForEach($rules) { $rule in row($rule) }
            }
            SwiftUI.Section("Try a command") {
                HStack {
                    TextField("e.g. pnpm test:e2e", text: $tryCommand).font(.callout.monospaced())
                        .onSubmit { Task { await test() } }
                    Button("Test") { Task { await test() } }.disabled(tryCommand.isEmpty)
                }
                if let testError { Text(testError).font(.caption).foregroundStyle(Theme.red) }
                if let r = result {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(r.heavy ? "Heavy — matched \(r.ruleId ?? "?")" : "Not heavy — runs immediately")
                            .foregroundStyle(r.heavy ? Theme.amber : Theme.green)
                        Text("Groups as: \(r.signature)").font(.caption.monospaced()).foregroundStyle(.secondary)
                        if r.heavy && !r.interceptedByHook {
                            Text("Claude's hook won't see this command; only external detection counts it.")
                                .font(.caption).foregroundStyle(Theme.amber)
                        }
                    }
                }
            }
        }
        .formStyle(.grouped)
        .navigationTitle("Heavy commands")
        .toolbar {
            ToolbarItemGroup {
                Button { rules.append(RuleDraft.newRule(existing: rules)) } label: { Label("Add rule", systemImage: "plus") }
                Button("Revert") { rules = saved; error = nil; errorRule = nil }.disabled(rules == saved)
                Button("Save") { Task { await save() } }.disabled(rules == saved || !RuleDraft.canSave(rules))
                    .help(RuleDraft.canSave(rules) ? "Save rules" : "Every custom rule needs a pattern")
            }
        }
        .task { await load() }
    }

    @ViewBuilder private func row(_ rule: Binding<HeavyRule>) -> some View {
        let r = rule.wrappedValue
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                if r.builtin { Image(systemName: "lock.fill").foregroundStyle(.secondary).help("Built-in: can only be turned on or off") }
                if r.builtin {
                    Text(r.description).font(.callout)
                } else {
                    TextField("Description", text: rule.description).font(.callout)
                }
                Spacer()
                Toggle("", isOn: rule.enabled).labelsHidden()
                if !r.builtin {
                    Button(role: .destructive) { rules.removeAll { $0.id == r.id } } label: { Image(systemName: "trash") }
                        .buttonStyle(.borderless)
                }
            }
            if r.builtin {
                Text(r.pattern).font(.caption.monospaced()).foregroundStyle(.secondary).lineLimit(2)
            } else {
                TextField("Regular expression", text: rule.pattern).font(.callout.monospaced())
            }
            if errorRule == r.id, let error { Text(error).font(.caption).foregroundStyle(Theme.red) }
            if !r.builtin && RuleDraft.hookWarning(pattern: r.pattern, prefixes: prefixes) {
                Text("Not caught by the Claude hook — only by external detection.").font(.caption).foregroundStyle(Theme.amber)
            }
        }
        .padding(.vertical, 2)
    }

    private func load() async {
        do {
            let r = try await api.heavyRules()
            saved = r.rules; rules = r.rules; prefixes = r.hookPrefixes; error = nil; errorRule = nil
        } catch { self.error = errorMessage(error) }
    }

    private func save() async {
        do {
            let r = try await api.saveHeavyRules(rules)
            saved = r; rules = r; error = nil; errorRule = nil
        } catch {
            self.error = errorMessage(error)
            if case GovernorError.badRequest(_, let id) = error { errorRule = id } else { errorRule = nil }
        }
    }

    private func test() async {
        do {
            result = try await api.testHeavyRule(tryCommand)
            testError = nil
        } catch {
            result = nil
            testError = "Couldn't test the command: \(errorMessage(error))"
        }
    }
}
