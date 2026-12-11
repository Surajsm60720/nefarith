import AVFoundation
import TalkCore
import AppKit
import TalkCore
import Observation

/// Something to tell the owner in the pill after a native talk didn't go through.
enum TalkNotice: Equatable, Sendable {
    case micDenied, hubDown, unheard, busy, voicesStarting, failed
    /// The owner chose "Mostly type": speech recognition is off, so talking can't be heard.
    case listeningOff
    /// A companion was asked to change another app's window, and Accessibility isn't allowed.
    case accessibilityDenied
    /// An app or window change didn't happen ("TextEdit didn't quit"): she may have said it did.
    case windowTrouble(String)

    var text: String {
        switch self {
        case .micDenied: "Allow the microphone in System Settings"
        case .hubDown: "Can't reach the hub"
        case .unheard: "Didn't catch that"
        case .busy: "She's still answering"
        case .voicesStarting: "Voices are still starting"
        case .listeningOff: "Talking is off in Settings › Voice"
        case .failed: "Something went wrong"
        case .accessibilityDenied: "Allow Accessibility to control windows"
        case .windowTrouble(let text): text
        }
    }

    /// Shown even with the Nefarith window in front: it's about what she just did on the Mac.
    var showsOverTheatre: Bool {
        switch self {
        case .accessibilityDenied, .windowTrouble: true
        default: false
        }
    }

    /// The pill's button, if this notice has something to fix.
    var actionTitle: String? { self == .micDenied || self == .accessibilityDenied ? "Open Settings" : nil }

    var seconds: Double {
        switch self {
        case .micDenied, .accessibilityDenied: 8
        case .windowTrouble: 6
        default: 3.5
        }
    }
}

/// Talking with the window closed, like Siri: listen on the Mac's mic, send the clip to the
/// hub's `/listen`, read the turn's SSE, and play her spoken reply. Drives `model.presence`,
/// `model.micLevel` and `model.onStage`, so the menu bar item and the pill follow along.
///
/// Nothing runs while idle: the capture engine stops as soon as the clip is taken, the
/// playback engine as soon as she's done.
///
/// Hands-free (`prefs.keepListening`, on by default): after she answers, it listens again, and
/// keeps going until the owner goes quiet for 8 seconds, presses Escape, or presses the shortcut
/// while talking (which sends that turn and stops after her answer). The mic is never open while
/// her reply plays, and opens a beat after it ends, so her own voice can't start the next turn.
/// The rules are `ConversationLoop` in `TalkAudio.swift`.
///
/// A wake phrase ("Hey Yuri", `WakeWord.swift`) starts a session with the mic stream the phrase
/// was heard on, so nothing said after it is lost.
///
/// Test hook: with `NEF_TALK_TEST_WAV=/path/to.wav` in the environment, the clip comes from
/// that file instead of the mic (paced like live audio); the rest runs unchanged. Several
/// comma-separated files are used one per turn; `NEF_TALK_TEST_TURNS=N` repeats the last file
/// up to N turns. After that, silence, so a hands-free session ends on its own.
@MainActor
@Observable
final class NativeTalk {
    enum Phase: Equatable { case idle, listening, thinking, speaking }

    private(set) var phase: Phase = .idle

    private let model: AppModel
    /// Opens a native screen the companion asked for (`action` events).
    var openView: (String) -> Void = { _ in }
    /// Nefarith's own main window, for a window change aimed at it.
    var ownWindow: () -> NSWindow? = { nil }
    /// A turn finished: the theatre should reload the open chat.
    var turnFinished: () -> Void = {}
    /// The stage is front and key: hands-free hands over to the page's own conversation mode.
    var pageHasFocus: () -> Bool = { false }

    private var generation = 0
    private var addressed: Companion?
    /// The chat this session talks in, once known; every turn of a session stays in it.
    private var thread: String?
    private var loop = ConversationLoop(handsFree: false)
    private var capture: MicCapture?
    /// The wake phrase's mic stream, while a turn is reading from it.
    private var wake: WakeHandoff?
    /// The clip so far may be only the wake phrase ("Hey Yuri", then a pause).
    private var wakePhraseOnly = false
    /// How the clip being heard started, for the hub (`x-nef-trigger`): "push" when the owner pressed
    /// the shortcut for it, "wake" for a wake phrase, "handsfree" for a follow-up the session listened for.
    private var talkTrigger = "handsfree"
    private var feeder: Task<Void, Never>?
    private var chunks: AsyncStream<[Float]>.Continuation?
    private var samples: [Float] = []
    private var vad = VoiceActivity()
    private var lastLevelAt = Date.distantPast
    private var work: Task<Void, Never>?
    private var player: ReplyPlayer?
    private var speechIds: [String] = []
    /// When this turn's queued voice will have played, so the next reply's companion comes on stage when her voice starts.
    private var clock = PlaybackClock()
    /// The companion whose reply is about to be queued: she takes the stage when its first audio sounds.
    private var cue: Companion?
    private var noticeTask: Task<Void, Never>?
    private var noteTask: Task<Void, Never>?
    /// One speaker at a time: false while the owner is using another device (the iPhone), which
    /// then plays her voice. Talking here takes it back (`POST /api/speaker`).
    private(set) var voiceHere = true
    /// The seq of this Mac's own last claim: a `speaker` event from before it is stale.
    private var claimSeq = 0

    private enum Source {
        case mic
        case file(URL)
        /// Debug: quiet, for a hands-free session's test to end in.
        case silence
        case wake(WakeHandoff)
    }

