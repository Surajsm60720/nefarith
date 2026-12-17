import AVFoundation
import CoreAudio
import Foundation
import TalkCore

// MARK: - When talk-over is on

/// "Talk over her to interrupt" (Settings › Voice). With headphones her voice can't reach the mic,
/// so it's on by default. On the Mac's own speakers it needs Apple's voice processing to cancel
/// her echo; that's on by default too (the owner tried it on the built-in speakers), and
/// "On the Mac's speakers too" turns it off.
enum TalkOverMode: Equatable, Sendable {
    case off
    /// Headphones or earphones: the mic hears only the room, no echo cancelling needed.
    case headphones
    /// The Mac's speakers: one engine plays her and opens the mic with voice processing.
    case speakers

    nonisolated static func choose(enabled: Bool, speakersToo: Bool, headphones: Bool?, voiceOn: Bool, testing: Bool) -> TalkOverMode {
        guard enabled, voiceOn, !testing else { return .off }
        if headphones == true { return .headphones }
        return speakersToo ? .speakers : .off
    }

    var voiceProcessing: Bool { self == .speakers }

    /// Whether the main window's page may let the owner talk over her (the page's own detector, when
    /// they talk through the window's mic): the rule `choose` uses, without voices or testing, which
    /// the page knows for itself.
    nonisolated static func pageAllows(enabled: Bool, speakersToo: Bool, headphones: Bool?) -> Bool {
        choose(enabled: enabled, speakersToo: speakersToo, headphones: headphones, voiceOn: true, testing: false) != .off
    }

    /// The page's native command: `{"type":"talkOver","on":…}`.
    nonisolated static func pageCommand(on: Bool) -> String {
        #"{"type":"talkOver","on":\#(on)}"#
    }
}

// MARK: - The detector

/// Tells the owner's voice from hers while she speaks, frame by frame (10 ms), from the mic level
/// and her own playback level. From tmp/duplex-spike (built-in speakers, voice processing):
///
/// - the floor is the 30th percentile of the last 2 s of mic frames (robust to the echo
///   suppressor's dips); digital silence (under −100 dB) doesn't count;
/// - a frame is speech when the mic is over both `floor + 12 dB` and her held playback level
///   `− 20 dB` (held over a window around the frame, since the echo arrives late). Her level is
///   measured after her volume, so while she's ducked the bar drops with her;
/// - 300 ms of speech (gaps up to 150 ms bridged) ducks her to 40%;
/// - once ducked, 600 ms of voiced frames within the last 1.2 s (gaps not counted) holds her: she
///   goes silent (muted, still running) while the mic is checked without her voice in the room.
///   It isn't one unbroken run: the canceller suppresses the mic while both talk, so the owner's
///   speech arrives in pieces with gaps over 150 ms;
/// - held, the first 200 ms don't count (her echo dies away), then 150 ms of speech within the next
///   400 ms cuts her off. Without it the sound was her own echo (17 Dec, on the iPhone: her
///   "Honestly?" came back through the speaker and was sent as the owner's turn; the Mac had the
///   same rule): she comes back at full and the bar goes up 6 dB for the rest of the reply (twice
///   at most). The same rules as the iPhone (apps/ios/Modules/Talk/ios/TalkOverPure.swift) and the
///   page (apps/web/src/bargeIn.ts);
/// - 500 ms of quiet while ducked brings her back to full.
///
/// Re-checked offline on 103 s of her speech alone (tmp/duplex-spike/recheck.py): no ducks, no cuts.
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
        var floorFrames = 200
        var floorQuantile = 0.3
    }

    /// `hold`: mute her now and check; `cut`: they're really talking; `resume`: it was her echo
    /// (or a short sound), back to full.
    enum Event: Equatable, Sendable { case duck, hold, cut, resume, restore }

    nonisolated static let frameMs: Double = 10
    nonisolated static let frameSamples = WAV.sampleRate / 100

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

    init(tuning: Tuning = Tuning()) {
        self.tuning = tuning
        window.reserveCapacity(tuning.floorFrames)
    }

    /// Whether a frame counts as the owner speaking, with the floor as it was before it.
    func isSpeech(micDb: Float, playbackDb: Float) -> Bool {
        guard micDb > -100 else { return false }
        let raised = Float(raises) * tuning.raiseDb
        var threshold = floorDb + tuning.floorOverDb + raised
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

    /// How long since they started talking, from the start of the run that ducked her: what to keep
    /// of the mic when they cut her off.
    private(set) var spokenMs: Double = 0

    /// Level of a frame in dBFS.
    nonisolated static func db(_ samples: ArraySlice<Float>) -> Float {
        guard !samples.isEmpty else { return -120 }
        var sum: Float = 0
        for x in samples { sum += x * x }
        return 20 * log10(max(sqrt(sum / Float(samples.count)), 1e-7))
    }

    nonisolated static func db(rms: Float) -> Float { 20 * log10(max(rms, 1e-7)) }
}

