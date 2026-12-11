import AVFoundation
import Foundation
import TalkCore

/// "Talk over her to interrupt" on the iPhone. On by default with wired headphones; on the phone's
/// speaker off unless "On the iPhone speaker too" is on (the echo canceller makes her sound thinner
/// and quieter); with Bluetooth (AirPods) off unless "With Bluetooth headphones too" is on.
/// Kept natively, so the Action button's conversations follow it without the app's screens.
enum TalkOverSettings {
    private static let onKey = "nef.talkOver"
    private static let speakerKey = "nef.talkOverSpeaker"
    private static let bluetoothKey = "nef.talkOverBluetooth"

    static var on: Bool {
        get { UserDefaults.standard.object(forKey: onKey) as? Bool ?? true }
        set { UserDefaults.standard.set(newValue, forKey: onKey) }
    }

    /// The phone's speaker. Before this had a switch of its own, "Talk over her" covered the speaker
    /// too: an owner who saved that switch on keeps it on the speaker; everyone else starts off.
    static var speaker: Bool {
        get {
            let saved = UserDefaults.standard
            if let value = saved.object(forKey: speakerKey) as? Bool { return value }
            return TalkOverMode.speakerDefault(savedOn: saved.object(forKey: onKey) as? Bool)
        }
        set { UserDefaults.standard.set(newValue, forKey: speakerKey) }
    }

    static var bluetooth: Bool {
        get { UserDefaults.standard.object(forKey: bluetoothKey) as? Bool ?? false }
        set { UserDefaults.standard.set(newValue, forKey: bluetoothKey) }
    }

    /// Where her voice comes out now.
    static func route() -> TalkOverRoute {
        let ports = AVAudioSession.sharedInstance().currentRoute.outputs.map(\.portType)
        if ports.contains(where: { [.bluetoothA2DP, .bluetoothHFP, .bluetoothLE].contains($0) }) { return .bluetooth }
        if ports.contains(where: { [.headphones, .usbAudio].contains($0) }) { return .wired }
        if ports.contains(where: { [.builtInSpeaker, .builtInReceiver].contains($0) }) { return .speaker }
        return .other
    }

    /// For the diagnostics log: what the session's route is made of right now.
    static func describeRoute() -> String {
        let route = AVAudioSession.sharedInstance().currentRoute
        let outs = route.outputs.map { "\($0.portType.rawValue)" }.joined(separator: ",")
        let ins = route.inputs.map { "\($0.portType.rawValue)" }.joined(separator: ",")
        return "out=\(outs) in=\(ins)"
    }
}

/// The lock as the screens last saw it (`GET /api/lock`). While it's on and this phone isn't
/// unlocked, an interruption isn't sent with the next message (the hub answers 423 for a chat
/// with private things in it), and reminder notifications carry no words.
enum LockMirror {
    private static let onKey = "nef.lock.on"
    private static let unlockedKey = "nef.lock.unlocked"

    static var on: Bool {
        get { UserDefaults.standard.bool(forKey: onKey) }
        set { UserDefaults.standard.set(newValue, forKey: onKey) }
    }

    static var unlocked: Bool {
        get { UserDefaults.standard.bool(forKey: unlockedKey) }
        set { UserDefaults.standard.set(newValue, forKey: unlockedKey) }
    }

    /// Private things are hidden from this phone right now.
    static var hidesPrivate: Bool { on && !unlocked }
}

/// One chunk of mic audio at 16 kHz mono, stamped with when it was captured (host seconds).
struct MicChunk: Sendable {
    var samples: [Float]
    var at: Double
}

/// The mic for talking over her. On the phone's speaker it is one engine that also plays her,
/// with Apple's voice processing on its input, so the echo canceller has her as its reference:
/// `engine` is handed to the reply player. With headphones it opens only the mic.
///
/// Voice processing may report several identical input channels: only channel 0 is used. It can
/// also stop the engine shortly after starting (a configuration change): that restarts it.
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
            if #available(iOS 17.0, *) {
                input.voiceProcessingOtherAudioDuckingConfiguration = .init(enableAdvancedDucking: true, duckingLevel: .min)
            }
            // The output side has to be part of the graph for the canceller to have a reference.
            _ = engine.mainMixerNode
        }
        do {
            try installTap()
            engine.prepare()
            try engine.start()
        } catch {
            input.removeTap(onBus: 0)
            if voiceProcessing { try? input.setVoiceProcessingEnabled(false) }
            continuation.finish()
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
        TalkDiagnostics.log("talk-over: audio configuration changed (running \(engine.isRunning))")
        if !engine.isRunning {
            // The input format may have changed: put the tap back to match it.
            engine.inputNode.removeTap(onBus: 0)
            do {
                try installTap()
                try engine.start()
                TalkDiagnostics.log("talk-over: restarted")
            } catch {
                TalkDiagnostics.log("talk-over: restart failed: \(error.localizedDescription)")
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
    private static func tap(mono: AVAudioFormat, resampler: AudioResampler, sink: AsyncStream<MicChunk>.Continuation?) -> AVAudioNodeTapBlock {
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

    /// What the reply player's output tap does with each buffer: the stage's mouth, and (talk-over)
    /// her level for the detector. Built outside the main actor: it runs on the audio thread.
    static func outputTap(levels: PlaybackLevels?) -> @Sendable (AVAudioPCMBuffer) -> Void {
        { buffer in
            MouthBus.shared.push(buffer)
            guard let levels, let data = buffer.floatChannelData?[0], buffer.frameLength > 0 else { return }
            let n = Int(buffer.frameLength)
            var sum: Float = 0
            for i in 0..<n { sum += data[i] * data[i] }
            levels.add(at: AVAudioTime.seconds(forHostTime: mach_absolute_time()), db: TalkOverDetector.db(rms: sqrt(sum / Float(n))))
        }
    }
}