    nonisolated static let testWAVs: [URL] = {
        guard let list = ProcessInfo.processInfo.environment["NEF_TALK_TEST_WAV"], !list.isEmpty else { return [] }
        return list.split(separator: ",").map { URL(fileURLWithPath: String($0)) }
    }()
    nonisolated static let testTurns: Int = {
        Int(ProcessInfo.processInfo.environment["NEF_TALK_TEST_TURNS"] ?? "") ?? testWAVs.count
    }()

    init(model: AppModel) {
        self.model = model
    }

    var isActive: Bool { phase != .idle }

    /// The hub's `speaker` event. Another device was used: whatever plays or listens here stops,
    /// and the pill says where her voice went. Her words still land in the chat.
    func speakerChanged(here: Bool, name: String, seq: Int = .max) {
        guard seq >= claimSeq else { return }
        voiceHere = here
        guard !here, phase != .idle else { return }
        Self.log("speaker moved to \(name.isEmpty ? "another device" : name) while \(phase)")
        // "moved", not a cut-off: a change she was reading back still waits for the yes on the phone.
        cancel(reason: "moved")
        note(name.isEmpty ? "Her voice moved to your other device" : "Her voice moved to \(name)")
    }

    /// Pressing talk here makes this Mac the speaker at once, before anything is said.
    /// Returns the claim's seq.
    nonisolated private static func claimSpeaker() async -> Int? {
        var request = URLRequest(url: Services.hubURL.appending(path: "api/speaker"), timeoutInterval: 5)
        request.httpMethod = "POST"
        request.setValue("macos", forHTTPHeaderField: "x-nef-client")
        guard let (data, _) = try? await URLSession.shared.data(for: request),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
        return (json["seq"] as? NSNumber)?.intValue
    }

    // MARK: Owner actions

    /// The talk shortcut: start, send, cancel or barge in, depending on where we are.
    func toggle(addressing companion: Companion? = nil) {
        switch phase {
        case .idle: start(addressing: companion)
        case .listening:
            // Mid-sentence: send it, and stop after her answer. Before a word: stop now.
            if vad.heard { loop.ownerSent() }
            stopListening()
        case .thinking: cancel()
        case .speaking:
            // Cut in: she stops and the same session listens.
            bargeIn()
            talkTrigger = "push"
            if let companion {
                addressed = companion
                model.onStage = companion
            }
            beginTurn(gen: generation)
        }
    }

    /// A wake phrase was heard: she comes on stage and the turn starts from the phrase's own
    /// mic stream. The caller has already put her on stage.
    func startFromWake(_ handoff: WakeHandoff) {
        guard phase == .idle else { handoff.stop(); return }
        start(addressing: handoff.companion, wake: handoff)
    }

    /// Escape: drop everything, say nothing. `reason` "moved" when her voice went to another device.
    func cancel(reason: String? = nil) {
        if phase != .idle { Self.log("cancelled while \(phase)") }
        let ids = speechIds
        reset()
        if !ids.isEmpty { Task { await Self.stopSpeech(ids, reason: reason) } }
        set(.idle)
        clearNotice()
        clearNote()
    }

    func openMicSettings() {
        NSWorkspace.shared.open(Capability.microphone.settingsURL)
        clearNotice()
    }

    // MARK: Listening

    private func start(addressing companion: Companion?, wake handoff: WakeHandoff? = nil) {
        reset()
        voiceHere = true
        Task { [weak self] in
            if let seq = await Self.claimSpeaker() { self?.claimSeq = max(self?.claimSeq ?? 0, seq) }
        }
        clearNotice()
        clearNote()
        addressed = companion
        thread = nil
        loop = ConversationLoop(handsFree: model.prefs.keepListening, byWake: handoff != nil)
        talkTrigger = handoff == nil ? "push" : "wake"
        if let companion { model.onStage = companion }
        let gen = generation
        if let handoff {
            Self.log("start (wake phrase, \(handoff.companion.rawValue))")
            beginTurn(gen: gen, source: .wake(handoff))
            return
        }
        if !model.prefs.speechRecognition, Self.testWAVs.isEmpty {
            show(.listeningOff)
            return
        }
        if let file = Self.testWAVs.first {
            Self.log("start (test file \(file.lastPathComponent))")
            beginTurn(gen: gen)
            return
        }
        switch AVCaptureDevice.authorizationStatus(for: .audio) {
        case .authorized:
            beginTurn(gen: gen)
        case .notDetermined:
            // The owner pressed the shortcut: asking now is what they'd expect.
            Task {
                let granted = await AVCaptureDevice.requestAccess(for: .audio)
                guard gen == generation else { return }
                model.permissions.refresh()
                if granted { beginTurn(gen: gen) } else { show(.micDenied) }
            }
        default:
            show(.micDenied)
        }
    }

    /// The next turn of the session: the wake stream, a test file, or the mic.
    private func beginTurn(gen: Int, source: Source? = nil) {
        loop.beginTurn()
        model.handsFree = loop.continues
        if let source {
            beginListening(gen: gen, source: source)
        } else if !Self.testWAVs.isEmpty {
            let index = loop.turn - 1
            beginListening(gen: gen, source: index < Self.testTurns ? .file(Self.testWAVs[min(index, Self.testWAVs.count - 1)]) : .silence)
        } else {
            beginListening(gen: gen, source: .mic)
        }
    }

