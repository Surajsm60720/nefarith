import AVFoundation
import TalkCore
import AppKit
import TalkCore
import Speech

/// Wake phrases, like "Hey Siri": "Hey Yuri" brings her on stage and starts a hands-free talk
/// with the window closed.
///
/// Cost: the mic stays open, but only a cheap energy gate (`WakeGate`) runs on it. Apple's
/// on-device recognizer starts only while someone is speaking, and stops when they stop
/// (or after six seconds of continuous sound, until the room goes quiet again).
///
/// The words after the phrase are never lost: the moment it matches, the same mic stream is
/// handed to `NativeTalk` along with everything heard since the speech began, so there's no
/// gap to restart a mic in. If the owner kept talking ("Hey Yuri, what's for dinner"), the
/// whole clip is the first message. If they stopped after the phrase, it's dropped and the
/// pill listens for what they want.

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

// MARK: Permission

enum SpeechPermission {
    static var state: PermissionState {
        switch SFSpeechRecognizer.authorizationStatus() {
        case .authorized: .granted
        case .denied, .restricted: .denied
        default: .notAsked
        }
    }

    /// Shows macOS's prompt the first time; afterwards the answer lives in System Settings.
    static func request() async -> PermissionState {
        if state == .denied { return .denied }
        let status: SFSpeechRecognizerAuthorizationStatus = await withCheckedContinuation { done in
            SFSpeechRecognizer.requestAuthorization { done.resume(returning: $0) }
        }
        return status == .authorized ? .granted : .denied
    }

    static let settingsURL = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_SpeechRecognition")!
}

// MARK: Hand-off

/// What a matched wake phrase gives native talk: the audio since speech began, and the live
/// mic stream from here on (16 kHz mono floats, the same as `MicCapture`).
struct WakeHandoff: Sendable {
    let companion: Companion
    let prefill: [Float]
    let stream: AsyncStream<[Float]>
    /// The words heard after the phrase so far, normalised; empty if none.
    let remainder: @Sendable () -> String
    /// Stop recognizing (once native talk has decided what the clip is); the stream goes on.
    let stopRecognizing: @Sendable () -> Void
    /// Close the stream and the mic.
    let stop: @MainActor @Sendable () -> Void
}

// MARK: Engine

/// The mic, the gate and the recognizer. Audio arrives on Core Audio's thread and is handled
/// on one serial queue; the owner-facing side is `WakeListener`.
final class WakeEngine: @unchecked Sendable {
    enum Source {
        case mic
        /// Debug: a WAV fed at the pace of live audio, then silence.
        case file(URL)
    }

    private let queue = DispatchQueue(label: "com.nefarith.wake", qos: .userInitiated)
    private let audio = AVAudioEngine()
    private var tapInstalled = false
    private var feeder: Task<Void, Never>?
    private var matcher: WakeMatcher
    private let recognizer: SFSpeechRecognizer?
    private let onMatch: @MainActor @Sendable (WakeHandoff) -> Void
    private let onStopped: @MainActor @Sendable () -> Void

    // Queue state.
    private var gate = WakeGate()
    private var preroll: [[Float]] = []
    private var prerollCount = 0
    private var heard: [[Float]] = []
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    private var session = 0
    /// A session whose audio has ended, waiting for the recognizer's final words.
    private var finishing: Int?
    /// How long to wait for those final words before giving up.
    private static let finalWait: DispatchTimeInterval = .milliseconds(1500)
    private var forward: AsyncStream<[Float]>.Continuation?
    private var matched: Companion?
    private var stopped = false

    private let lock = NSLock()
    private var latestRemainder = ""

    /// `NEF_WAKE_LOG_TEXT=1` (or a debug build) writes what the recognizer heard to talk.log,
    /// to see why a phrase was missed. Off otherwise: what it hears isn't kept.
    private static let logText: Bool = {
        #if DEBUG
        return true
        #else
        return ProcessInfo.processInfo.environment["NEF_WAKE_LOG_TEXT"] == "1"
        #endif
    }()

    #if DEBUG
    /// `NEF_WAKE_FAKE=yuri` (and `NEF_WAKE_FAKE_REST="what's for dinner"`): see `startRecognition`.
    private static let fakeMatch: WakeMatcher.Match? = {
        let env = ProcessInfo.processInfo.environment
        guard let id = env["NEF_WAKE_FAKE"], let companion = Companion(rawValue: id) else { return nil }
        return WakeMatcher.Match(companion: companion, remainder: env["NEF_WAKE_FAKE_REST"] ?? "")
    }()
    #endif

    /// Sound kept from before the gate opened, so the start of "hey" isn't clipped.
    private static let prerollSamples = WAV.sampleRate * 6 / 10