/// Her playback level over time, from what the player renders (audio thread) to the detector.
final class PlaybackLevels: @unchecked Sendable {
    private let lock = NSLock()
    private var entries: [(at: Double, db: Float)] = []
    /// The echo arrives after the render, by the output and input latency and the room: the level
    /// held over this window around a mic frame's time is what that frame may hear of her.
    nonisolated static let holdBefore: Double = 0.15
    nonisolated static let holdAfter: Double = 0.12

    nonisolated init() {}

    nonisolated func add(at seconds: Double, db: Float) {
        lock.lock()
        entries.append((seconds, db))
        if entries.count > 400 { entries.removeFirst(entries.count - 300) }
        lock.unlock()
    }

    /// The loudest she was around `seconds` (host time), or −120 when she was silent.
    nonisolated func held(at seconds: Double) -> Float {
        lock.lock()
        defer { lock.unlock() }
        var best: Float = -120
        for entry in entries.reversed() {
            if entry.at < seconds - Self.holdBefore { break }
            if entry.at <= seconds + Self.holdAfter { best = max(best, entry.db) }
        }
        return best
    }

    nonisolated func clear() {
        lock.lock()
        entries.removeAll()
        lock.unlock()
    }
}

/// The last few seconds of mic audio. When the owner talks over her, the turn that follows starts
/// with what they said since they began, plus ~400 ms before it, so the first words reach
/// speech-to-text.
struct RecentMic: Equatable, Sendable {
    nonisolated static let preRollSeconds = 0.4
    private(set) var samples: [Float] = []
    let capacity: Int

    init(seconds: Double = 4) { capacity = Int(Double(WAV.sampleRate) * seconds) }

    mutating func push(_ chunk: [Float]) {
        samples.append(contentsOf: chunk)
        if samples.count > capacity + WAV.sampleRate / 2 { samples.removeFirst(samples.count - capacity) }
    }