    /// She's finished: listen again once her voice has died away.
    private func listenAgain(gen: Int) {
        guard !pageHasFocus() else {
            Self.log("the stage has focus; hands-free hands over to the page")
            endSession()
            return
        }
        vad = VoiceActivity()
        set(.listening)
        // Nobody pressed anything for this one.
        talkTrigger = "handsfree"
        work = Task { [weak self] in
            try? await Task.sleep(for: ConversationLoop.reopenDelay)
            guard let self, gen == self.generation, self.phase == .listening else { return }
            self.beginTurn(gen: gen)
        }
    }

    private func beginListening(gen: Int, source: Source) {
        samples.removeAll(keepingCapacity: true)
        vad = VoiceActivity()
        vad.waitMs = loop.waitMs
        wakePhraseOnly = false
        let (ownStream, continuation) = AsyncStream<[Float]>.makeStream(bufferingPolicy: .unbounded)
        var stream = ownStream
        switch source {
        case .file(let file):
            chunks = continuation
            feeder = Task.detached { await Self.feed(file: file, into: continuation) }
        case .silence:
            chunks = continuation
            feeder = Task.detached { await Self.feedSilence(into: continuation) }
        case .wake(let handoff):
            continuation.finish()
            wake = handoff
            stream = handoff.stream
        case .mic:
            chunks = continuation
            let mic = MicCapture()
            do {
                try mic.start(continuation)
                capture = mic
            } catch {
                Self.log("mic failed: \(error.localizedDescription)")
                continuation.finish()
                chunks = nil
                endSession(.notice(.failed))
                return
            }
        }
        set(.listening)
        if case .wake(let handoff) = source {
            // What was said since the speech began, the phrase included, goes in first.
            wakePhraseOnly = true
            let step = WAV.sampleRate / 10
            var offset = 0
            while offset < handoff.prefill.count, phase == .listening, gen == generation {
                take(Array(handoff.prefill[offset..<min(offset + step, handoff.prefill.count)]))
                offset += step
            }
            guard phase == .listening, gen == generation else { return }
        }
        work = Task { [weak self] in
            for await chunk in stream {
                guard let self, gen == self.generation, self.phase == .listening else { return }
                self.take(chunk)
            }
            // The source ran dry (end of the test file): send what was heard.
            guard let self, gen == self.generation, self.phase == .listening else { return }
            self.stopListening()
        }
    }

    private func take(_ chunk: [Float]) {
        samples.append(contentsOf: chunk)
        let rms = chunk.withUnsafeBufferPointer(WAV.rms)
        let now = Date()
        if now.timeIntervalSince(lastLevelAt) >= 1.0 / 15 {
            lastLevelAt = now
            // Same feel as the theatre's meter: speech lands around 0.4–0.8.
            model.micLevel = min(1, Double(rms) * 9)
        }
        let ms = Double(chunk.count) * 1000 / Double(WAV.sampleRate)
        switch vad.push(level: rms, ms: ms) {
        case .end?:
            if wakePhraseOnly, let wake {
                wakePhraseOnly = false
                // Just "Hey Yuri" (no words after it, and short: the run-up, the phrase and the
                // pause come to about two seconds): drop it and listen for what they want.
                // Anything longer goes as it is, in case recognition hadn't caught up.
                let seconds = Double(samples.count) / Double(WAV.sampleRate)
                if wake.remainder().trimmingCharacters(in: .whitespaces).isEmpty, seconds < 3 {
                    Self.log("wake phrase alone; listening for the rest")
                    wake.stopRecognizing()
                    samples.removeAll(keepingCapacity: true)
                    vad = VoiceActivity()
                    vad.waitMs = ConversationLoop.followUpWaitMs
                    return
                }
                wake.stopRecognizing()
            }
            stopListening()
        case .max?: stopListening()
        case .idle?:
            endCapture()
            Self.log("nothing said")
            turnEnded(gen: generation, .silent)
        default: break
        }
    }

    /// Stop the mic and send what was heard; nothing heard yet means cancel quietly.
    private func stopListening() {
        endCapture()
        guard vad.heard else {
            Self.log("stopped before speech")
            endSession()
            return
        }
        let seconds = Double(samples.count) / Double(WAV.sampleRate)
        guard seconds >= 0.3 else {
            turnEnded(gen: generation, .unheard)
            return
        }
        let clip = samples.withUnsafeBufferPointer(WAV.int16)
        samples.removeAll()
        let gen = generation
        set(.thinking)
        Self.log(String(format: "sending %.1fs", seconds))
        work = Task { [weak self] in await self?.send(WAV.encode(clip), gen: gen) }
    }

    private func endCapture() {
        capture?.stop()
        capture = nil
        feeder?.cancel()
        feeder = nil
        chunks?.finish()
        chunks = nil
        if let wake {
            self.wake = nil
            wake.stop()
        }
        wakePhraseOnly = false
        model.micLevel = 0
    }

    // MARK: The turn

