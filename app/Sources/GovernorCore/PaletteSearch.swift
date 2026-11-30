import Foundation

/// Ranking for the command palette: every query word must match (substring, or in-order letters for
/// longer words); title hits beat keyword hits, word starts beat the middle, shorter titles win ties.
public enum PaletteSearch {
    public struct Entry: Sendable, Equatable {
        public let title: String
        public let keywords: String
        public init(title: String, keywords: String = "") { self.title = title; self.keywords = keywords }
    }

    /// Indexes into `entries`, best first. An empty query keeps the given order.
    public static func rank(_ entries: [Entry], query: String, limit: Int = 50) -> [Int] {
        let words = query.lowercased().split(whereSeparator: \.isWhitespace).map(String.init)
        guard !words.isEmpty else { return Array(entries.indices.prefix(limit)) }
        var scored: [(Int, Int)] = []
        for (i, e) in entries.enumerated() {
            let title = e.title.lowercased(), all = title + " " + e.keywords.lowercased()
            var total = 0
            var ok = true
            for w in words {
                if let s = score(w, in: title, titleBonus: true) ?? score(w, in: all, titleBonus: false) { total += s } else { ok = false; break }
            }
            if ok { scored.append((i, total * 100 - min(title.count, 99))) }
        }
        return scored.sorted { $0.1 > $1.1 }.prefix(limit).map(\.0)
    }

    static func score(_ word: String, in text: String, titleBonus: Bool) -> Int? {
        let bonus = titleBonus ? 4 : 0
        if let r = text.range(of: word) {
            let atStart = r.lowerBound == text.startIndex || !(text[text.index(before: r.lowerBound)].isLetter || text[text.index(before: r.lowerBound)].isNumber)
            return bonus + (atStart ? 6 : 3)
        }
        // "ssd" → "billing-service dev": letters in order, only for 3+ letter words.
        guard word.count >= 3 else { return nil }
        var it = text.makeIterator()
        for ch in word {
            var found = false
            while let c = it.next() { if c == ch { found = true; break } }
            if !found { return nil }
        }
        return bonus + 1
    }
}
