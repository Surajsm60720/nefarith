import Foundation

// The pure parts of talking over her on the iPhone: the detector, her playback level over time,
// the last few seconds of mic audio, and the `interrupted` the hub wants. The same rules as the
// Mac app's (apps/macos/.../TalkOver.swift); only Foundation here, so `bun run test:native`
// compiles this file with its tests and runs them without the app.

// MARK: - The detector

/// Tells the owner's voice from hers while she speaks, frame by frame (10 ms), from the mic level
/// and her own playback level:
///
/// - the floor is the 30th percentile of the last 2 s of mic frames (robust to the echo
///   suppressor's dips); digital silence (under −100 dB) doesn't count;
/// - a frame is speech when the mic is over both `floor + 12 dB` and her held playback level
///   `− 20 dB` (held over a window around the frame, since the echo arrives late). Her level is
///   measured after her volume, so while she's ducked the bar drops with her;
/// - 300 ms of speech (gaps up to 150 ms bridged) ducks her to 40%;
/// - once ducked, 600 ms of voiced frames within the last 1.2 s (gaps not counted) holds her: she
///   goes silent (muted, still running) while the mic is checked without her voice in the room;
/// - held, the first 200 ms don't count (her echo dies away), then 150 ms of speech within the next
///   400 ms cuts her off. Without it the sound was her own echo (17 Dec: her "Honestly?" came back
///   through the speaker and was sent as the owner's turn): she comes back at full and the bar
///   goes up 6 dB for the rest of the reply (twice at most);
/// - 500 ms of quiet while ducked brings her back to full.
struct TalkOverDetector: Equatable, Sendable {
    struct Tuning: Equatable, Sendable {
        var floorOverDb: Float = 12
        /// Over her held playback level; nil ignores her level (headphones).
        var overPlaybackDb: Float? = -20
        var bridgeMs: Double = 150
        var duckMs: Double = 300
        /// Voiced frames needed within the last `cutWindowMs`, once ducked, to hold her.
        var holdVoicedMs: Double = 600
        var cutWindowMs: Double = 1200
        /// Held: how long her echo takes to die away (output latency, the mute's ramp, the room).
        var confirmSkipMs: Double = 200
        /// Held: speech needed within `confirmMs` after the skip to cut her off.
        var confirmVoicedMs: Double = 150
        var confirmMs: Double = 400
        /// Each false hold raises the bar by this much (both tests), at most `maxRaises` times.
        var raiseDb: Float = 6
        var maxRaises = 2
        var restoreMs: Double = 500
        /// A bar no frame passes under, whatever the floor (nil: none).
        var minDb: Float?
        var floorFrames = 200
        var floorQuantile = 0.3
    }

    /// `hold`: mute her now and check; `cut`: they're really talking; `resume`: it was her echo
    /// (or a short sound), back to full.
    enum Event: Equatable, Sendable { case duck, hold, cut, resume, restore }

    static let sampleRate = 16_000
    static let frameMs: Double = 10
    static let frameSamples = sampleRate / 100

    var tuning: Tuning
    private(set) var floorDb: Float = -60
    private var window: [Float] = []
    /// Whether each of the last `cutWindowMs` of frames was speech, oldest first.
    private var recent: [Bool] = []
    /// The current run of speech, gaps up to `bridgeMs` included: how long they've been talking.
    private(set) var runMs: Double = 0
    private var gapMs: Double = 0
    private var quietMs: Double = 0
    private(set) var ducked = false
    private(set) var holding = false
    private var heldMs: Double = 0
    private var heldVoicedMs: Double = 0
    /// False holds so far in this reply: each raises the bar.
    private(set) var raises = 0
    private(set) var cut = false
    /// How long since they started talking, from the start of the run that ducked her: what to keep
    /// of the mic when they cut her off.
    private(set) var spokenMs: Double = 0

    init(tuning: Tuning = Tuning()) {
        self.tuning = tuning
        window.reserveCapacity(tuning.floorFrames)
    }

