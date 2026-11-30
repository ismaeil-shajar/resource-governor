import Foundation

public enum RuleDraft {
    /// Next free "custom-<n>" id (lowest n ≥ 1), enabled, empty pattern.
    public static func newRule(existing: [HeavyRule]) -> HeavyRule {
        let ids = Set(existing.map(\.id))
        var n = 1
        while ids.contains("custom-\(n)") { n += 1 }
        return HeavyRule(id: "custom-\(n)", pattern: "", enabled: true, builtin: false, description: "")
    }

    /// True when the pattern starts with a literal word the Claude hook's filters don't route (e.g. cargo).
    public static func hookWarning(pattern: String, prefixes: [String]) -> Bool {
        var p = Substring(pattern)
        while p.hasPrefix("^") || p.hasPrefix("\\b") { p = p.hasPrefix("^") ? p.dropFirst() : p.dropFirst(2) }
        let word = p.prefix { $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" }
        guard !word.isEmpty else { return false }
        return !prefixes.contains(String(word))
    }

    public static func noneEnabled(_ rules: [HeavyRule]) -> Bool { !rules.contains { $0.enabled } }

    /// Every custom rule needs a non-blank pattern (an empty one would match every command).
    public static func canSave(_ rules: [HeavyRule]) -> Bool {
        rules.allSatisfy { $0.builtin || !$0.pattern.trimmingCharacters(in: .whitespaces).isEmpty }
    }
}