    init(matcher: WakeMatcher, recognize: Bool,
         onMatch: @escaping @MainActor @Sendable (WakeHandoff) -> Void,
         onStopped: @escaping @MainActor @Sendable () -> Void) {
        self.matcher = matcher
        self.onMatch = onMatch
        self.onStopped = onStopped
        let recognizer = recognize ? SFSpeechRecognizer(locale: Locale(identifier: "en-US")) : nil
        if let recognizer, !recognizer.supportsOnDeviceRecognition {
            NativeTalk.log("wake: on-device recognition isn't available for en-US")
            self.recognizer = nil
        } else {
            self.recognizer = recognizer
        }
    }

    func start(_ source: Source) throws {
        switch source {
        case .mic:
            let input = audio.inputNode
            let format = input.outputFormat(forBus: 0)
            guard format.sampleRate > 0, let resampler = AudioResampler(from: format, to: AudioResampler.mono16k) else {
                throw MicCapture.Unavailable()
            }
            // About a tenth of a second per callback: few wake-ups, still prompt. Ask the device
            // for big IO buffers too, so its thread wakes ~12 times a second rather than ~90.
            if let unit = input.audioUnit {
                var frames: UInt32 = 4096
                AudioUnitSetProperty(unit, kAudioDevicePropertyBufferFrameSize, kAudioUnitScope_Global, 0, &frames, UInt32(MemoryLayout<UInt32>.size))
            }
            input.installTap(onBus: 0, bufferSize: 4096, format: format, block: Self.tap(resampler, self))
            tapInstalled = true
            do {
                try audio.start()
            } catch {
                input.removeTap(onBus: 0)
                tapInstalled = false
                throw error
            }
        case .file(let url):
            feeder = Task.detached { [weak self] in
                guard let samples = NativeTalk.readMono16k(url) else {
                    NativeTalk.log("wake: test file unreadable: \(url.path)")
                    return
                }
                let step = WAV.sampleRate / 10
                var offset = 0
                // The file, then ten seconds of quiet for the turn to end in.
                let total = samples.count + WAV.sampleRate * 10
                while offset < total, !Task.isCancelled {
                    let end = min(offset + step, total)
                    let chunk: [Float] = (offset..<end).map { $0 < samples.count ? samples[$0] : 0 }
                    self?.receive(chunk)
                    offset = end
                    try? await Task.sleep(for: .milliseconds(100))
                }
            }
        }
    }

    /// New phrases: used from the next thing said.
    func update(matcher: WakeMatcher) {
        queue.async { [self] in self.matcher = matcher }
    }

    /// Stops everything. Safe to call more than once.
    func stop() {
        feeder?.cancel()
        feeder = nil
        if tapInstalled {
            audio.inputNode.removeTap(onBus: 0)
            audio.stop()
            tapInstalled = false
        }
        queue.async { [self] in
            stopped = true
            endRecognition()
            forward?.finish()
            forward = nil
        }
    }

    fileprivate func receive(_ chunk: [Float]) {
        queue.async { [self] in process(chunk) }
    }

    nonisolated private static func tap(_ resampler: AudioResampler, _ engine: WakeEngine) -> AVAudioNodeTapBlock {
        { [weak engine] buffer, _ in
            guard let out = resampler.convert(buffer), out.frameLength > 0, let data = out.floatChannelData?[0] else { return }
            engine?.receive(Array(UnsafeBufferPointer(start: data, count: Int(out.frameLength))))
        }
    }

    // MARK: On the queue

    private func process(_ chunk: [Float]) {
        guard !stopped else { return }
        if let forward {
            forward.yield(chunk)
            request?.append(Self.buffer(chunk))
            return
        }
        let level = chunk.withUnsafeBufferPointer(WAV.rms)
        let event = gate.push(level: level, ms: Double(chunk.count) * 1000 / Double(WAV.sampleRate))
        if request != nil {
            heard.append(chunk)
            request?.append(Self.buffer(chunk))
            // A short phrase ("Hey Nef") often isn't in any partial result: the name only
            // settles in the final one. So end the audio and wait for it, instead of cancelling.
            if event == .close { finishRecognition() }
            return
        }
        preroll.append(chunk)
        prerollCount += chunk.count
        while prerollCount - (preroll.first?.count ?? 0) >= Self.prerollSamples, preroll.count > 1 {
            prerollCount -= preroll.removeFirst().count
        }
        if event == .open { startRecognition() }
    }