    /// With headphones her voice can't reach the mic, so her level isn't part of the test.
    static func tuning(herLevelCounts: Bool) -> Tuning {
        var tuning = Tuning()
        if !herLevelCounts { tuning.overPlaybackDb = nil }
        return tuning
    }

    /// Whether a frame counts as the owner speaking, with the floor as it was before it.
    func isSpeech(micDb: Float, playbackDb: Float) -> Bool {
        guard micDb > -100 else { return false }
        let raised = Float(raises) * tuning.raiseDb
        var threshold = floorDb + tuning.floorOverDb + raised
        if let min = tuning.minDb { threshold = max(threshold, min) }
        if let over = tuning.overPlaybackDb { threshold = max(threshold, playbackDb + over + raised) }
        return micDb > threshold
    }

    /// Voiced frames in the last `cutWindowMs` (gaps not counted).
    var recentVoicedMs: Double { Double(recent.lazy.filter { $0 }.count) * Self.frameMs }

    /// One 10 ms frame. Returns what to do to her playback, if anything changes.
    mutating func push(micDb: Float, playbackDb: Float) -> Event? {
        guard !cut else { return nil }
        let speech = isSpeech(micDb: micDb, playbackDb: playbackDb)
        if micDb > -100 {
            window.append(micDb)
            if window.count > tuning.floorFrames { window.removeFirst(window.count - tuning.floorFrames) }
            let sorted = window.sorted()
            floorDb = sorted[Int(tuning.floorQuantile * Double(sorted.count - 1))]
        }
        recent.append(speech)
        let keep = Int(tuning.cutWindowMs / Self.frameMs)
        if recent.count > keep { recent.removeFirst(recent.count - keep) }
        let ms = Self.frameMs
        if speech {
            runMs += ms + gapMs
            gapMs = 0
            quietMs = 0
        } else {
            quietMs += ms
            if runMs > 0 {
                gapMs += ms
                if gapMs > tuning.bridgeMs {
                    runMs = 0
                    gapMs = 0
                }
            }
        }
        if holding {
            heldMs += ms
            spokenMs += ms
            if heldMs > tuning.confirmSkipMs, speech { heldVoicedMs += ms }
            if heldVoicedMs >= tuning.confirmVoicedMs {
                cut = true
                return .cut
            }
            guard heldMs >= tuning.confirmSkipMs + tuning.confirmMs else { return nil }
            // Silent without her: it was her echo. Start over, with a higher bar.
            holding = false
            ducked = false
            raises = min(tuning.maxRaises, raises + 1)
            recent.removeAll(keepingCapacity: true)
            runMs = 0
            gapMs = 0
            spokenMs = 0
            return .resume
        }
        if !ducked {
            guard runMs >= tuning.duckMs else { return nil }
            ducked = true
            spokenMs = runMs
            return .duck
        }
        spokenMs += ms
        if recentVoicedMs >= tuning.holdVoicedMs {
            holding = true
            heldMs = 0
            heldVoicedMs = 0
            return .hold
        }
        if quietMs > tuning.restoreMs {
            ducked = false
            return .restore
        }
        return nil
    }

    /// Level of a frame in dBFS.
    static func db(_ samples: ArraySlice<Float>) -> Float {
        guard !samples.isEmpty else { return -120 }
        var sum: Float = 0
        for x in samples { sum += x * x }
        return 20 * log10(max(sqrt(sum / Float(samples.count)), 1e-7))
    }

    static func db(rms: Float) -> Float { 20 * log10(max(rms, 1e-7)) }
}

// MARK: - Her level over time

/// Her playback level over time, from what the player renders (audio thread) to the detector.
final class PlaybackLevels: @unchecked Sendable {
    private let lock = NSLock()
    private var entries: [(at: Double, db: Float)] = []
    /// The echo arrives after the render, by the output and input latency and the room: the level
    /// held over this window around a mic frame's time is what that frame may hear of her.
    static let holdBefore: Double = 0.15
    static let holdAfter: Double = 0.12

    init() {}

    func add(at seconds: Double, db: Float) {
        lock.lock()
        entries.append((seconds, db))
        if entries.count > 400 { entries.removeFirst(entries.count - 300) }
        lock.unlock()
    }

