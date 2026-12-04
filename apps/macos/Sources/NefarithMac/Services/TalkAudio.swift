import Foundation

/// The pure parts of native talking, kept apart from audio and network code so they can be
/// tested: the WAV the hub wants, the voice-activity detector, and the SSE reader.

// MARK: WAV

enum WAV {
    /// What `/api/threads/:id/listen` accepts: PCM, mono, 16 kHz, 16-bit.
    static let sampleRate = 16_000

    /// A 44-byte RIFF header followed by little-endian 16-bit samples.
    static func encode(_ samples: [Int16], sampleRate: Int = WAV.sampleRate) -> Data {
        let dataBytes = samples.count * 2
        var out = Data(capacity: 44 + dataBytes)
        func u32(_ v: UInt32) { withUnsafeBytes(of: v.littleEndian) { out.append(contentsOf: $0) } }
        func u16(_ v: UInt16) { withUnsafeBytes(of: v.littleEndian) { out.append(contentsOf: $0) } }
        out.append(contentsOf: Array("RIFF".utf8))
        u32(UInt32(36 + dataBytes))
        out.append(contentsOf: Array("WAVE".utf8))
        out.append(contentsOf: Array("fmt ".utf8))
        u32(16)                          // fmt chunk size
        u16(1)                           // PCM
        u16(1)                           // mono
        u32(UInt32(sampleRate))
        u32(UInt32(sampleRate * 2))      // byte rate
        u16(2)                           // block align
        u16(16)                          // bits per sample
        out.append(contentsOf: Array("data".utf8))
        u32(UInt32(dataBytes))
        samples.withUnsafeBufferPointer { buffer in
            for s in buffer { withUnsafeBytes(of: s.littleEndian) { out.append(contentsOf: $0) } }
        }
        return out
    }

    /// Float samples (-1...1) to 16-bit, clipped.
    static func int16(_ samples: UnsafeBufferPointer<Float>) -> [Int16] {
        samples.map { Int16(max(-1, min(1, $0)) * 32_767) }
    }

    /// Root-mean-square loudness of float samples, the level the detector reads.
    static func rms(_ samples: UnsafeBufferPointer<Float>) -> Float {
        guard !samples.isEmpty else { return 0 }
        var sum: Float = 0
        for s in samples { sum += s * s }
        return (sum / Float(samples.count)).squareRoot()
    }
}

// MARK: Voice activity

/// End-of-speech by silence, the same detector as the web page (`apps/web/src/vad.ts`):
/// calibrate the room from the first 200 ms, speech is louder than max(0.012, floor × 3)
/// for 120 ms, it ends after 800 ms below 0.6 × that, cut at 30 s, give up after 30 s quiet.
struct VoiceActivity {
    enum Event: Equatable { case speech, end, max, idle }

    var minLevel: Float = 0.012
    var overFloor: Float = 3
    var startMs: Double = 120
    var endMs: Double = 800
    var maxMs: Double = 30_000
    var waitMs: Double = 30_000
    var calibrateMs: Double = 200

    private(set) var heard = false
    private(set) var elapsed: Double = 0
    private var floor: Float
    private var loudMs: Double = 0
    private var quietMs: Double = 0
    private var spokeAt: Double = 0
    private var done = false

    init() { floor = 0.012 / 3 }

    /// One chunk of `ms` milliseconds at loudness `level` (RMS, 0...1).
    mutating func push(level: Float, ms: Double) -> Event? {
        if done { return nil }
        elapsed += ms
        if elapsed <= calibrateMs {
            floor = Swift.min(elapsed == ms ? level : floor, level, minLevel)
            return nil
        }
        let threshold = Swift.max(minLevel, floor * overFloor)
        let loud = level >= (heard ? threshold * 0.6 : threshold)
        if !loud {
            floor = level < floor ? floor * 0.7 + level * 0.3 : floor * 0.98 + level * 0.02
        }
        if !heard {
            loudMs = loud ? loudMs + ms : Swift.max(0, loudMs - ms / 2)
            if loudMs >= startMs {
                heard = true
                spokeAt = elapsed - loudMs
                quietMs = 0
                return .speech
            }
            if elapsed >= waitMs {
                done = true
                return .idle
            }
            return nil
        }
        quietMs = loud ? 0 : quietMs + ms
        if quietMs >= endMs {
            done = true
            return .end
        }
        if elapsed - spokeAt >= maxMs {
            done = true
            return .max
        }
        return nil
    }
}

// MARK: Server-sent events

struct SSEEvent: Equatable, Sendable {
    var event: String
    var data: String

    /// The data as a JSON object, or empty if it isn't one.
    var json: [String: Any] {
        (try? JSONSerialization.jsonObject(with: Data(data.utf8))) as? [String: Any] ?? [:]
    }
}