    /// The last `seconds` (all of it, if there's less).
    func tail(_ seconds: Double) -> [Float] {
        let count = min(samples.count, min(capacity, Int(seconds * Double(WAV.sampleRate))))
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
    nonisolated static func build(marks: [ClipMark], speechIds: [String], now: Double) -> InterruptPayload? {
        guard !speechIds.isEmpty else { return nil }
        let played = marks.filter { ($0.startsAt ?? .infinity) <= now }
        let cut = played.last?.speechId ?? speechIds.first!
        let from = speechIds.firstIndex(of: cut) ?? 0
        let ids = Array(speechIds[from...].prefix(50))
        let heard = played.filter { $0.speechId == cut }.sorted { $0.index < $1.index }
            .map { $0.text.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
            .joined(separator: " ")
        return InterruptPayload(speechIds: ids, heardText: String(heard.prefix(20_000)))
    }

    /// `x-nef-interrupted`: encodeURIComponent(JSON.stringify({speechIds, heardText})).
    nonisolated var header: String {
        let body: [String: Any] = ["speechIds": speechIds, "heardText": heardText]
        let data = (try? JSONSerialization.data(withJSONObject: body, options: [.sortedKeys])) ?? Data("{}".utf8)
        return HeaderText.encode(String(decoding: data, as: UTF8.self))
    }
}

// MARK: - The mic while she speaks

/// One chunk of mic audio at 16 kHz mono, stamped with when it was captured (host seconds).
struct MicChunk: Sendable {
    var samples: [Float]
    var at: Double
}

/// The mic for talking over her. With voice processing (the Mac's speakers) it is one engine that
/// also plays her, so Apple's echo canceller hears what she says: `engine` is handed to the reply
/// player. Without it (headphones), it opens only the mic, preferring the Mac's built-in mic when
/// the headphones are Bluetooth, so AirPods keep playing her in full quality instead of dropping to
/// their call mode.
///
/// Voice processing often reports 5–7 identical input channels: only channel 0 is used. It also
/// stops the engine about a second after starting (a configuration change): that restarts it.
/// Other apps' sound is ducked as little as the system allows.
final class DuplexMic: @unchecked Sendable {
    let engine = AVAudioEngine()
    let voiceProcessing: Bool
    /// Called after the engine restarted itself (the reply player resumes).
    var onRestart: (@MainActor () -> Void)?
    private var observer: NSObjectProtocol?
    private var continuation: AsyncStream<MicChunk>.Continuation?
    private var running = false

    init(voiceProcessing: Bool) {
        self.voiceProcessing = voiceProcessing
    }

    /// Starts the mic; chunks arrive on the returned stream.
    func start() throws -> AsyncStream<MicChunk> {
        let (stream, continuation) = AsyncStream<MicChunk>.makeStream(bufferingPolicy: .bufferingNewest(200))
        self.continuation = continuation
        let input = engine.inputNode
        if voiceProcessing {
            try input.setVoiceProcessingEnabled(true)
            // Leave other apps' sound alone as far as voice processing allows.
            input.voiceProcessingOtherAudioDuckingConfiguration = .init(enableAdvancedDucking: true, duckingLevel: .min)
            // The output side has to be part of the graph for the canceller to have a reference.
            _ = engine.mainMixerNode
        } else if let builtIn = Self.builtInMicIfOutputIsBluetooth(), let unit = input.audioUnit {
            var device = builtIn
            AudioUnitSetProperty(unit, kAudioOutputUnitProperty_CurrentDevice, kAudioUnitScope_Global, 0, &device, UInt32(MemoryLayout<AudioDeviceID>.size))
        }
        try installTap()
        engine.prepare()
        do {
            try engine.start()
        } catch {
            input.removeTap(onBus: 0)
            if voiceProcessing { try? input.setVoiceProcessingEnabled(false) }
            throw error
        }
        running = true
        observer = NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main) { [weak self] _ in
            self?.configurationChanged()
        }
        return stream
    }

    private func installTap() throws {
        let input = engine.inputNode
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0,
              let mono = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: format.sampleRate, channels: 1, interleaved: false),
              let resampler = AudioResampler(from: mono, to: AudioResampler.mono16k) else {
            throw MicCapture.Unavailable()
        }
        input.installTap(onBus: 0, bufferSize: AVAudioFrameCount(format.sampleRate / 50), format: format, block: Self.tap(mono: mono, resampler: resampler, sink: continuation))
    }

    private func configurationChanged() {
        guard running else { return }
        NativeTalk.log("talk-over: audio configuration changed (running \(engine.isRunning))")
        if !engine.isRunning {
            // The input format may have changed: put the tap back to match it.
            engine.inputNode.removeTap(onBus: 0)
            do {
                try installTap()
                try engine.start()
                NativeTalk.log("talk-over: restarted")
            } catch {
                NativeTalk.log("talk-over: restart failed: \(error.localizedDescription)")
                return
            }
        }
        let restart = onRestart
        Task { @MainActor in restart?() }
    }

    func stop() {
        guard running else { return }
        running = false
        if let observer { NotificationCenter.default.removeObserver(observer) }
        observer = nil
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
        if voiceProcessing { try? engine.inputNode.setVoiceProcessingEnabled(false) }
        continuation?.finish()
        continuation = nil
    }