    /// The loudest she was around `seconds` (host time), or −120 when she was silent.
    func held(at seconds: Double) -> Float {
        lock.lock()
        defer { lock.unlock() }
        var best: Float = -120
        for entry in entries.reversed() {
            if entry.at < seconds - Self.holdBefore { break }
            if entry.at <= seconds + Self.holdAfter { best = max(best, entry.db) }
        }
        return best
    }

    func clear() {
        lock.lock()
        entries.removeAll()
        lock.unlock()
    }
}

// MARK: - The last few seconds of mic audio

/// When the owner talks over her, the turn that follows starts with what they said since they
/// began, plus ~400 ms before it, so the first words reach speech-to-text.
struct RecentMic: Equatable, Sendable {
    static let preRollSeconds = 0.4
    private(set) var samples: [Float] = []
    let capacity: Int

    init(seconds: Double = 4) { capacity = Int(Double(TalkOverDetector.sampleRate) * seconds) }

    mutating func push(_ chunk: [Float]) {
        samples.append(contentsOf: chunk)
        if samples.count > capacity + TalkOverDetector.sampleRate / 2 { samples.removeFirst(samples.count - capacity) }
    }

    /// The last `seconds` (all of it, if there's less).
    func tail(_ seconds: Double) -> [Float] {
        let count = min(samples.count, min(capacity, Int(seconds * Double(TalkOverDetector.sampleRate))))
        return Array(samples.suffix(count))
    }

    mutating func clear() { samples.removeAll(keepingCapacity: true) }
}

// MARK: - What she was saying

/// One clip of her reply as it was queued: its words (`x-nef-clip-text`) and when it starts sounding.
struct ClipMark: Equatable, Sendable {
    var speechId: String
    var index: Int
    var text: String
    /// On `CACurrentMediaTime`; nil until its first audio is queued.
    var startsAt: Double?
}

/// The `interrupted` the hub wants with the owner's next message (apps/hub/interrupt.ts).
struct InterruptPayload: Equatable, Sendable {
    var speechIds: [String]
    var heardText: String

    /// At `now`: the reply that was sounding is the cut one (first), then every later reply of the
    /// turn; replies that had finished before it are left out. `heardText` is the words of the clips
    /// of the cut reply that had started playing, the cut-off clip included.
    static func build(marks: [ClipMark], speechIds: [String], now: Double) -> InterruptPayload? {
        guard let first = speechIds.first else { return nil }
        let played = marks.filter { ($0.startsAt ?? .infinity) <= now }
        let cut = played.last?.speechId ?? first
        let from = speechIds.firstIndex(of: cut) ?? 0
        let ids = Array(speechIds[from...].prefix(50))
        let heard = played.filter { $0.speechId == cut }.sorted { $0.index < $1.index }
            .map { $0.text.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
            .joined(separator: " ")
        return InterruptPayload(speechIds: ids, heardText: String(heard.prefix(20_000)))
    }

    /// `x-nef-interrupted`: encodeURIComponent(JSON.stringify({speechIds, heardText})).
    var header: String {
        let body: [String: Any] = ["speechIds": speechIds, "heardText": heardText]
        let data = (try? JSONSerialization.data(withJSONObject: body, options: [.sortedKeys])) ?? Data("{}".utf8)
        return HeaderText.encode(String(decoding: data, as: UTF8.self))
    }
}

/// Header values the hub reads with `decodeURIComponent`.
enum HeaderText {
    /// The characters `encodeURIComponent` leaves alone.
    static let unreserved: CharacterSet = {
        var set = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789")
        set.insert(charactersIn: "-_.!~*'()")
        return set
    }()

    static func encode(_ text: String) -> String {
        text.addingPercentEncoding(withAllowedCharacters: unreserved) ?? ""
    }
}

// MARK: - When it's on

/// Where her voice comes out, for talk-over: on the phone's speaker the mic hears her, so the echo
/// canceller (voice processing) and her level are needed; wired headphones keep her out of the mic;
/// Bluetooth (AirPods) is its own setting, off by default.
enum TalkOverRoute: String, Equatable, Sendable {
    case speaker, wired, bluetooth, other
}

enum TalkOverMode: Equatable, Sendable {
    case off
    /// Headphones: the mic hears only the room, no echo cancelling, her level ignored.
    case headphones
    /// The phone's speaker: one engine plays her and opens the mic with voice processing.
    case speaker

