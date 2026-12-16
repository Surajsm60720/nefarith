import Foundation

/// The pure half of the wake phrases (`WakeWord.swift` has the mic and the recognizer): which
/// words wake her, and the cheap energy gate that says when the recognizer is worth running.

// MARK: Matching (pure)

/// Finds a wake phrase in a transcript: "hey", "hi" or "okay" followed by a companion's name
/// or alias, or one of the owner's own phrases. Tolerant of the usual mishearings ("Elly",
/// "Neff", "Nev", "a cappella").
struct WakeMatcher: Sendable {
    struct Match: Equatable, Sendable {
        var companion: Companion
        /// What came after the phrase, normalised ("whats for dinner"); empty if nothing.
        var remainder: String
    }

    static let greetings: Set<String> = ["hey", "hay", "hei", "hi", "hiya", "okay", "ok"]

    /// Each companion's names, aliases and the mishearings speech recognition tends to give.
    static let names: [Companion: [String]] = [
        .nef: ["nef", "nefarith", "neff", "nev", "neph", "nerf", "nephew", "neffy", "neft", "nefferith", "neferith"],
        .yuri: ["yuri", "yury", "yuuri", "uri", "youre", "yuree"],
        .capella: ["ellie", "elly", "elli", "elle", "ally", "allie", "capella", "capela"],
        .amethyst: ["amy", "aimee", "amie", "ami", "amethyst"],
        .sonora: ["sunny", "sonny", "sunni", "sonora"],
    ]

    /// Whole phrases the recognizer runs together into one ordinary word ("Hey Nef" → "Enough").
    /// They count only when they're all that was said, so "that's enough" never wakes anyone.
    static let runTogether: [String: Companion] = ["enough": .nef, "henef": .nef, "heynef": .nef]

    /// Apple's own assistant. "Hey Siri" is for Siri: if what follows the greeting sounds like it,
    /// nobody here wakes, even when the recognizer bends it toward "Hey Yuri" mid-sentence.
    static let siri: Set<String> = ["siri", "seri", "siree", "sirri", "sri", "cyri", "seeri"]

    /// The greeting may come a word or two in ("oh hey Yuri"), never deeper.
    static let maxLeadingWords = 2

    private let builtIn: [(Companion, [String])]
    private let custom: [(Companion, [String])]
    /// The most words a name may take ("Big Sis" is two), so the matcher looks that far.
    private let longestName: Int
    /// The owner's own short names, for the recognizer's hints.
    private let shortNames: [Companion: String]

    /// `custom`: the owner's own phrases for each companion (Settings › Shortcuts, or the
    /// hub's `wake.<id>` memories). `shortNames`: what the owner calls each one, when it isn't
    /// the default (Settings › Shortcuts › What you call them, or the hub's `name.<id>`
    /// memories). "Hey Elle" then works like "Hey Ellie". A name that sounds like one of another
    /// companion's built-in names never takes it over (the editors refuse it too).
    init(custom: [Companion: [String]] = [:], shortNames: [Companion: String] = [:]) {
        var own: [(Companion, [String])] = []
        var longest = 2
        for c in Companion.allCases {
            guard let name = shortNames[c] else { continue }
            let raw = Self.tokens(name)
            guard !raw.isEmpty, !Self.isOnlyFiller(raw), raw.joined().count >= 2 else { continue }
            let key = raw.map(Self.phonetic).joined()
            let others = Self.names.filter { $0.key != c }.values.joined().map(Self.phonetic)
            guard !others.contains(key) else { continue }
            own.append((c, [key]))
            longest = max(longest, raw.count)
        }
        longestName = longest
        self.shortNames = shortNames
        builtIn = own + Companion.allCases.map { c in (c, (Self.names[c] ?? []).map(Self.phonetic)) }
        var phrases: [(Companion, [String])] = []
        for c in Companion.allCases {
            for phrase in custom[c] ?? [] {
                let raw = Self.tokens(phrase)
                // A phrase that's only a greeting or filler ("Hey", "OK", "Morning") would catch everything said.
                guard !Self.isOnlyFiller(raw) else { continue }
                let tokens = raw.map(Self.phonetic)
                if !tokens.isEmpty, !phrases.contains(where: { $0.0 == c && $0.1 == tokens }) { phrases.append((c, tokens)) }
            }
        }
        // Longest first, so "hey sis come here" beats "hey sis".
        self.custom = phrases.sorted { $0.1.count > $1.1.count }
    }

    /// Greetings and filler that can't be a phrase on their own. Kept in step with
    /// `FILLER` in apps/hub/address.ts.
    static let filler: Set<String> = greetings.union([
        "hello", "yo", "oi", "oy", "morning", "evening", "afternoon", "night", "good", "there",
        "so", "and", "oh", "um", "uh", "well", "excuse", "me", "ah", "wait",
    ])