    private func send(_ wav: Data, gen: Int) async {
        do {
            let thread: String
            if let known = self.thread {
                thread = known
            } else {
                thread = try await Self.currentThread(preferring: model.openThreadID)
                guard gen == generation else { return }
                self.thread = thread
                Self.log("chat \(thread)")
            }
            if let addressed {
                await Self.handOff(thread: thread, to: addressed)
                self.addressed = nil
            }
            guard gen == generation else { return }
            // A screen or camera picture is taken only soon after a message sent from here (MacCapture).
            model.turnSentAt = Date()
            let trigger = talkTrigger
            var response = try await Self.listen(thread: thread, wav: wav, trigger: trigger)
            if case .busy = response.failure {
                // The last turn may still be closing; one more go after a moment.
                try await Task.sleep(for: .milliseconds(1500))
                guard gen == generation else { return }
                model.turnSentAt = Date()
                response = try await Self.listen(thread: thread, wav: wav, trigger: trigger)
            }
            if let failure = response.failure {
                Self.log("listen refused: \(failure)")
                turnEnded(gen: gen, failure == .unheard ? .unheard : .failed(failure))
                return
            }
            guard let bytes = response.bytes else { return }
            try await readTurn(bytes, gen: gen)
        } catch is CancellationError {
            return
        } catch let error as URLError where error.code == .cancelled {
            return
        } catch let error as URLError where [.cannotConnectToHost, .cannotFindHost, .networkConnectionLost, .timedOut].contains(error.code) {
            Self.log("hub unreachable: \(error.localizedDescription)")
            turnEnded(gen: gen, .failed(.hubDown))
        } catch {
            Self.log("turn failed: \(error.localizedDescription)")
            turnEnded(gen: gen, .failed(.failed))
        }
    }

    private func readTurn(_ bytes: URLSession.AsyncBytes, gen: Int) async throws {
        let (replies, queue) = AsyncStream<(id: String, companion: Companion?)>.makeStream()
        let player = ReplyPlayer()
        self.player = player
        clock = PlaybackClock()
        let playback = Task { [weak self] in
            for await reply in replies {
                guard let self, gen == self.generation else { return }
                self.cue = reply.companion
                await self.play(speech: reply.id, on: player, gen: gen)
                self.cue = nil
            }
            // Each reply returns once its clips are queued, so the next one's first clip is
            // fetched while this one still plays; the turn is over when the last has been heard.
            guard let self, gen == self.generation else { return }
            await player.drain()
        }
        var parser = SSEParser()
        var tookTurn = false
        var failed = false
        /// The last companion to answer: on stage once the voice is over, even if hers never played.
        var lastAgent: Companion?
        do {
            for try await byte in bytes {
                guard let event = parser.push(byte) else { continue }
                guard gen == generation else { queue.finish(); return }
                let data = event.json
                switch event.event {
                case "heard":
                    Self.log("heard: \((data["text"] as? String)?.prefix(80) ?? "")")
                case "unheard":
                    queue.finish()
                    turnEnded(gen: gen, .unheard)
                    return
                case "user":
                    tookTurn = true
                case "agent":
                    let agent = (data["id"] as? String).flatMap(Companion.init(rawValue:))
                    if let agent { lastAgent = agent }
                    // "Speak replies" off: the words show in the pill, nothing is played.
                    if let id = data["speechId"] as? String, !id.isEmpty, model.prefs.speakReplies != false {
                        speechIds.append(id)
                        // She comes on stage when her voice starts, not while someone else's still plays.
                        queue.yield((id, agent))
                    } else if let agent {
                        model.onStage = agent
                    }
                case "action":
                    if data["type"] as? String == "open", let view = data["view"] as? String {
                        Self.log("open \(view)")
                        openView(view)
                    } else if data["type"] as? String == "clipboard" {
                        copyToClipboard(data)
                    } else {
                        // Open an app, change a window, arrange several: in order, each reported back.
                        runMacAction(data)
                    }
                case "error":
                    Self.log("turn error: \(data["error"] as? String ?? event.data)")
                    failed = true
                default:
                    break
                }
            }
        } catch {
            queue.finish()
            throw error
        }
        queue.finish()
        await playback.value
        guard gen == generation else { return }
        if let lastAgent { model.onStage = lastAgent }
        if tookTurn { turnFinished() }
        turnEnded(gen: gen, failed ? .failed(.failed) : .replied)
    }

    /// One clip's response, as it starts streaming.
    private final class ClipResponse: @unchecked Sendable {
        let bytes: URLSession.AsyncBytes
        let http: HTTPURLResponse?
        init(_ bytes: URLSession.AsyncBytes, _ http: HTTPURLResponse?) {
            self.bytes = bytes
            self.http = http
        }
    }

    /// `NEF_TALK_NO_PREFETCH=1`: fetch each clip only when it's needed, to compare.
    nonisolated static let prefetch = ProcessInfo.processInfo.environment["NEF_TALK_NO_PREFETCH"] != "1"

    /// Queues one reply's clips in order: 0, 1, 2… until the hub says there are no more. Clip n+1
    /// is asked for while clip n streams (`ClipPrefetch`), so it's waiting when n ends. Returns
    /// once everything is queued; the turn drains the player.
    private func play(speech id: String, on player: ReplyPlayer, gen: Int) async {
        var clips = ClipPrefetch<ClipResponse>(
            enabled: Self.prefetch,
            fetch: { index in
                var request = URLRequest(url: Services.hubURL.appending(path: "api/speech/\(id)/\(index)"), timeoutInterval: 60)
                request.setValue("macos", forHTTPHeaderField: "x-nef-client")
                do {
                    let (bytes, response) = try await URLSession.shared.bytes(for: request)
                    return ClipResponse(bytes, response as? HTTPURLResponse)
                } catch {
                    if !(error is CancellationError) { Self.log("clip \(index) of \(id): \(error.localizedDescription)") }
                    return nil
                }
            },
            discard: { $0.bytes.task.cancel() })
        defer { clips.cancel() }
        var index = 0
        while gen == generation, index < 200 {
            guard let clip = await clips.take(index), gen == generation else { return }
            let http = clip.http
            index += 1
            switch http?.statusCode ?? 0 {
            case 200: break
            case 502 where http?.value(forHTTPHeaderField: "x-nef-clip-failed") == "1":
                Self.log("clip \(index - 1) of \(id) failed; skipping")
                continue
            default:
                // 204: no more clips. 404: the hub doesn't know this reply.
                return
            }
            clips.prefetch(index)
            do {
                let type = http?.value(forHTTPHeaderField: "content-type") ?? ""
                if type.hasPrefix("audio/pcm") {
                    let rate = Double(http?.value(forHTTPHeaderField: "x-nef-sample-rate") ?? "") ?? 24_000
                    try await streamPCM(clip.bytes, rate: rate, on: player, gen: gen)
                } else {
                    var data = Data()
                    for try await byte in clip.bytes { data.append(byte) }
                    guard gen == generation else { return }
                    // A whole file: its length isn't known here, so count a second, as the iPhone does.
                    if player.scheduleFile(data) { queued(seconds: 1, delay: player.lastStartDelay, gen: gen) }
                }
            } catch {
                if gen == generation { Self.log("clip \(index - 1) of \(id): \(error.localizedDescription)") }
                return
            }
        }
    }