    private func startRecognition() {
        #if DEBUG
        if recognizer == nil, let fake = Self.fakeMatch {
            // Debug stand-in for the recognizer (no Speech Recognition needed): "hears" the
            // phrase 0.8 s after the gate opens, so the hand-off can be tested end to end.
            heard = preroll
            preroll.removeAll()
            prerollCount = 0
            session += 1
            let id = session
            request = SFSpeechAudioBufferRecognitionRequest()
            queue.asyncAfter(deadline: .now() + 0.8) { [self] in
                guard id == session, matched == nil, !stopped else { return }
                NativeTalk.log("wake: debug match \(fake.companion.rawValue), then “\(fake.remainder)”")
                beginForwarding(fake)
            }
            return
        }
        #endif
        guard let recognizer, recognizer.isAvailable else {
            preroll.removeAll()
            prerollCount = 0
            return
        }
        session += 1
        let id = session
        let request = SFSpeechAudioBufferRecognitionRequest()
        request.requiresOnDeviceRecognition = true
        request.shouldReportPartialResults = true
        request.contextualStrings = matcher.contextualStrings
        request.addsPunctuation = false
        heard = preroll
        preroll.removeAll()
        prerollCount = 0
        for chunk in heard { request.append(Self.buffer(chunk)) }
        self.request = request
        task = recognizer.recognitionTask(with: request) { [weak self] result, error in
            guard let self else { return }
            let texts = result.map { r in r.transcriptions.prefix(3).map(\.formattedString) } ?? []
            let failed = error != nil && result == nil
            self.queue.async { self.recognized(texts, failed: failed, session: id) }
        }
    }

    private func recognized(_ texts: [String], failed: Bool, session id: Int) {
        guard id == session, !stopped else { return }
        if failed {
            if matched == nil { endRecognition() }
            return
        }
        if matched != nil {
            if let text = texts.first, let match = matcher.match(text) { setRemainder(match.remainder) }
            return
        }
        for text in texts {
            guard let match = matcher.match(text) else { continue }
            #if DEBUG
            NativeTalk.log("wake: heard “\(text)” → \(match.companion.rawValue)")
            #else
            NativeTalk.log("wake: \(match.companion.rawValue)")
            #endif
            beginForwarding(match)
            return
        }
        if Self.logText, let text = texts.first { NativeTalk.log("wake: partial “\(text)”") }
    }

    private func beginForwarding(_ match: WakeMatcher.Match) {
        let (stream, continuation) = AsyncStream<[Float]>.makeStream(bufferingPolicy: .unbounded)
        forward = continuation
        matched = match.companion
        setRemainder(match.remainder)
        let prefill = heard.flatMap { $0 }
        heard.removeAll()
        let handoff = WakeHandoff(
            companion: match.companion,
            prefill: prefill,
            stream: stream,
            remainder: { [weak self] in self?.remainder ?? "" },
            stopRecognizing: { [weak self] in
                guard let self else { return }
                self.queue.async { self.endRecognition() }
            },
            stop: { [weak self, onStopped] in
                self?.stop()
                onStopped()
            })
        let onMatch = onMatch
        Task { @MainActor in onMatch(handoff) }
    }

    private func finishRecognition() {
        request?.endAudio()
        request = nil
        let id = session
        finishing = id
        queue.asyncAfter(deadline: .now() + Self.finalWait) { [self] in
            guard finishing == id, session == id, matched == nil else { return }
            NativeTalk.log("wake: speech, no name")
            endRecognition()
        }
    }

    private func endRecognition() {
        finishing = nil
        request?.endAudio()
        task?.cancel()
        request = nil
        task = nil
        heard.removeAll()
        session += 1
    }

    private func setRemainder(_ text: String) {
        lock.lock()
        latestRemainder = text
        lock.unlock()
    }

    private var remainder: String {
        lock.lock()
        defer { lock.unlock() }
        return latestRemainder
    }

    private static func buffer(_ chunk: [Float]) -> AVAudioPCMBuffer {
        let buffer = AVAudioPCMBuffer(pcmFormat: AudioResampler.mono16k, frameCapacity: AVAudioFrameCount(max(1, chunk.count)))!
        buffer.frameLength = AVAudioFrameCount(chunk.count)
        if let out = buffer.floatChannelData?[0] {
            chunk.withUnsafeBufferPointer { out.update(from: $0.baseAddress!, count: chunk.count) }
        }
        return buffer
    }
}

// MARK: Listener

/// Keeps the wake engine running while it's wanted (`shouldListen`), and pauses it while
/// native talk or the page has the mic, or she's speaking.
@MainActor
final class WakeListener {
    private let model: AppModel
    /// A phrase was heard. The receiver must call `handoff.stop()` when done with the stream.
    var onWake: (WakeHandoff) -> Void = { $0.stop() }
    /// Whether the owner wants it and nothing else has the mic.
    var shouldListen: () -> Bool = { false }

    private var engine: WakeEngine?
    /// A matched phrase's stream is with native talk: keep the engine until it lets go.
    private var forwarding = false
    private var hubPhrases: [Companion: [String]] = [:]

