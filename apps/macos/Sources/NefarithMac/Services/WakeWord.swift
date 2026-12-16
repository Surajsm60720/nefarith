import AppKit
import AVFoundation
import Speech
import TalkCore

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
