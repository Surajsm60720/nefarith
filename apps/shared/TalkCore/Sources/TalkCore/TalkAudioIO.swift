import AVFoundation

/// The audio ends of native talk: format conversion, the mic, and reply playback.

/// Where the core writes its few diagnostics; each app points it at its own log.
public enum TalkLog {
    nonisolated(unsafe) public static var write: @Sendable (String) -> Void = { print("[talk] \($0)") }
}

/// Wraps AVAudioConverter for streaming use: rate, channel count and sample type in one go.
public final class AudioResampler: @unchecked Sendable {
    public static let mono16k = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: Double(WAV.sampleRate), channels: 1, interleaved: false)!

    private let converter: AVAudioConverter
    private let output: AVAudioFormat

    public init?(from input: AVAudioFormat, to output: AVAudioFormat) {
        guard let converter = AVAudioConverter(from: input, to: output) else { return nil }
        converter.downmix = true
        self.converter = converter
        self.output = output
    }

    /// Converts one buffer. `endOfStream` flushes what the converter holds back.
    public func convert(_ buffer: AVAudioPCMBuffer, endOfStream: Bool = false) -> AVAudioPCMBuffer? {
        let ratio = output.sampleRate / buffer.format.sampleRate
        let capacity = AVAudioFrameCount(Double(buffer.frameLength) * ratio) + 1024
        guard let out = AVAudioPCMBuffer(pcmFormat: output, frameCapacity: capacity) else { return nil }
        var given = false
        var error: NSError?
        let status = converter.convert(to: out, error: &error) { _, inputStatus in
            if given {
                inputStatus.pointee = endOfStream ? .endOfStream : .noDataNow
                return nil
            }
            given = true
            inputStatus.pointee = .haveData
            return buffer
        }
        guard status != .error, error == nil else { return nil }
        return out
    }
}

/// The Mac's microphone, converted to 16 kHz mono float in the tap. Built and driven from
/// the main actor, but the tap runs on Core Audio's thread, so its block is made outside it.
public final class MicCapture: @unchecked Sendable {
    private let engine = AVAudioEngine()
    private var running = false

    public init() {}

    public struct Unavailable: Error, LocalizedError {
        public init() {}
        public var errorDescription: String? { "No microphone input" }
    }

    public func start(_ sink: AsyncStream<[Float]>.Continuation) throws {
        let input = engine.inputNode
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0, let resampler = AudioResampler(from: format, to: AudioResampler.mono16k) else {
            throw Unavailable()
        }
        input.installTap(onBus: 0, bufferSize: 2048, format: format, block: Self.tap(resampler, sink))
        do {
            try engine.start()
            running = true
        } catch {
            input.removeTap(onBus: 0)
            throw error
        }
    }

    public func stop() {
        guard running else { return }
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
        running = false
    }

    nonisolated private static func tap(_ resampler: AudioResampler, _ sink: AsyncStream<[Float]>.Continuation) -> AVAudioNodeTapBlock {
        { buffer, _ in
            guard let out = resampler.convert(buffer), out.frameLength > 0, let data = out.floatChannelData?[0] else { return }
            sink.yield(Array(UnsafeBufferPointer(start: data, count: Int(out.frameLength))))
        }
    }
}