    static func isOnlyFiller(_ raw: [String]) -> Bool {
        raw.allSatisfy { filler.contains($0) }
    }

    /// Hints for the recognizer, so the names come out spelt right.
    var contextualStrings: [String] {
        var out: [String] = []
        for c in Companion.allCases {
            for name in [c.shortName, c.fullName, shortNames[c]].compactMap({ $0 }) where !out.contains("Hey \(name)") {
                out.append("Hey \(name)")
            }
        }
        // A hint for Siri too, so the recognizer doesn't bend "Hey Siri" into "Hey Yuri".
        out.append("Hey Siri")
        return out
    }

    func match(_ transcript: String) -> Match? {
        let raw = Self.tokens(transcript)
        guard !raw.isEmpty else { return nil }
        let words = raw.map(Self.phonetic)
        if raw.count == 1, let companion = Self.runTogether[raw[0]] { return Match(companion: companion, remainder: "") }
        if Self.addressesSiri(raw) { return nil }

        for (companion, phrase) in custom {
            for start in 0...min(Self.maxLeadingWords, max(0, words.count - phrase.count)) where words.count >= start + phrase.count {
                let slice = words[start..<(start + phrase.count)]
                if zip(slice, phrase).allSatisfy({ Self.similar($0, $1) }) {
                    return Match(companion: companion, remainder: raw[(start + phrase.count)...].joined(separator: " "))
                }
            }
        }

        for start in 0...min(Self.maxLeadingWords, words.count - 1) where Self.greetings.contains(raw[start]) {
            let next = start + 1
            guard next < words.count else { continue }
            // One word, or two run together ("a cappella", "nef arith", "you re"), or as many as
            // the owner's own name has ("big sis").
            for span in stride(from: longestName, through: 1, by: -1) where next + span <= words.count {
                let heard = words[next..<(next + span)].joined()
                for (companion, names) in builtIn where names.contains(where: { Self.similar(heard, $0) }) {
                    return Match(companion: companion, remainder: raw[(next + span)...].joined(separator: " "))
                }
            }
        }
        return nil
    }

    /// "Hey Siri", "OK Siri", or "Siri, …" at the start: the owner is talking to Apple's assistant.
    static func addressesSiri(_ raw: [String]) -> Bool {
        for (i, word) in raw.prefix(maxLeadingWords + 2).enumerated() where siri.contains(word) {
            if i == 0 || greetings.contains(raw[i - 1]) { return true }
        }
        return false
    }

    /// Lowercase words without punctuation or accents; apostrophes join ("you're" → "youre").
    static func tokens(_ text: String) -> [String] {
        let folded = text.folding(options: [.caseInsensitive, .diacriticInsensitive, .widthInsensitive], locale: Locale(identifier: "en_US"))
            .lowercased()
            .replacingOccurrences(of: "'", with: "")
            .replacingOccurrences(of: "’", with: "")
        return folded.split { !$0.isLetter && !$0.isNumber }.map(String.init)
    }

    /// A rough sound-alike key: "Ellie", "Elly" and "Elli" all become "eli"; "Neff" and "Nev"
    /// become "nef"; "Capella" becomes "kapela".
    static func phonetic(_ word: String) -> String {
        var s = word.lowercased()
        for (from, to) in [("ph", "f"), ("th", "t"), ("ck", "k"), ("ce", "se"), ("ci", "si"), ("cy", "sy"), ("c", "k"), ("z", "s")] {
            s = s.replacingOccurrences(of: from, with: to)
        }
        // A closing ee/ie/ey/y is the same "i" sound.
        for suffix in ["ee", "ie", "ey"] where s.count > suffix.count + 1 && s.hasSuffix(suffix) {
            s = String(s.dropLast(suffix.count)) + "i"
        }
        if s.count > 2, s.hasSuffix("y") { s = String(s.dropLast()) + "i" }
        if s.count > 2, s.hasSuffix("v") { s = String(s.dropLast()) + "f" }
        var out = ""
        for ch in s where ch != out.last { out.append(ch) }
        return out
    }

    /// Short names must sound the same; longer ones may be a letter or two off.
    static func similar(_ a: String, _ b: String) -> Bool {
        if a == b { return true }
        let n = max(a.count, b.count)
        let allowed = n >= 8 ? 2 : n >= 5 ? 1 : 0
        guard allowed > 0, abs(a.count - b.count) <= allowed else { return false }
        if distance(a, b) <= allowed { return true }
        // Long names keep their consonants when the vowels go astray ("Nefereth").
        return n >= 6 && distance(vowelless(a), vowelless(b)) <= allowed - 1
    }

    private static func vowelless(_ s: String) -> String {
        String(s.map { "aeiou".contains($0) ? "a" : $0 })
    }