    private func streamPCM(_ bytes: URLSession.AsyncBytes, rate: Double, on player: ReplyPlayer, gen: Int) async throws {
        // A tenth of a second at a time: soon enough to start, big enough to stay gapless.
        let chunkBytes = Int(rate / 10) * 2
        var pending: [UInt8] = []
        pending.reserveCapacity(chunkBytes)
        for try await byte in bytes {
            pending.append(byte)
            if pending.count >= chunkBytes {
                guard gen == generation else { return }
                if player.schedulePCM(pending, rate: rate) {
                    queued(seconds: PlaybackClock.seconds(pcmBytes: pending.count, rate: rate), delay: player.lastStartDelay, gen: gen)
                }
                pending.removeAll(keepingCapacity: true)
            }
        }
        if pending.count >= 2, gen == generation, player.schedulePCM(pending, rate: rate) {
            queued(seconds: PlaybackClock.seconds(pcmBytes: pending.count, rate: rate), delay: player.lastStartDelay, gen: gen)
        }
    }

    /// Audio was queued: she's speaking, and a reply's first audio brings her on stage when it sounds.
    /// `delay`: the player held it back because the audio had run dry (`ReplyPlayer.lastStartDelay`).
    private func queued(seconds: Double, delay: Double = 0, gen: Int) {
        set(.speaking)
        let now = CACurrentMediaTime()
        let start = clock.queue(seconds: seconds, now: now + delay)
        guard let companion = cue else { return }
        cue = nil
        let wait = start - now
        guard wait > 0.01 else { model.onStage = companion; return }
        Task { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(wait))
            guard let self, gen == self.generation else { return }
            self.model.onStage = companion
        }
    }

    /// She stopped being needed mid-sentence: stop playback and the hub's rendering.
    private func bargeIn() {
        let ids = speechIds
        Self.log("barge-in, stopping \(ids.count) repl\(ids.count == 1 ? "y" : "ies")")
        reset()
        // They're answering: a change she read back still waits for what they say.
        if !ids.isEmpty { Task { await Self.stopSpeech(ids, reason: "reply") } }
    }

    /// A turn is over: listen again, or end the session, as the loop says.
    private func turnEnded(gen: Int, _ outcome: ConversationLoop.Outcome) {
        guard gen == generation else { return }
        player?.stop()
        player = nil
        speechIds.removeAll()
        switch loop.after(outcome) {
        case .listen:
            Self.log("hands-free: listening again (turn \(loop.turn + 1))")
            listenAgain(gen: gen)
        case .end(let ending):
            endSession(ending)
        }
    }

    /// Back to idle, with a word in the pill if there's one to say.
    private func endSession(_ ending: ConversationLoop.Ending? = nil) {
        reset()
        set(.idle)
        switch ending {
        case .notice(let notice)?: show(notice)
        case .quiet?:
            Self.log("hands-free: ended (quiet)")
            note("Stopped listening")
        case nil: break
        }
    }

    /// Stops everything in flight and invalidates its callbacks.
    private func reset() {
        generation += 1
        endCapture()
        work?.cancel()
        work = nil
        player?.stop()
        player = nil
        speechIds.removeAll()
    }

    // MARK: State

    private func set(_ next: Phase) {
        if next != phase { Self.log("phase \(next)") }
        phase = next
        model.nativeTalking = next != .idle
        if next == .idle { model.handsFree = false }
        model.presence = switch next {
        case .idle: .idle
        case .listening: .listening
        case .thinking: .thinking
        case .speaking: .speaking
        }
        if next != .listening { model.micLevel = 0 }
        updateEscape()
    }

    /// A window change from a turn (native talk, or the page through the theatre). Without
    /// Accessibility it shows the pill's notice instead of prompting mid-conversation.
    /// An app or window action from a turn (native talk's own stream, or the page through its host):
    /// open an app, change a window, or arrange several. In order, one after another (a move for an
    /// app that's still launching waits for it, up to 5 s). When the action carries the hub's `id`,
    /// what came of it goes back to the hub before she answers (apps/hub/mac-results.ts).
    func runMacAction(_ data: [String: Any]) {
        let id = data["id"] as? String
        let previous = windowWork
        windowWork = Task { @MainActor [weak self] in
            await previous?.value
            guard let self else { return }
            let report = await perform(data)
            if let id { Self.report(id: id, report) }
        }
    }
    private var windowWork: Task<Void, Never>?

    /// Text she made for the owner, put on the clipboard (`{type:"clipboard", text}`: a Gmail draft's text, or what she copied with `copy_to_clipboard`).
    /// Not an app or window change, so "Let her control apps and windows" doesn't apply. The pill
    /// says so quietly; with the stage in front, the page says it.
    func copyToClipboard(_ data: [String: Any]) {
        guard let text = ClipboardAction.text(data) else {
            Self.log("clipboard: nothing to copy")
            return
        }
        let copied = ClipboardAction.copy(text, to: .general)
        Self.log("clipboard: \(copied ? "copied \(text.count) characters" : "failed")")
        if copied { note("Copied to the clipboard") } else { show(.windowTrouble("Couldn't copy to the clipboard")) }
        if let id = data["id"] as? String { Self.report(id: id, MacReport(status: copied ? "done" : "failed")) }
    }

    /// What the hub hears back: a status from apps/hub/mac-results.ts and a few words of detail.
    struct MacReport: Equatable, Sendable {
        var status: String
        var detail: String?
    }

    private func perform(_ data: [String: Any]) async -> MacReport {
        if data["type"] as? String == "system" { return await performSystem(data) }
        // "Let her control apps and windows" off in Settings › Permissions.
        guard model.prefs.controlApps else {
            Self.log("mac action: off in Settings")
            return MacReport(status: "off")
        }
        switch data["type"] as? String {
        case "open_app", "openApp":
            guard let name = data["name"] as? String else { return MacReport(status: "failed", detail: "no app name") }
            switch await AppLauncher.open(named: name) {
            case .done: return MacReport(status: "done")
            case .notInstalled: return MacReport(status: "not_installed", detail: "\(name.prefix(80)) isn't installed")
            case .failed(let why): return MacReport(status: "failed", detail: why)
            }
        case "arrange":
            guard let command = ArrangeCommand(data) else { return MacReport(status: "failed", detail: "not an arrangement") }
            let arranged = await WindowControl.arrange(command)
            let report = Self.report(for: arranged)
            if report.status != "done" { show(arranged.needsAccessibility ? .accessibilityDenied : .windowTrouble(report.detail.map { "Couldn't arrange: \($0)" } ?? "Couldn't arrange the windows")) }
            return report
        case "window":
            guard let command = WindowCommand(data) else {
                Self.log("window: not a command")
                return MacReport(status: "failed", detail: "not a window change")
            }
            let outcome = await WindowControl.performWhenReady(command, ownWindow: ownWindow())
            Self.log("window \(command.op.rawValue): \(outcome)")
            if let notice = Self.notice(for: outcome, command) { show(notice) }
            return Self.report(for: outcome, command)
        default:
            return MacReport(status: "failed", detail: "not an action")
        }
    }

    /// Music, Spotify and what's playing (`MediaWatch`): set by the app delegate.
    var mediaWatch: MediaWatch?

    /// Sound, screen and music (`SystemControls`): its own switch, "Sound, screen and music".
    private func performSystem(_ data: [String: Any]) async -> MacReport {
        guard model.prefs.systemControls, !model.prefs.systemControlsHubOff else {
            Self.log("system: off in Settings")
            return MacReport(status: "off", detail: "Sound, screen and music is off in Settings › Permissions")
        }
        guard let command = SystemCommand(data) else { return MacReport(status: "failed", detail: "not a sound, screen or music change") }
        // A volume change they asked for: what's lowered for her voice stays as they set it.
        if [.volumeSet, .volumeUp, .volumeDown, .mute, .unmute].contains(command.op) { mediaWatch?.ownerActed() }
        let outcome = await SystemControls.perform(command, media: mediaWatch)
        Self.log("system \(command.op.rawValue): \(outcome.status)\(outcome.detail.map { " (\($0))" } ?? "")")
        return MacReport(status: outcome.status, detail: outcome.detail)
    }

    /// A window change's outcome, for the hub.
    nonisolated static func report(for outcome: WindowControl.Outcome, _ command: WindowCommand) -> MacReport {
        switch outcome {
        case .done: MacReport(status: "done")
        case .needsAccessibility: MacReport(status: "needs_accessibility")
        case .notFound: MacReport(status: "not_found", detail: command.appName.map { "no \($0) window, or it isn't running" })
        case .failed: MacReport(status: "failed")
        case .stillRunning(let name): MacReport(status: "still_running", detail: "\(name) is still open")
        }
    }

    /// An arrangement's outcome: done when every window went where it should.
    nonisolated static func report(for arranged: WindowControl.Arranged) -> MacReport {
        if arranged.needsAccessibility { return MacReport(status: "needs_accessibility") }
        let missed = arranged.missed.map { "\($0.0): \($0.1)" }.joined(separator: "; ")
        if arranged.missed.isEmpty { return MacReport(status: "done") }
        return MacReport(status: arranged.placed.isEmpty ? "not_found" : "partial", detail: missed)
    }

    /// Tells the hub what came of an action it's waiting on. Best effort: the hub stops waiting after a few seconds.
    nonisolated static func report(id: String, _ report: MacReport) {
        var body: [String: String] = ["id": id, "status": report.status]
        if let detail = report.detail { body["detail"] = String(detail.prefix(400)) }
        log("mac result \(report.status)\(report.detail.map { ": \($0)" } ?? "")")
        Task.detached {
            var request = URLRequest(url: Services.hubURL.appending(path: "api/mac/results"), timeoutInterval: 4)
            request.httpMethod = "POST"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            // The hub takes results only from the Mac app.
            request.setValue("macos", forHTTPHeaderField: "x-nef-client")
            request.httpBody = try? JSONSerialization.data(withJSONObject: body)
            _ = try? await URLSession.shared.data(for: request)
        }
    }

    /// What the pill says when a window change didn't happen, so her "done" doesn't stand alone.
    nonisolated static func notice(for outcome: WindowControl.Outcome, _ command: WindowCommand) -> TalkNotice? {
        switch outcome {
        case .done: return nil
        case .needsAccessibility: return .accessibilityDenied
        case .stillRunning(let name):
            return .windowTrouble(command.op == .forceQuit ? "\(name) didn't quit" : "\(name) is still open: it may be asking to save")
        case .notFound:
            if let name = command.appName { return .windowTrouble(command.op == .quit || command.op == .forceQuit ? "\(name) isn't running" : "Couldn't find a \(name) window") }
            return .windowTrouble("Couldn't find that window")
        case .failed:
            return .windowTrouble("Couldn't \(command.op == .forceQuit ? "force quit" : command.op.rawValue) \(command.appName ?? "that window")")
        }
    }

    /// Opens System Settings at whatever the pill's notice is about.
    func openNoticeSettings() {
        if model.talkNotice == .accessibilityDenied {
            NSWorkspace.shared.open(Capability.accessibility.settingsURL)
        } else {
            openMicSettings()
        }
    }

    private func show(_ notice: TalkNotice) {
        model.talkNotice = notice
        updateEscape()
        noticeTask?.cancel()
        noticeTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(notice.seconds))
            guard !Task.isCancelled, let self, self.model.talkNotice == notice else { return }
            self.clearNotice()
        }
    }

    /// A calm line for the pill (`model.talkNote`), not a problem to fix; clears itself.
    private func note(_ text: String) {
        model.talkNote = text
        noteTask?.cancel()
        noteTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(2.5))
            guard !Task.isCancelled, let self, self.model.talkNote == text else { return }
            self.model.talkNote = nil
        }
    }

    private func clearNote() {
        noteTask?.cancel()
        noteTask = nil
        model.talkNote = nil
    }

    private func clearNotice() {
        noticeTask?.cancel()
        noticeTask = nil
        model.talkNotice = nil
        updateEscape()
    }

    /// Escape cancels only while the pill is up; the rest of the time it's every app's.
    private func updateEscape() {
        let wanted = phase != .idle || model.talkNotice != nil
        HotKeyCenter.shared.setEscape(wanted ? { [weak self] in self?.cancel() } : nil)
    }

    // MARK: Hub calls

    private struct ListenResponse {
        var bytes: URLSession.AsyncBytes?
        var failure: TalkNotice?
    }

    /// The chat the page has open, if it still exists; else the newest chat (what the page opens
    /// by default), or a new one if there are none.
    private static func currentThread(preferring open: String?) async throws -> String {
        let (data, _) = try await URLSession.shared.data(for: URLRequest(url: Services.hubURL.appending(path: "api/threads"), timeoutInterval: 5))
        let list = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["threads"] as? [[String: Any]] ?? []
        if let open, list.contains(where: { $0["id"] as? String == open }) { return open }
        if let id = list.first?["id"] as? String { return id }
        var request = URLRequest(url: Services.hubURL.appending(path: "api/threads"), timeoutInterval: 5)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = Data("{}".utf8)
        let (created, _) = try await URLSession.shared.data(for: request)
        let thread = (try? JSONSerialization.jsonObject(with: created) as? [String: Any])?["thread"] as? [String: Any]
        guard let id = thread?["id"] as? String else { throw URLError(.badServerResponse) }
        return id
    }

    /// A per-companion shortcut: she takes the chat before the clip goes in.
    private static func handOff(thread: String, to companion: Companion) async {
        var request = URLRequest(url: Services.hubURL.appending(path: "api/threads/\(thread)/handoff"), timeoutInterval: 5)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try? JSONSerialization.data(withJSONObject: ["agentId": companion.rawValue, "reason": "owner shortcut"])
        _ = try? await URLSession.shared.data(for: request)
    }

    private static func listen(thread: String, wav: Data, trigger: String) async throws -> ListenResponse {
        var request = URLRequest(url: Services.hubURL.appending(path: "api/threads/\(thread)/listen"), timeoutInterval: 120)
        request.httpMethod = "POST"
        request.setValue("audio/wav", forHTTPHeaderField: "Content-Type")
        request.setValue("macos", forHTTPHeaderField: "x-nef-client")
        // Each app or window action's result comes back to the hub (runMacAction): it waits for them.
        request.setValue("1", forHTTPHeaderField: "x-nef-results")
        // Whether she may change other apps' windows: the hub tells her if she can't.
        request.setValue(AXIsProcessTrusted() ? "1" : "0", forHTTPHeaderField: "x-nef-ax")
        // How this clip started (pressed shortcut, wake phrase, hands-free): kept in the hub's log of a look (apps/hub/capture.ts).
        request.setValue(trigger, forHTTPHeaderField: "x-nef-trigger")
        request.httpBody = wav
        let (bytes, response) = try await URLSession.shared.bytes(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        let type = (response as? HTTPURLResponse)?.value(forHTTPHeaderField: "content-type") ?? ""
        if status == 200, type.hasPrefix("text/event-stream") { return ListenResponse(bytes: bytes) }
        var body = Data()
        for try await byte in bytes { body.append(byte) }
        let reason = (try? JSONSerialization.jsonObject(with: body) as? [String: Any])?["reason"] as? String
        log("listen \(status) \(reason ?? String(decoding: body.prefix(200), as: UTF8.self))")
        let notice: TalkNotice = switch (status, reason) {
        case (409, _): .busy
        case (503, "loading"?): .voicesStarting
        case (503, "off"?): .listeningOff
        case (503, _), (502, _), (504, _): .hubDown
        case (400, "bad-audio"?): .unheard
        default: .failed
        }
        return ListenResponse(failure: notice)
    }

    /// `reason` "reply" when the owner is answering; none means they cut her off (Escape), which
    /// also drops a change she was reading back.
    nonisolated private static func stopSpeech(_ ids: [String], reason: String? = nil) async {
        var request = URLRequest(url: Services.hubURL.appending(path: "api/speech/stop"), timeoutInterval: 5)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        var body: [String: Any] = ["ids": ids]
        if let reason { body["reason"] = reason }
        request.httpBody = try? JSONSerialization.data(withJSONObject: body)
        _ = try? await URLSession.shared.data(for: request)
    }

    // MARK: Test hook

    /// The shared test feed (TalkCore): a WAV in place of the mic, paced like live audio.
    nonisolated private static func feed(file url: URL, into continuation: AsyncStream<[Float]>.Continuation) async {
        await TestFeed.feed(file: url, into: continuation)
    }

    nonisolated private static func feedSilence(into continuation: AsyncStream<[Float]>.Continuation) async {
        await TestFeed.feedSilence(into: continuation)
    }

    nonisolated static func readMono16k(_ url: URL) -> [Float]? {
        TestFeed.readMono16k(url)
    }

    // MARK: Log

    nonisolated static func log(_ line: String) {
        let url = ManagedProcess.logsDirectory.appending(path: "talk.log")
        let stamp = ISO8601DateFormatter().string(from: Date())
        let data = Data("\(stamp) \(line)\n".utf8)
        try? FileManager.default.createDirectory(at: ManagedProcess.logsDirectory, withIntermediateDirectories: true)
        if let size = try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize, size > 1_000_000 {
            try? FileManager.default.removeItem(at: url)
        }
        if let handle = try? FileHandle(forWritingTo: url) {
            _ = try? handle.seekToEnd()
            handle.write(data)
            try? handle.close()
        } else {
            try? data.write(to: url)
        }
    }
}