    /// `on`: "Talk over her to interrupt"; `speaker`: "On the iPhone speaker too";
    /// `bluetooth`: "With Bluetooth headphones too".
    /// Car audio, AirPlay and the like stay off: the room and the latency are unknown.
    static func choose(on: Bool, speaker: Bool, bluetooth: Bool, route: TalkOverRoute, spoken: Bool) -> TalkOverMode {
        guard on, spoken else { return .off }
        switch route {
        case .speaker: return speaker ? .speaker : .off
        case .wired: return .headphones
        case .bluetooth: return bluetooth ? .headphones : .off
        case .other: return .off
        }
    }

    var voiceProcessing: Bool { self == .speaker }

    /// The speaker switch when it was never saved: on only for an owner who saved "Talk over her"
    /// on themselves (it covered the speaker then); off for everyone else.
    static func speakerDefault(savedOn: Bool?) -> Bool { savedOn == true }
}

/// The stage page asks native to play a touch clip by path; only a plain
/// `/api/stage/touch-clip/<id>` is fetched (no `..`, query or encoded dots), so the page
/// can't point the device token at another route.
enum TouchClipPath {
    static let prefix = "/api/stage/touch-clip/"

    static func isAllowed(_ path: String) -> Bool {
        guard path.hasPrefix(prefix) else { return false }
        let rest = path.dropFirst(prefix.count)
        guard !rest.isEmpty else { return false }
        let lower = rest.lowercased()
        return !lower.contains("..") && !lower.contains("?") && !lower.contains("#") && !lower.contains("%2e")
            && !lower.contains("%2f") && !lower.contains("/") && !lower.contains("\\")
    }
}

/// What a touch line does with the talk engine as it is (TalkEngine.sayTouch). She says it whenever
/// she isn't answering: idle, or listening in a conversation (the mic goes on listening while her clip
/// comes, waits while she says it, then listens again). A reply in progress (sending, thinking,
/// speaking) wins: the touch gets her face only. So does the owner starting to talk.
enum TouchTurn: Equatable {
    /// Fetch her clip and say it (`whenReady` decides again once it's here).
    case play
    /// Her last touch line is still on its way or playing: this one follows it.
    case queue
    /// Not said, and why.
    case skip(String)

    /// `phase`: TalkEngine.Phase's raw value. `ownerTalking`: see `ownerTalking(heard:quietMs:)`.
    static func decide(phase: String, ownerTalking: Bool, touchPlaying: Bool) -> TouchTurn {
        if touchPlaying { return .queue }
        switch phase {
        case "idle": return .play
        case "listening": return ownerTalking ? .skip("you were talking") : .play
        default: return .skip("she's answering")
        }
    }

    /// Her clip has come. `cutListen`: a listen is under way; it stops while she says the line, then goes on.
    enum Ready: Equatable {
        case play(cutListen: Bool)
        case skip(String)
    }

    static func whenReady(phase: String, ownerTalking: Bool) -> Ready {
        switch phase {
        case "idle": return .play(cutListen: false)
        case "listening": return ownerTalking ? .skip("you were talking") : .play(cutListen: true)
        default: return .skip("she's answering")
        }
    }

    /// A sound loud enough to be speech this recently is a word just begun: the line doesn't take the mic.
    static let onsetGraceMs: Double = 500

    /// The owner is talking: speech heard in this listen, or a loud sound in the last half second.
    static func ownerTalking(heard: Bool, quietMs: Double) -> Bool { heard || quietMs < onsetGraceMs }