    static func distance(_ a: String, _ b: String) -> Int {
        let a = Array(a), b = Array(b)
        if a.isEmpty { return b.count }
        if b.isEmpty { return a.count }
        var previous = Array(0...b.count)
        var current = [Int](repeating: 0, count: b.count + 1)
        for i in 1...a.count {
            current[0] = i
            for j in 1...b.count {
                current[j] = min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (a[i - 1] == b[j - 1] ? 0 : 1))
            }
            swap(&previous, &current)
        }
        return previous[b.count]
    }

    /// The short name inside a `name.<id>` memory: "Calls Capella “Elle”" → "Elle". Only a
    /// quoted name counts (the hub keeps every one in that shape). The same rule as
    /// `shortNameFromMemory` in apps/hub/cast-names.ts.
    static func shortName(fromMemory content: String) -> String? {
        guard let name = quoted(content) else { return nil }
        let clean = OwnerProfile.tidy(name)
        guard !clean.isEmpty, clean.count <= OwnerProfile.shortNameLimit, clean.split(separator: " ").count <= 3,
              clean.first?.isLetter == true, clean.filter(\.isLetter).count >= 2,
              clean.allSatisfy({ $0.isLetter || $0.isNumber || $0 == " " || $0 == "'" || $0 == "-" }) else { return nil }
        return clean
    }

    /// The text inside the first pair of quotes (“…”, "…", 「…」), trimmed.
    static func quoted(_ content: String) -> String? {
        let pairs: [(Character, Character)] = [("“", "”"), ("\"", "\""), ("「", "」")]
        for (open, close) in pairs {
            if let start = content.firstIndex(of: open),
               let end = content[content.index(after: start)...].firstIndex(of: close) {
                let inner = content[content.index(after: start)..<end].trimmingCharacters(in: .whitespacesAndNewlines.union(.punctuationCharacters))
                if !inner.isEmpty { return inner }
            }
        }
        return nil
    }

    /// The phrase inside a `wake.<id>` memory: "Calls Nef with “Hey Nef”" → "Hey Nef".
    static func phrase(fromMemory content: String) -> String? {
        let pairs: [(Character, Character)] = [("“", "”"), ("\"", "\""), ("「", "」")]
        for (open, close) in pairs {
            if let start = content.firstIndex(of: open),
               let end = content[content.index(after: start)...].firstIndex(of: close) {
                let inner = content[content.index(after: start)..<end].trimmingCharacters(in: .whitespacesAndNewlines.union(.punctuationCharacters))
                if !inner.isEmpty { return inner }
            }
        }
        if let range = content.range(of: " with ", options: .caseInsensitive) {
            let rest = content[range.upperBound...].trimmingCharacters(in: .whitespacesAndNewlines.union(.punctuationCharacters))
            if !rest.isEmpty { return rest }
        }
        return nil
    }
}

// MARK: Energy gate (pure)

/// Says when someone starts and stops making sound, cheaply, so the recognizer runs only
/// then. Like `VoiceActivity`, but it never finishes: it opens and closes for as long as the
/// mic is on, and a steady noise (a fan, a TV left on) slowly raises its floor until it stops
/// counting. After six seconds open it closes and waits for the room to go quiet.
struct WakeGate {
    enum Event: Equatable { case open, close }

    var minLevel: Float = 0.015
    var overFloor: Float = 3
    var openMs: Double = 120
    var closeMs: Double = 900
    var maxOpenMs: Double = 6_000

    private(set) var isOpen = false
    private(set) var floor: Float = 0.005
    private var loudMs: Double = 0
    private var quietMs: Double = 0
    private var openFor: Double = 0
    private var coolingDown = false

    mutating func push(level: Float, ms: Double) -> Event? {
        let threshold = Swift.max(minLevel, floor * overFloor)
        let loud = level >= (isOpen ? threshold * 0.6 : threshold)
        if loud {
            // Creep towards a sound that won't stop (about 2.5% a second).
            floor += (level - floor) * Float(Swift.min(1, ms / 40_000))
        } else {
            floor = level < floor ? floor * 0.7 + level * 0.3 : floor * 0.98 + level * 0.02
        }
        if isOpen {
            openFor += ms
            quietMs = loud ? 0 : quietMs + ms
            if quietMs >= closeMs {
                close(coolDown: false)
                return .close
            }
            if openFor >= maxOpenMs {
                close(coolDown: true)
                return .close
            }
            return nil
        }
        if coolingDown {
            quietMs = loud ? 0 : quietMs + ms
            if quietMs >= closeMs {
                coolingDown = false
                quietMs = 0
            }
            return nil
        }
        loudMs = loud ? loudMs + ms : Swift.max(0, loudMs - ms / 2)
        if loudMs >= openMs {
            isOpen = true
            openFor = loudMs
            loudMs = 0
            quietMs = 0
            return .open
        }
        return nil
    }

    private mutating func close(coolDown: Bool) {
        isOpen = false
        coolingDown = coolDown
        loudMs = 0
        quietMs = 0
        openFor = 0
    }
}