    /// Debug: `NEF_WAKE_TEST_WAV` feeds a file instead of the mic; `NEF_WAKE_FORCE=1` runs the
    /// gate even without Speech Recognition (to measure the idle cost).
    nonisolated static let testWAV: URL? = {
        guard let path = ProcessInfo.processInfo.environment["NEF_WAKE_TEST_WAV"], !path.isEmpty else { return nil }
        return URL(fileURLWithPath: path)
    }()
    nonisolated static let forced = ProcessInfo.processInfo.environment["NEF_WAKE_FORCE"] == "1"

    init(model: AppModel) {
        self.model = model
    }

    var isRunning: Bool { engine != nil }

    /// Start or stop to match `shouldListen`.
    func refresh() {
        let wanted = shouldListen()
        if wanted, engine == nil, !forwarding {
            start()
        } else if !wanted, engine != nil, !forwarding {
            stop()
        }
    }

    /// The owner's phrases changed, or the hub came up: reload them on the next start.
    func reloadPhrases() {
        Task {
            guard let list = await HubClient.activePreferences() else { return }  // the hub is down: keep what we had
            hubPhrases = Self.wakePhrases(in: list)
            // Names set by asking her ("call Capella Elle from now on") show up in Settings too.
            model.profile.adoptHubShortNames(OwnerProfile.shortNames(in: list))
            engine?.update(matcher: matcher())
        }
    }

    private func start() {
        let recognize = model.speechPermission == .granted
        if !recognize && !Self.forced && Self.testWAV == nil { return }
        let engine = WakeEngine(
            matcher: matcher(),
            recognize: recognize,
            onMatch: { [weak self] handoff in self?.matched(handoff) },
            onStopped: { [weak self] in self?.forwardingEnded() })
        do {
            try engine.start(Self.testWAV.map(WakeEngine.Source.file) ?? .mic)
        } catch {
            NativeTalk.log("wake: mic failed: \(error.localizedDescription)")
            return
        }
        self.engine = engine
        model.wakeListening = true
        NativeTalk.log("wake: listening\(recognize ? "" : " (gate only: Speech Recognition isn't allowed)")")
    }

    private func stop() {
        engine?.stop()
        engine = nil
        model.wakeListening = false
        NativeTalk.log("wake: paused")
    }

    private func matched(_ handoff: WakeHandoff) {
        guard engine != nil else { handoff.stop(); return }
        forwarding = true
        onWake(handoff)
    }

    private func forwardingEnded() {
        forwarding = false
        engine = nil
        model.wakeListening = false
        refresh()
    }

    private func matcher() -> WakeMatcher {
        var custom = hubPhrases
        for (companion, phrase) in model.profile.wakePhrases where !phrase.trimmingCharacters(in: .whitespaces).isEmpty {
            custom[companion, default: []].append(phrase)
        }
        return WakeMatcher(custom: custom, shortNames: model.profile.customShortNames)
    }

    /// The owner's `wake.<id>` memories, which they may have set by asking her.
    nonisolated static func wakePhrases(in list: [(key: String, content: String)]) -> [Companion: [String]] {
        var out: [Companion: [String]] = [:]
        for (key, content) in list where key.hasPrefix("wake.") {
            guard let companion = Companion(rawValue: String(key.dropFirst("wake.".count))),
                  let phrase = WakeMatcher.phrase(fromMemory: content) else { continue }
            out[companion, default: []].append(phrase)
        }
        return out
    }

    // MARK: Debug

    /// Recognizes a whole file on device and logs what the matcher makes of it.
    static func recognizeFile(_ url: URL) {
        guard SpeechPermission.state == .granted else {
            NativeTalk.log("wake test: Speech Recognition isn't allowed (\(SFSpeechRecognizer.authorizationStatus().rawValue)); can't recognize \(url.lastPathComponent)")
            return
        }
        guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: "en-US")), recognizer.supportsOnDeviceRecognition else {
            NativeTalk.log("wake test: no on-device recognizer for en-US")
            return
        }
        let request = SFSpeechURLRecognitionRequest(url: url)
        request.requiresOnDeviceRecognition = true
        request.contextualStrings = WakeMatcher().contextualStrings
        let matcher = WakeMatcher()
        recognizer.recognitionTask(with: request) { result, error in
            if let error { NativeTalk.log("wake test: \(error.localizedDescription)") }
            guard let result, result.isFinal else { return }
            let text = result.bestTranscription.formattedString
            let match = matcher.match(text)
            NativeTalk.log("wake test: file says “\(text)” → \(match.map { "\($0.companion.rawValue), then “\($0.remainder)”" } ?? "no match")")
        }
    }
}