/// Reads `event:` / `data:` lines byte by byte, so chunks may split anywhere. An event is
/// dispatched on a blank line; several `data:` lines join with newlines.
struct SSEParser {
    private var line: [UInt8] = []
    private var event = ""
    private var data: [String] = []

    mutating func push(_ byte: UInt8) -> SSEEvent? {
        guard byte == 0x0A else {
            line.append(byte)
            return nil
        }
        if line.last == 0x0D { line.removeLast() }
        let text = String(decoding: line, as: UTF8.self)
        line.removeAll(keepingCapacity: true)
        return take(text)
    }

    mutating func feed<S: Sequence>(_ bytes: S) -> [SSEEvent] where S.Element == UInt8 {
        var out: [SSEEvent] = []
        for b in bytes { if let e = push(b) { out.append(e) } }
        return out
    }

    private mutating func take(_ text: String) -> SSEEvent? {
        if text.isEmpty {
            defer { event = ""; data = [] }
            guard !data.isEmpty else { return nil }
            return SSEEvent(event: event.isEmpty ? "message" : event, data: data.joined(separator: "\n"))
        }
        if text.hasPrefix(":") { return nil }
        let (field, value) = Self.split(text)
        switch field {
        case "event": event = value
        case "data": data.append(value)
        default: break
        }
        return nil
    }

    private static func split(_ text: String) -> (String, String) {
        guard let colon = text.firstIndex(of: ":") else { return (text, "") }
        var value = text[text.index(after: colon)...]
        if value.first == " " { value = value.dropFirst() }
        return (String(text[..<colon]), String(value))
    }
}

// MARK: Conversation loop

/// Hands-free talk, like the web page's conversation mode: after she answers, listen again,
/// until the owner goes quiet, presses Escape or the shortcut, or something fails. The rules
/// live here, apart from audio and network code, so they can be tested.
struct ConversationLoop: Equatable {
    /// How a turn came out.
    enum Outcome: Equatable {
        /// She answered (or the turn finished without a spoken reply).
        case replied
        /// The hub heard no words, or the clip was too short.
        case unheard
        /// Nobody spoke before listening gave up.
        case silent
        /// The hub refused or the turn broke.
        case failed(TalkNotice)
    }

    /// How a session ends.
    enum Ending: Equatable {
        /// Something to fix or retry, shown in the pill.
        case notice(TalkNotice)
        /// The owner went quiet in a hands-free session: a short, calm note.
        case quiet
    }

    enum Next: Equatable {
        case listen
        case end(Ending?)
    }

    /// Follow-up turns (and a turn started by a wake phrase) wait this long for the owner to
    /// start talking; then the session ends quietly.
    static let followUpWaitMs: Double = 8_000
    /// The first turn after a key press waits as long as the page does.
    static let firstWaitMs: Double = 30_000
    /// After her last clip has played, before the mic opens: her voice's tail in the room
    /// mustn't start the next turn (the web waits 350 ms).
    static let reopenDelay: Duration = .milliseconds(450)
    /// Mumbles or noise the hub can't make words of, in a row, before giving up.
    static let maxUnheardInARow = 2

    /// Listen again after she answers.
    let handsFree: Bool
    /// Started by "Hey …" rather than a key press: the owner already spoke, so the first
    /// turn waits only as long as a follow-up.
    let byWake: Bool
    /// Turns started so far, counting the one in progress.
    private(set) var turn = 0
    private(set) var unheardInARow = 0
    /// The owner pressed the shortcut to send: this is the last turn.
    private(set) var lastTurn = false

    init(handsFree: Bool, byWake: Bool = false) {
        self.handsFree = handsFree
        self.byWake = byWake
    }

    mutating func beginTurn() { turn += 1 }

    /// The owner pressed the shortcut while talking: send what they said, then stop.
    mutating func ownerSent() { lastTurn = true }

    /// How long listening waits for the owner to start talking this turn.
    var waitMs: Double { turn > 1 || byWake ? Self.followUpWaitMs : Self.firstWaitMs }

    /// Whether more turns will follow this one, if it goes well.
    var continues: Bool { handsFree && !lastTurn }

    mutating func after(_ outcome: Outcome) -> Next {
        switch outcome {
        case .replied:
            unheardInARow = 0
            return continues ? .listen : .end(nil)
        case .unheard:
            unheardInARow += 1
            return continues && unheardInARow < Self.maxUnheardInARow ? .listen : .end(.notice(.unheard))
        case .silent:
            // A key press with nothing said gets the usual note; a session already under
            // way (or one a wake phrase began) ends calmly.
            return turn <= 1 && !byWake ? .end(.notice(.unheard)) : .end(.quiet)
        case .failed(let notice):
            return .end(.notice(notice))
        }
    }
}