/// Plays her reply: PCM chunks and decoded files scheduled back to back on one player node,
/// so clips run together. The engine starts with the first buffer and stops with `stop()`.
/// When the voice renders slower than real time and the queue runs dry, the next piece waits
/// a growing lead (`Rebuffer`) so the rest plays in long runs instead of a gap at every piece,
/// and fades in so the restart doesn't click.
@MainActor
public final class ReplyPlayer {
    private let engine: AVAudioEngine
    /// False when the engine is someone else's (the Mac's talk-over engine, which also holds the
    /// mic): this player then starts it if needed but never stops it.
    private let ownsEngine: Bool
    private let node = AVAudioPlayerNode()
    private let format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 24_000, channels: 1, interleaved: false)!
    private var started = false
    private var outstanding = 0
    private var waiters: [CheckedContinuation<Void, Never>] = []
    private var resamplers: [Double: AudioResampler] = [:]
    private var rebuffer = Rebuffer()
    /// Buffers scheduled so far: the first one isn't an underrun.
    private var scheduled = 0

    /// The wait put before the most recent buffer because the queue had run dry (0 when it was
    /// queued in time). Callers that time captions add it to "now".
    public private(set) var lastStartDelay: Double = 0
    /// Times the queue ran dry while she spoke.
    public var underruns: Int { rebuffer.underruns }

    public init() {
        engine = AVAudioEngine()
        ownsEngine = true
        engine.attach(node)
        engine.connect(node, to: engine.mainMixerNode, format: format)
    }

    /// Plays through `engine`, which the caller owns and keeps running (its mic may be open).
    public init(sharing engine: AVAudioEngine) {
        self.engine = engine
        ownsEngine = false
        engine.attach(node)
        engine.connect(node, to: engine.mainMixerNode, format: format)
    }

    /// Her loudness, 0...1: lowered while the owner talks over her.
    public var volume: Float {
        get { node.volume }
        set { node.volume = newValue }
    }

    /// Done with a shared engine: stops and takes the player's node out of it.
    public func release() {
        stop()
        onOutput(nil)
        if !ownsEngine { engine.detach(node) }
    }

    /// The shared engine stopped and started again (a configuration change): carry on playing.
    public func engineRestarted() {
        guard started, engine.isRunning else { return }
        node.play()
    }

    /// 16-bit little-endian mono at `rate`. True once something is scheduled.
    public func schedulePCM(_ bytes: [UInt8], rate: Double) -> Bool {
        let frames = bytes.count / 2
        guard frames > 0, let source = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: rate, channels: 1, interleaved: false),
              let buffer = AVAudioPCMBuffer(pcmFormat: source, frameCapacity: AVAudioFrameCount(frames)),
              let out = buffer.floatChannelData?[0] else { return false }
        bytes.withUnsafeBytes { raw in
            for i in 0..<frames {
                let v = Int16(littleEndian: raw.loadUnaligned(fromByteOffset: i * 2, as: Int16.self))
                out[i] = Float(v) / 32_768
            }
        }
        buffer.frameLength = AVAudioFrameCount(frames)
        if rate == format.sampleRate { return schedule(buffer) }
        let resampler = resamplers[rate] ?? AudioResampler(from: source, to: format)
        resamplers[rate] = resampler
        guard let converted = resampler?.convert(buffer) else { return false }
        return schedule(converted)
    }

    /// A whole clip (cloud voices send MP3; a reminder's line comes as WAV): decoded through a
    /// temporary file named for its type.
    public func scheduleFile(_ data: Data, fileExtension: String = "mp3") -> Bool {
        let url = FileManager.default.temporaryDirectory.appending(path: "nef-clip-\(UUID().uuidString).\(fileExtension)")
        defer { try? FileManager.default.removeItem(at: url) }
        guard (try? data.write(to: url)) != nil,
              let file = try? AVAudioFile(forReading: url),
              let buffer = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: AVAudioFrameCount(file.length)),
              (try? file.read(into: buffer)) != nil,
              let resampler = AudioResampler(from: file.processingFormat, to: format),
              let converted = resampler.convert(buffer, endOfStream: true) else {
            TalkLog.write("couldn't decode a \(data.count)-byte clip")
            return false
        }
        return schedule(converted)
    }

    private func schedule(_ buffer: AVAudioPCMBuffer) -> Bool {
        guard buffer.frameLength > 0 else { return false }
        if !started {
            do {
                if !engine.isRunning { try engine.start() }
            } catch {
                TalkLog.write("playback failed: \(error.localizedDescription)")
                return false
            }
            node.play()
            started = true
        }
        // Everything queued so far has been heard: she has gone quiet mid-reply.
        let dry = scheduled > 0 && outstanding == 0
        var when: AVAudioTime?
        lastStartDelay = 0
        if scheduled == 0 || dry, let samples = buffer.floatChannelData?[0] {
            Rebuffer.fadeIn(UnsafeMutableBufferPointer(start: samples, count: Int(buffer.frameLength)), rate: buffer.format.sampleRate)
        }
        if dry {
            let lead = rebuffer.ranDry()
            let now = AVAudioTime.seconds(forHostTime: mach_absolute_time())
            when = AVAudioTime(hostTime: AVAudioTime.hostTime(forSeconds: now + lead))
            lastStartDelay = lead
        }
        scheduled += 1
        outstanding += 1
        node.scheduleBuffer(buffer, at: when, options: [], completionCallbackType: .dataPlayedBack, completionHandler: Self.played { [weak self] in
            self?.bufferPlayed()
        })
        return true
    }

    /// Waits until everything scheduled so far has been heard.
    public func drain() async {
        guard outstanding > 0 else { return }
        await withCheckedContinuation { waiters.append($0) }
    }

    /// Hands every buffer the speaker is about to play to `block` (on the audio thread), for
    /// lip sync from what is actually sounding. Nil removes it.
    public func onOutput(_ block: (@Sendable (AVAudioPCMBuffer) -> Void)?) {
        let mixer = engine.mainMixerNode
        mixer.removeTap(onBus: 0)
        guard let block else { return }
        mixer.installTap(onBus: 0, bufferSize: 1024, format: mixer.outputFormat(forBus: 0), block: Self.outputTap(block))
    }

    /// Built outside the main actor: the tap runs on Core Audio's thread.
    nonisolated private static func outputTap(_ block: @escaping @Sendable (AVAudioPCMBuffer) -> Void) -> AVAudioNodeTapBlock {
        { buffer, _ in block(buffer) }
    }

    public func stop() {
        if started {
            node.stop()
            if ownsEngine { engine.stop() }
            started = false
        }
        outstanding = 0
        // What comes next starts afresh, quick to start.
        scheduled = 0
        rebuffer = Rebuffer()
        lastStartDelay = 0
        let waiting = waiters
        waiters.removeAll()
        waiting.forEach { $0.resume() }
    }

    private func bufferPlayed() {
        guard outstanding > 0 else { return }
        outstanding -= 1
        if outstanding == 0 {
            let waiting = waiters
            waiters.removeAll()
            waiting.forEach { $0.resume() }
        }
    }

    /// Built outside the main actor: the player calls it on its own thread.
    nonisolated private static func played(_ done: @escaping @MainActor @Sendable () -> Void) -> @Sendable (AVAudioPlayerNodeCompletionCallbackType) -> Void {
        { _ in Task { @MainActor in done() } }
    }
}