// MARK: - Reminders with the window closed

extension NativeTalk {
    /// A reminder going off while the stage can't be seen: her line in her voice (the same audio
    /// the page plays, `POST /api/threads/:id/speak`), with her words in the pill. Only from idle.
    /// The talk shortcut cuts in and answers her in the reminder's chat; Escape stops her. True
    /// once it has played to the end.
    func sayReminder(line: String, companion: Companion, thread: String, message: String) async -> Bool {
        // The owner moved to the iPhone since (a reminder held for their return): it's said there.
        guard phase == .idle, voiceHere else { return false }
        reset()
        let gen = generation
        loop = ConversationLoop(handsFree: model.prefs.keepListening)
        self.thread = thread
        addressed = nil
        guard let clip = await Self.reminderAudio(thread: thread, message: message) else { return false }
        guard gen == generation, phase == .idle else { return false }
        let player = ReplyPlayer()
        guard player.scheduleFile(clip.data, fileExtension: clip.fileExtension) else {
            player.stop()
            return false
        }
        self.player = player
        Self.log("reminder: saying \(message)")
        model.onStage = companion
        model.reminderCaption = line
        set(.speaking)
        await player.drain()
        if model.reminderCaption == line { model.reminderCaption = nil }
        guard gen == generation else { return false }
        player.stop()
        self.player = nil
        set(.idle)
        return true
    }