    /// Built outside any actor: Core Audio calls it on its own thread. Channel 0 only.
    nonisolated private static func tap(mono: AVAudioFormat, resampler: AudioResampler, sink: AsyncStream<MicChunk>.Continuation?) -> AVAudioNodeTapBlock {
        { buffer, when in
            let frames = buffer.frameLength
            guard frames > 0, let source = buffer.floatChannelData?[0],
                  let single = AVAudioPCMBuffer(pcmFormat: mono, frameCapacity: frames),
                  let target = single.floatChannelData?[0] else { return }
            target.update(from: source, count: Int(frames))
            single.frameLength = frames
            guard let out = resampler.convert(single), out.frameLength > 0, let data = out.floatChannelData?[0] else { return }
            let at = when.isHostTimeValid ? AVAudioTime.seconds(forHostTime: when.hostTime) : AVAudioTime.seconds(forHostTime: mach_absolute_time())
            sink?.yield(MicChunk(samples: Array(UnsafeBufferPointer(start: data, count: Int(out.frameLength))), at: at))
        }
    }

    /// Her level as the player renders it, into `levels` (the player's output tap).
    nonisolated static func levelTap(_ levels: PlaybackLevels) -> @Sendable (AVAudioPCMBuffer) -> Void {
        { buffer in
            guard let data = buffer.floatChannelData?[0], buffer.frameLength > 0 else { return }
            let n = Int(buffer.frameLength)
            var sum: Float = 0
            for i in 0..<n { sum += data[i] * data[i] }
            let db = TalkOverDetector.db(rms: sqrt(sum / Float(n)))
            levels.add(at: AVAudioTime.seconds(forHostTime: mach_absolute_time()), db: db)
        }
    }

    // MARK: Devices

    /// The built-in mic, when the default output is Bluetooth (AirPods and the like).
    nonisolated static func builtInMicIfOutputIsBluetooth() -> AudioDeviceID? {
        guard let output = defaultDevice(kAudioHardwarePropertyDefaultOutputDevice),
              let transport = uint32(output, kAudioDevicePropertyTransportType),
              transport == kAudioDeviceTransportTypeBluetooth || transport == kAudioDeviceTransportTypeBluetoothLE else { return nil }
        return allDevices().first { device in
            uint32(device, kAudioDevicePropertyTransportType) == kAudioDeviceTransportTypeBuiltIn && hasInput(device)
        }
    }

    nonisolated private static func defaultDevice(_ selector: AudioObjectPropertySelector) -> AudioDeviceID? {
        var address = AudioObjectPropertyAddress(mSelector: selector, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
        var device = AudioDeviceID(kAudioObjectUnknown)
        var size = UInt32(MemoryLayout<AudioDeviceID>.size)
        guard AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &size, &device) == noErr, device != kAudioObjectUnknown else { return nil }
        return device
    }

    nonisolated private static func allDevices() -> [AudioDeviceID] {
        var address = AudioObjectPropertyAddress(mSelector: kAudioHardwarePropertyDevices, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
        var size: UInt32 = 0
        guard AudioObjectGetPropertyDataSize(AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &size) == noErr else { return [] }
        var devices = [AudioDeviceID](repeating: 0, count: Int(size) / MemoryLayout<AudioDeviceID>.size)
        guard AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &size, &devices) == noErr else { return [] }
        return devices
    }

    nonisolated private static func hasInput(_ device: AudioDeviceID) -> Bool {
        var address = AudioObjectPropertyAddress(mSelector: kAudioDevicePropertyStreamConfiguration, mScope: kAudioDevicePropertyScopeInput, mElement: kAudioObjectPropertyElementMain)
        var size: UInt32 = 0
        guard AudioObjectGetPropertyDataSize(device, &address, 0, nil, &size) == noErr, size > 0 else { return false }
        let list = UnsafeMutableRawPointer.allocate(byteCount: Int(size), alignment: MemoryLayout<AudioBufferList>.alignment)
        defer { list.deallocate() }
        guard AudioObjectGetPropertyData(device, &address, 0, nil, &size, list) == noErr else { return false }
        let buffers = UnsafeMutableAudioBufferListPointer(list.assumingMemoryBound(to: AudioBufferList.self))
        return buffers.contains { $0.mNumberChannels > 0 }
    }

    nonisolated private static func uint32(_ device: AudioDeviceID, _ selector: AudioObjectPropertySelector) -> UInt32? {
        var address = AudioObjectPropertyAddress(mSelector: selector, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
        var value: UInt32 = 0
        var size = UInt32(MemoryLayout<UInt32>.size)
        guard AudioObjectGetPropertyData(device, &address, 0, nil, &size, &value) == noErr else { return nil }
        return value
    }
}