    /// A touch that waited behind another is said only this soon after it (seconds): later, her face answered it.
    static let queueMaxAge: Double = 8
}

// MARK: - Going on after the turn was sent

/// End of speech is 800 ms of quiet (TalkCore `VoiceActivity`, the same as the Mac and the web
/// page): a longer pause mid-thought sends what was said so far. While that turn is on its way and
/// before her voice starts, the talk-over mic stays open; if the owner goes on talking within
/// `windowMs` of the send, the turn is called off and their words continue it, as one turn. Nothing
/// is added to a normal end of turn: the send isn't delayed, it's taken back when they go on.
struct TurnResume: Equatable, Sendable {
    /// How long after the send (itself 800 ms after their last word) going on still continues the turn.
    static let windowMs: Double = 4_000

    /// The same test as ducking her (300 ms of speech over the floor), her level left out: she isn't
    /// speaking. Over −45 dBFS at least, like end of speech's own bar (TalkCore `VoiceActivity`, 0.012).
    private var detector: TalkOverDetector = {
        var tuning = TalkOverDetector.tuning(herLevelCounts: false)
        tuning.minDb = -45
        return TalkOverDetector(tuning: tuning)
    }()
    private(set) var elapsedMs: Double = 0
    private(set) var resumed = false

    init() {}

    /// How long they've been talking again, when `push` said they went on.
    var spokenMs: Double { detector.spokenMs }

    /// One 10 ms frame of the mic after the send. True once (they went on, within the window).
    mutating func push(micDb: Float) -> Bool {
        guard !resumed else { return false }
        elapsedMs += TalkOverDetector.frameMs
        // Digital silence (voice processing's mutes, a test file's quiet) is the quietest room, so
        // the floor isn't learned from speech alone.
        guard detector.push(micDb: max(micDb, -95), playbackDb: -120) == .duck else { return false }
        // The run that got this far started within the window.
        guard elapsedMs - detector.runMs <= Self.windowMs else { return false }
        resumed = true
        return true
    }

    /// Past the window with nothing begun: nothing more to watch.
    var expired: Bool { !resumed && elapsedMs > Self.windowMs && detector.runMs == 0 }

    /// Whether going on can still take the turn back: it's on its way (sending or thinking), and
    /// none of her voice has sounded (once she speaks, talking is talking over her).
    static func allowed(phase: String, herVoiceStarted: Bool, touchVoicing: Bool) -> Bool {
        (phase == "sending" || phase == "thinking") && !herVoiceStarted && !touchVoicing
    }

    /// What the continued turn starts with. The hub hadn't transcribed the first part yet (no `heard`):
    /// calling the turn off drops it there (listen.ts, "page hung up"), so its audio goes again, joined.
    /// It had: the first part is in the chat already, and only the rest is sent.
    static func carried(previous: [Int16], heardByHub: Bool) -> [Int16] {
        heardByHub ? [] : previous
    }
}

// MARK: - A fragment after cutting her off

/// What was said after talking over her, as the phone's live words heard it. A word of filler
/// ("honestly", "so", "um") or a few of her own words coming back through the speaker isn't a turn
/// of its own: the phone listens on for the rest (`waitMs`), and sends nothing if no more comes.
enum TurnFragment {
    /// How long to wait for the rest after a filler fragment.
    static let waitMs: Double = 4_000

    static let fillers: Set<String> = [
        "um", "umm", "uh", "uhh", "uhm", "er", "erm", "ah", "eh", "hm", "hmm", "mm", "mhm", "oh",
        "so", "honestly", "like", "well", "actually", "basically", "anyway", "literally",
    ]

    /// Lowercased words, punctuation dropped.
    static func words(_ text: String) -> [String] {
        text.lowercased()
            .components(separatedBy: CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "'")).inverted)
            .map { $0.trimmingCharacters(in: CharacterSet(charactersIn: "'")) }
            .filter { !$0.isEmpty }
    }

    /// True when `text` (live words, non-empty) is only filler, or at most three words all from what she
    /// was saying (`herText`): hold it back. Empty text (no live words on this phone) is never held.
    static func holdBack(_ text: String, herText: String) -> Bool {
        let said = words(text)
        guard !said.isEmpty else { return false }
        if said.allSatisfy(fillers.contains) { return true }
        let hers = Set(words(herText))
        return said.count <= 3 && said.allSatisfy { hers.contains($0) || fillers.contains($0) }
    }
}
