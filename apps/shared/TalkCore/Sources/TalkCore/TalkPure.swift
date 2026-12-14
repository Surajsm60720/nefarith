import Foundation

/// The pure parts of native talking, kept apart from audio and network code so they can be
/// tested: the WAV the hub wants, the voice-activity detector, and the SSE reader.
/// Shared by the Mac app and the iPhone app.

// MARK: WAV

public enum WAV {
    /// What `/api/threads/:id/listen` accepts: PCM, mono, 16 kHz, 16-bit.
    public static let sampleRate = 16_000

    /// A 44-byte RIFF header followed by little-endian 16-bit samples.
    public static func encode(_ samples: [Int16], sampleRate: Int = WAV.sampleRate) -> Data {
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
    public static func int16(_ samples: UnsafeBufferPointer<Float>) -> [Int16] {
        samples.map { Int16(max(-1, min(1, $0)) * 32_767) }
    }

    /// Root-mean-square loudness of float samples, the level the detector reads.
    public static func rms(_ samples: UnsafeBufferPointer<Float>) -> Float {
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
public struct VoiceActivity {
    public enum Event: Equatable, Sendable { case speech, end, max, idle }

    public var minLevel: Float = 0.012
    public var overFloor: Float = 3
    public var startMs: Double = 120
    public var endMs: Double = 800
    public var maxMs: Double = 30_000
    public var waitMs: Double = 30_000
    public var calibrateMs: Double = 200

    public private(set) var heard = false
    public private(set) var elapsed: Double = 0
    /// The level speech starts at right now (the room's floor, raised).
    public var threshold: Float { Swift.max(minLevel, floor * overFloor) }
    private var floor: Float
    private var loudMs: Double = 0
    private var quietMs: Double = 0
    private var spokeAt: Double = 0
    private var done = false

    public init() { floor = 0.012 / 3 }

    /// One chunk of `ms` milliseconds at loudness `level` (RMS, 0...1).
    public mutating func push(level: Float, ms: Double) -> Event? {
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

public struct SSEEvent: Equatable, Sendable {
    public var event: String
    public var data: String

    public init(event: String, data: String) {
        self.event = event
        self.data = data
    }

    /// The data as a JSON object, or empty if it isn't one.
    public var json: [String: Any] {
        (try? JSONSerialization.jsonObject(with: Data(data.utf8))) as? [String: Any] ?? [:]
    }
}

/// Reads `event:` / `data:` lines byte by byte, so chunks may split anywhere. An event is
/// dispatched on a blank line; several `data:` lines join with newlines.
public struct SSEParser {
    private var line: [UInt8] = []
    private var event = ""
    private var data: [String] = []

    public init() {}

    public mutating func push(_ byte: UInt8) -> SSEEvent? {
        guard byte == 0x0A else {
            line.append(byte)
            return nil
        }
        if line.last == 0x0D { line.removeLast() }
        let text = String(decoding: line, as: UTF8.self)
        line.removeAll(keepingCapacity: true)
        return take(text)
    }

    public mutating func feed<S: Sequence>(_ bytes: S) -> [SSEEvent] where S.Element == UInt8 {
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