    /// Her reminder line, rendered by the hub as the page would get it.
    nonisolated private static func reminderAudio(thread: String, message: String) async -> (data: Data, fileExtension: String)? {
        var request = URLRequest(url: Services.hubURL.appending(path: "api/threads/\(thread)/speak"), timeoutInterval: 60)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("macos", forHTTPHeaderField: "x-nef-client")
        request.httpBody = try? JSONSerialization.data(withJSONObject: ["messageId": message])
        do {
            let (data, response) = try await URLSession.shared.data(for: request)
            let http = response as? HTTPURLResponse
            guard http?.statusCode == 200, !data.isEmpty else {
                log("reminder: no audio (\(http?.statusCode ?? 0))")
                return nil
            }
            let type = http?.value(forHTTPHeaderField: "content-type") ?? ""
            return (data, ReminderAlerts.fileExtension(forAudioType: type))
        } catch {
            log("reminder: no audio (\(error.localizedDescription))")
            return nil
        }
    }
}

/// The hub's `{type:"clipboard", text}` action: a draft's text, or what she copied when asked (`copy_to_clipboard`), for the owner to paste.
enum ClipboardAction {
    /// Longer than any draft; a runaway answer isn't pasted whole.
    static let limit = 100_000

    /// The text to copy, or nil when the action isn't one or carries nothing.
    nonisolated static func text(_ data: [String: Any]) -> String? {
        guard data["type"] as? String == "clipboard", let text = data["text"] as? String,
              !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        return String(text.prefix(limit))
    }

    /// Replaces what's on `pasteboard` with the text.
    @MainActor
    static func copy(_ text: String, to pasteboard: NSPasteboard) -> Bool {
        pasteboard.clearContents()
        return pasteboard.setString(text, forType: .string)
    }
}
