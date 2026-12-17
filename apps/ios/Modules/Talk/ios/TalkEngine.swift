import AVFoundation
import Foundation
import QuartzCore
import UIKit
import TalkCore

/// The phone's side of a conversation. Records until you go quiet (the same detector as the
/// Mac and the web page), posts the WAV to the hub, reads the turn's events as they stream,
/// and plays each reply's live clips back to back while they render. Everything heavy runs
/// on the hub. One instance, shared by the app's screens and the Action button.
@MainActor
final class TalkEngine {
    static let shared = TalkEngine()

    typealias Listener = (String, String) -> Void

    enum Phase: String { case idle, listening, sending, thinking, speaking }

    private(set) var phase: Phase = .idle
    private var listeners: [UUID: Listener] = [:]

    /// Bumped by every start and stop: stale tasks check it and bow out.
    private var gen = 0
    private var mic: MicCapture?
    private var testFeed: Task<Void, Never>?
    /// Simulator check (`-NefTalkTestOpenMic YES` with one `-NefTalkTestWav` file): the file plays
    /// on as one open mic across the whole conversation, like the talk-over mic, so going on after a
    /// send and talking over her can be checked. Talk-over runs as with headphones (no echo there).
    private static let testOpenMic = testFiles != nil && UserDefaults.standard.bool(forKey: "NefTalkTestOpenMic")
    private var testMicOpen = false
    /// The talk-over mic (or the open test mic) is running.
    private var micOpen: Bool { duplex != nil || testMicOpen }

    /// WAV files from the `NefTalkTestWav` launch argument (comma-separated), read in place of the mic.
    private static let testFiles: [URL]? = UserDefaults.standard.string(forKey: "NefTalkTestWav").map {
        $0.split(separator: ",").map { URL(fileURLWithPath: String($0)) }
    }
    private var micStream: AsyncStream<[Float]>.Continuation?
    private var captureTask: Task<Void, Never>?
    private var turnTask: Task<Void, Never>?
    private var speechChain: Task<Void, Never>?
    private var player: ReplyPlayer?
    private var vad = VoiceActivity()
    private var samples: [Int16] = []
    private var levelAt: CFTimeInterval = 0
    private var liveIds: [String] = []
    /// When everything scheduled so far finishes sounding (media clock), and the underruns.
    private var gaps = PlaybackGaps()
    /// Between clips: how long each next clip's response took to come once it was needed, and
    /// the gaps heard there. What prefetching is for.
    private var clipWaitMs = 0
    private var boundaryGaps = 0
    private var boundaryGapMs = 0
    /// Between one companion's reply and the next in the same turn.
    private var repliesStarted = 0
    private var replyGapMs = 0
    /// Clip n+1 is asked for while clip n plays (`ClipPrefetch`). `-NefNoPrefetch YES` turns it
    /// off, to measure the difference.
    private static let prefetch = !UserDefaults.standard.bool(forKey: "NefNoPrefetch")
    /// `-NefPrefetchAlternate YES`: off on odd turns, on on even ones, so both run under the same load.
    private static let alternate = UserDefaults.standard.bool(forKey: "NefPrefetchAlternate")
    private var prefetchThisTurn: Bool { Self.alternate ? turnInSession % 2 == 0 : Self.prefetch }

    // One speaker at a time (the hub's `speaker` event, passed on by the screens).
    /// This phone plays her voice: it's the device the owner used last.
    private(set) var voiceHere = true
    private var claimedAt: CFTimeInterval = -10
    /// The hub's seq for this phone's last claim (`POST /api/speaker`): a `speaker` event older than it is stale.
    private var claimSeq = 0
    /// The last local claim's seq came back (a message sent claims on the hub without one).
    private var claimSeqKnown = false
    /// Reminders that went off during a conversation, said once it ends.
    private var heldReminders: [HeldReminder] = []
    /// A touch line is on its way or playing (`sayTouch`), and the one waiting behind it.
    private var touchPlaying = false
    private var touchQueued: PendingTouch?
    /// Bumped by each touch line and by anything it gives way to: a touch whose serial moved on was called off.
    private var touchSerial = 0
    /// Why the touch line in flight was called off (a reminder, the owner pressing talk, a reply).
    private var touchGaveWay: String?
    private var touchTask: Task<Void, Never>?
    /// Her touch line is sounding: talking over it works as over a reply.
    private var touchVoicing = false
    /// A listen was stopped for her touch line: it goes on, as the same turn, once she's said it.
    private var touchResumeListen = false
    /// Since the mic last heard a sound loud enough to be speech, in this listen (ms).
    private var quietMs: Double = .infinity
    /// Simulator check (`-NefTouchTestReminder YES`): a reminder goes off while the first touch clip is coming.
    private static let touchTestReminder = UserDefaults.standard.bool(forKey: "NefTouchTestReminder")
    private var touchTestReminderSent = false
    struct HeldReminder {
        var threadId: String, messageId: String, agentId: String, line: String, reminderId: Int, dueAt: String, at: Date
    }

    // Hands-free: listen again after each reply until you go quiet.
    private var handsFree = false
    private var turnInSession = 0
    private var unheardInARow = 0
    private var threadId = ""

    // Latency marks for the turn in flight (media clock).
    private var spokeEndAt: CFTimeInterval = 0
    private var marks: [String: Int] = [:]

    // Talking over her (TalkOver.swift): while she speaks in a voice conversation the mic stays
    // open, and talking over her ducks her, then cuts her off and listens.
    private var talkOverMode: TalkOverMode = .off
    private var duplex: DuplexMic?
    private var duplexPump: Task<Void, Never>?
    /// The listening turn reads the talk-over mic (it's open already) instead of a new one.
    private var listeningOnDuplex = false
    /// The reply player plays through the talk-over engine (voice processing has her as reference).
    private var playerOnDuplex = false
    private var detector = TalkOverDetector()
    private let levels = PlaybackLevels()
    private var recentMic = RecentMic()
    private var frameBuffer: [Float] = []
    private var frameAt: Double = 0
    private var volumeRamp: Task<Void, Never>?
    /// Each clip of this turn's replies as it was queued, for what was heard when she's cut off.
    private var clipMarks: [ClipMark] = []
    /// The reply playing now: when its voice is over (`ReplyEnd`, apps/shared/TalkCore). A late
    /// task from an earlier turn clears only its own.
    private let speechEnds = ReplyWatches()
    /// Which turn's SSE is still open: her words may still be coming (a tool call can hold them up).
    private var turnWords = TurnWords()
    /// Goes with the owner's next message (`x-nef-interrupted`): what she was saying when they cut in.
    private var pendingInterrupt: InterruptPayload?
    /// The turn in flight is a voice turn (talk-over only runs in those).
    private var spokenTurn = false
    /// This turn's replies with a voice (`speechId` from each `agent` event), in order.
    private var turnSpeechIds: [String] = []
    /// Your words as you say them, recognised on the phone while it listens (display, and the
    /// fragment check after cutting her off).
    private let liveWords = LiveWords()
    /// The live words of the listen under way, as last recognised.
    private var liveText = ""
    /// This listen began by talking over her: a filler fragment isn't sent alone (`TurnFragment`).
    private var listenAfterCut = false
    /// What she'd said when she was cut off, for that check.
    private var cutHerText = ""
    /// A filler fragment was held back: the listen goes on for the rest.
    private var heldFragment = false
    /// After a voice turn is sent, before her voice: the owner going on (`TurnResume`).
    private var resume: TurnResume?
    private var resumeBuffer: [Float] = []
    /// The audio of the voice turn in flight, joined to what follows if they go on before the hub heard it.
    private var sentSamples: [Int16] = []

    private init() {
        TalkDiagnostics.install()
        liveWords.onWords = { text, final in
            MainActor.assumeIsolated {
                TalkEngine.shared.liveText = text
                TalkEngine.shared.emit("liveWords", ["text": text, "final": final])
            }
        }
        // A pairing link opened the app (SceneDelegate): the screens pick it up with takePendingLink.
        NotificationCenter.default.addObserver(forName: Notification.Name("NefarithOpenURL"), object: nil, queue: .main) { _ in
            MainActor.assumeIsolated { TalkEngine.shared.emit("link", [:]) }
        }
        // A call, Siri or an alarm takes the audio session: end the conversation rather than sit
        // in "listening" with a dead mic. Same when the media services restart.
        let center = NotificationCenter.default
        center.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { note in
            let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
            guard raw == AVAudioSession.InterruptionType.began.rawValue else { return }
            MainActor.assumeIsolated {
                TalkDiagnostics.log("audio interrupted while \(TalkEngine.shared.phase)")
                AudioSessionSetup.lost()
                TalkEngine.shared.stop()
            }
        }
        center.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated {
                AudioSessionSetup.lost()
                TalkEngine.shared.stop()
            }
        }
        center.addObserver(forName: UIAccessibility.reduceMotionStatusDidChangeNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated { TalkEngine.shared.emit("reduceMotion", ["on": UIAccessibility.isReduceMotionEnabled]) }
        }
    }

    // MARK: Listeners

    func addListener(_ listener: @escaping Listener) -> UUID {
        let id = UUID()
        listeners[id] = listener
        return id
    }

    func removeListener(_ id: UUID) {
        listeners[id] = nil
    }

    /// For the module's other parts (the app coming and going, reminders).
    func post(_ name: String, _ object: [String: Any]) { emit(name, object) }

    private func emit(_ name: String, _ object: [String: Any]) {
        let data = (try? JSONSerialization.data(withJSONObject: object)).map { String(decoding: $0, as: UTF8.self) } ?? "{}"
        emitRaw(name, data)
    }

    private func emitRaw(_ name: String, _ data: String) {
        for listener in listeners.values { listener(name, data) }
        TalkObservers.post(name, data)
    }

    private func set(_ next: Phase, agentId: String? = nil) {
        guard phase != next else { return }
        // Live words run only while listening, whichever way listening ends.
        if phase == .listening { liveWords.stop() }
        // She stopped speaking: a duck must not carry over to her next reply on the same player.
        if phase == .speaking { restoreVolume() }
        phase = next
        var payload: [String: Any] = ["phase": next.rawValue]
        if let agentId { payload["agentId"] = agentId }
        emit("phase", payload)
    }

    private func notice(_ kind: String, _ text: String) {
        TalkDiagnostics.log("notice \(kind): \(text)")
        emit("notice", ["kind": kind, "text": text])
    }

    // MARK: Listening

    /// `haptic`: soft for the talk button, success for the Action button.
    func listen(threadId: String, handsFree: Bool, haptic: Haptics.Kind = .soft) {
        TalkDiagnostics.log("listen handsFree=\(handsFree) appState=\(UIApplication.shared.applicationState.rawValue)")
        Haptics.play(haptic)
        // Pressed while she speaks (tap to interrupt): the next message says what was heard of her.
        let interrupted = threadId == self.threadId ? interruptNow() : nil
        cutOff()
        pendingInterrupt = interrupted
        claimSpeaker()
        self.threadId = threadId
        self.handsFree = handsFree
        turnInSession = 0
        unheardInARow = 0
        HubStore.threadId = threadId
        startListening()
    }

    /// `prefill`: she was just talked over, and this is what the owner said so far (with a little
    /// before it); the turn continues on the talk-over mic, which is already open. `carry`: audio
    /// the turn starts with (they went on after a send the hub hadn't heard yet). `afterCut`: this
    /// listen began by cutting her off.
    private func startListening(prefill: [Float]? = nil, carry: [Int16] = [], afterCut: Bool = false) {
        gen += 1
        let token = gen
        resume = nil
        resumeBuffer.removeAll(keepingCapacity: true)
        heldFragment = false
        listenAfterCut = afterCut
        if !afterCut { cutHerText = "" }
        liveText = ""
        if micOpen, listenOnDuplex(prefill: prefill ?? [], carry: carry, token: token) { return }
        switch Self.testFiles != nil ? .granted : AudioSessionSetup.permission {
        case .denied:
            notice("micDenied", "Allow the microphone in Settings")
            endSession()
            return
        case .undetermined:
            Task { [weak self] in
                let granted = await AudioSessionSetup.requestPermission()
                guard let self, token == self.gen else { return }
                if granted { self.startListening() } else {
                    self.notice("micDenied", "Allow the microphone in Settings")
                    self.endSession()
                }
            }
            return
        default:
            break
        }
        do {
            // Reuses the session that's up (the Action button's from the background) rather than
            // activating it again, which iOS refuses there.
            try AudioSessionSetup.activate(recording: Self.testFiles == nil, idle: player == nil && duplex == nil)
        } catch {
            TalkDiagnostics.log("audio session failed: \(error) (\(BackgroundRefusal.fourCC((error as NSError).code)))")
            notice("failed", "The microphone is busy")
            endSession()
            return
        }
        if Self.testOpenMic, let file = Self.testFiles?.first {
            openTestMic(file)
            _ = listenOnDuplex(prefill: [], carry: carry, token: token)
            return
        }
        turnInSession += 1
        vad = VoiceActivity()
        quietMs = .infinity
        // A follow-up waits 8 s for you to start; the first press waits as long as the web page.
        vad.waitMs = turnInSession > 1 ? 8_000 : 30_000
        samples = carry
        samples.reserveCapacity(16_000 * 10)
        let (stream, continuation) = AsyncStream.makeStream(of: [Float].self)
        if let files = Self.testFiles {
            // Test hook (`-NefTalkTestWav a.wav,b.wav`): each turn reads the next file instead
            // of the mic, paced like live audio; after the last one, silence ends the session.
            let index = turnInSession - 1
            testFeed = Task.detached {
                if index < files.count { await TestFeed.feed(file: files[index], into: continuation) }
                else { await TestFeed.feedSilence(into: continuation) }
            }
        } else {
            let capture = MicCapture()
            do {
                try capture.start(continuation)
            } catch {
                TalkDiagnostics.log("mic start failed: \(error)")
                notice("failed", "No microphone input")
                endSession()
                return
            }
            mic = capture
        }
        micStream = continuation
        set(.listening)
        liveWords.start()
        captureTask = Task { [weak self] in
            for await chunk in stream {
                guard let self, token == self.gen else { break }
                self.take(chunk)
            }
        }
    }

    private func take(_ chunk: [Float]) {
        guard phase == .listening, !chunk.isEmpty else { return }
        let ms = Double(chunk.count) / Double(WAV.sampleRate) * 1000
        let level = chunk.withUnsafeBufferPointer(WAV.rms)
        samples.append(contentsOf: chunk.withUnsafeBufferPointer(WAV.int16))
        liveWords.append(chunk)
        let now = CACurrentMediaTime()
        if now - levelAt > 1.0 / 15 {
            levelAt = now
            emit("level", ["level": min(1, Double(level) * 4)])
        }
        quietMs = level >= vad.threshold ? 0 : quietMs + ms
        switch vad.push(level: level, ms: ms) {
        case .speech?: emit("speech", [:])
        case .end?:
            if listenAfterCut, !heldFragment, TurnFragment.holdBack(liveText, herText: cutHerText) {
                holdFragment()
            } else {
                endCapture(send: true)
            }
        case .max?: endCapture(send: true)
        case .idle?:
            // A held filler fragment with nothing after it isn't a turn: nothing is sent.
            if heldFragment { TalkDiagnostics.log("talk-over: only filler after cutting her off; nothing sent") }
            endCapture(send: false)
        case nil: break
        }
    }

    /// Cut her off, then only filler (or her own words back): listen on, the same turn, for the rest.
    private func holdFragment() {
        TalkDiagnostics.log("talk-over: a filler fragment (\(TurnFragment.words(liveText).count) words); listening on for the rest")
        heldFragment = true
        vad = VoiceActivity()
        vad.waitMs = TurnFragment.waitMs
        quietMs = .infinity
    }

    /// The owner pressed while she listens: they're done. Mid-sentence, what they said is sent and
    /// the conversation ends after her answer; before a word, it ends now. (The Mac's talk
    /// shortcut does the same.) Sending silence instead would come back "unheard" and, hands-free,
    /// open the mic again: the press that had to be made twice.
    func finishListening() {
        guard phase == .listening else { return }
        TalkDiagnostics.log("finish listening heard=\(vad.heard) turn=\(turnInSession)")
        guard vad.heard else { return stop() }
        handsFree = false
        endCapture(send: true)
    }

    /// A conversation is under way: a turn in flight, or the pause before hands-free listens again.
    var conversing: Bool { phase != .idle || handsFree }

    private func stopMic() {
        if !testMicOpen {
            testFeed?.cancel()
            testFeed = nil
        }
        mic?.stop()
        mic = nil
        micStream?.finish()
        micStream = nil
        captureTask = nil
        listeningOnDuplex = false
        liveWords.stop()
    }

    private func endCapture(send: Bool) {
        stopMic()
        guard send else {
            // Nobody spoke: the first press says so; a session under way ends quietly.
            if turnInSession <= 1 { notice("unheard", "Didn't catch that") }
            endSession()
            return
        }
        // Sent: a firm tap, like letting go of a walkie-talkie.
        Haptics.play(.rigid)
        #if DEBUG
        if TalkTestHook.dry {
            // Simulator check: the turn ends here, nothing goes to the hub.
            TalkDiagnostics.log("dry run: \(samples.count) samples not sent")
            samples = []
            return endSession()
        }
        #endif
        let wav = WAV.encode(samples)
        sentSamples = samples
        samples = []
        spokeEndAt = CACurrentMediaTime()
        marks = [:]
        gaps = PlaybackGaps()
        clipWaitMs = 0
        boundaryGaps = 0
        boundaryGapMs = 0
        repliesStarted = 0
        replyGapMs = 0
        clipMarks = []
        turnSpeechIds = []
        spokenTurn = true
        set(.sending)
        let interrupted = pendingInterrupt
        pendingInterrupt = nil
        let path = "/api/threads/\(threadId)/listen"
        // The mic for talking over her opens now, so it's ready by her first word. Until then it
        // also hears whether they go on talking (`TurnResume`).
        prepareTalkOver()
        resume = micOpen ? TurnResume() : nil
        resumeBuffer.removeAll(keepingCapacity: true)
        runTurn(spoken: true) { hub in
            var request = try await HubHTTP.request(hub, path, method: "POST", body: wav, contentType: "audio/wav")
            if let interrupted { request.setValue(interrupted.header, forHTTPHeaderField: "x-nef-interrupted") }
            return request
        }
    }

    // MARK: Typed

    func send(threadId: String, text: String, speak: Bool) {
        let interrupted = threadId == self.threadId ? interruptNow() : nil
        cutOff()
        handsFree = false
        spokenTurn = false
        clipMarks = []
        turnSpeechIds = []
        self.threadId = threadId
        HubStore.threadId = threadId
        gen += 1
        spokeEndAt = CACurrentMediaTime()
        marks = [:]
        gaps = PlaybackGaps()
        clipWaitMs = 0
        boundaryGaps = 0
        boundaryGapMs = 0
        repliesStarted = 0
        replyGapMs = 0
        // Typing here makes this phone the speaker (the hub records it with the message).
        voiceHere = true
        claimedAt = CACurrentMediaTime()
        claimSeqKnown = false
        ReminderAlerts.claimed()
        set(.thinking)
        if speak { try? AudioSessionSetup.activate(recording: false) }
        var message: [String: Any] = ["content": text, "speak": speak]
        if let interrupted { message["interrupted"] = ["speechIds": interrupted.speechIds, "heardText": interrupted.heardText] }
        let body = try? JSONSerialization.data(withJSONObject: message)
        let path = "/api/threads/\(threadId)/messages"
        runTurn(spoken: speak) { hub in
            try await HubHTTP.request(hub, path, method: "POST", body: body, contentType: "application/json")
        }
    }

    // MARK: A turn

    private enum Outcome { case replied, unheard, failed }

    private typealias Build = (StoredHub) async throws -> URLRequest

    private func runTurn(spoken: Bool, _ build: @escaping Build) {
        let token = gen
        turnTask = Task { [weak self] in
            guard let self else { return }
            self.turnWords.open(token)
            let outcome = await self.readTurn(token: token, spoken: spoken, build)
            // Her words are all written: from here, a clip that doesn't come is waited for only so long.
            self.turnWords.close(token)
            if token == self.gen { self.speechEnds.current?.end.progress(CACurrentMediaTime()) }
            // Her voice finishes before the turn counts as over. Each reply's clips are queued as
            // they arrive, so the next companion's first clip is fetched while this one still plays.
            await self.speechChain?.value
            if token == self.gen { await self.player?.drain() }
            guard token == self.gen else { return }
            if self.gaps.endsAt > 0 {
                // Every buffer has been played back at the output: listening may come back after the tail.
                TalkDiagnostics.log(String(format: "her voice played out %.0f ms after its last audio was due", (CACurrentMediaTime() - self.gaps.endsAt) * 1000))
            }
            self.turnEnded(outcome)
        }
    }

    private func readTurn(token: Int, spoken: Bool, _ build: Build) async -> Outcome {
        guard let hub = HubStore.load() else {
            notice("notPaired", "Pair with your Mac first")
            return .failed
        }
        do {
            let (bytes, response) = try await HubHTTP.bytes(try await build(hub))
            guard token == gen else { return .failed }
            guard response.statusCode == 200 else {
                let message = await HubHTTP.message(bytes)
                switch response.statusCode {
                case 401: notice("unauthorized", "This iPhone was removed on the Mac. Pair it again.")
                case 409: notice("busy", "She's still answering")
                case 503: notice("voicesStarting", message.isEmpty ? "Voices are still starting" : message)
                default: notice("failed", message.isEmpty ? "Something went wrong" : message)
                }
                return .failed
            }
            var parser = SSEParser()
            var outcome = Outcome.replied
            for try await byte in bytes {
                guard token == gen else { return .failed }
                guard let event = parser.push(byte) else { continue }
                if handle(event, token: token, spoken: spoken) == .unheard { outcome = .unheard }
            }
            return outcome
        } catch is CancellationError {
            return .failed
        } catch {
            guard token == gen else { return .failed }
            notice("hubDown", "Can't reach \(hub.name)")
            return .failed
        }
    }

    private func mark(_ name: String) {
        guard marks[name] == nil else { return }
        marks[name] = Int((CACurrentMediaTime() - spokeEndAt) * 1000)
    }

    /// Forwards a hub event and acts on the ones that drive the voice.
    private func handle(_ event: SSEEvent, token: Int, spoken: Bool) -> Outcome? {
        emitRaw(event.event, event.data)
        switch event.event {
        case "heard":
            mark("heard")
            set(.thinking)
            LiveWords.heard(event.json["text"] as? String ?? "", lang: event.json["lang"] as? String)
        case "unheard":
            return .unheard
        case "agent":
            let json = event.json
            if let speechId = json["speechId"] as? String, spoken {
                queueSpeech(speechId, agentId: json["id"] as? String, token: token)
            }
        case "sentence":
            mark("firstSentence")
        case "done":
            mark("done")
        case "error":
            let message = event.json["error"] as? String
            notice("failed", message ?? "Something went wrong")
        default:
            break
        }
        return nil
    }

    // MARK: Her voice

    private func queueSpeech(_ id: String, agentId: String?, token: Int) {
        liveIds.append(id)
        turnSpeechIds.append(id)
        let previous = speechChain
        speechChain = Task { [weak self] in
            await previous?.value
            guard let self, token == self.gen else { return }
            await self.play(id, agentId: agentId, token: token)
        }
    }

    /// `talkOver`: her reply in a voice conversation. On the phone's speaker it plays through the
    /// talk-over engine, so the echo canceller hears her, and her level is read off as it plays.
    private func ensurePlayer(talkOver: Bool = false) -> ReplyPlayer {
        if let player { return player }
        let made: ReplyPlayer
        if talkOver, talkOverMode == .speaker, let duplex, duplex.voiceProcessing {
            made = ReplyPlayer(sharing: duplex.engine)
            playerOnDuplex = true
        } else {
            made = ReplyPlayer()
            playerOnDuplex = false
        }
        let measure = talkOver && talkOverMode == .speaker
        if measure { levels.clear() }
        made.onOutput(DuplexMic.outputTap(levels: measure ? levels : nil))
        player = made
        return made
    }

    /// One clip's response, as it starts streaming.
    private final class ClipResponse: @unchecked Sendable {
        let bytes: URLSession.AsyncBytes
        let response: HTTPURLResponse
        init(_ bytes: URLSession.AsyncBytes, _ response: HTTPURLResponse) {
            self.bytes = bytes
            self.response = response
        }
    }

    /// Queues one reply's clips on the player as they stream in, fetching clip n+1 while clip n
    /// arrives. Returns once every clip is scheduled (not played): the turn drains the player
    /// (every buffer played back at the output), then listening waits a short tail.
    ///
    /// Her voice is over only at the hub's end marker (`ReplyEnd`): a slow Japanese render between
    /// clips is a wait, never the end. A clip that couldn't be voiced is skipped; a hub that isn't
    /// ready or can't be reached is asked again; with nothing new 30 s after her words were all
    /// written, it stops waiting and logs why.
    private func play(_ id: String, agentId: String?, token: Int) async {
        guard let hub = HubStore.load() else { return }
        let player = ensurePlayer(talkOver: true)
        var clips = ClipPrefetch<ClipResponse>(
            enabled: prefetchThisTurn,
            fetch: { index in
                guard let request = try? await HubHTTP.request(hub, "/api/speech/\(id)/\(index)"),
                      let (bytes, response) = try? await HubHTTP.bytes(request) else { return nil }
                return ClipResponse(bytes, response)
            },
            discard: { $0.bytes.task.cancel() })
        let watch = speechEnds.begin(now: CACurrentMediaTime())
        defer { speechEnds.finish(watch) }
        var index = 0
        while token == gen {
            let asked = CACurrentMediaTime()
            guard let taken = await clips.take(index, giveUp: { [weak self, watch] in await self?.clipOverdue(watch, token: token) ?? true }), token == gen else {
                if token == gen { TalkLog.write("her voice (\(id)): no end of speech from the hub \(Int(ReplyEnd.giveUpAfter)) s after the last clip; listening again") }
                break
            }
            let response = taken?.response
            let reply = ClipReply(status: response?.statusCode, header: { response?.value(forHTTPHeaderField: $0) })
            let step = watch.end.step(reply, now: CACurrentMediaTime(), turnOpen: turnWords.isOpen(token))
            if step == .end, let why = watch.end.reason, why != "end" { TalkLog.write("her voice (\(id)): \(why); listening again") }
            if step == .end, let mismatch = ReplyEnd.clipCountMismatch(asked: index, count: watch.end.clipCount) { TalkLog.write("her voice (\(id)): \(mismatch)") }
            if step == .end { break }
            if step == .next {
                // One sentence couldn't be voiced: skip it, the rest still play.
                index += 1
                continue
            }
            if step == .retry {
                try? await Task.sleep(for: .seconds(ReplyEnd.retryDelay))
                continue
            }
            guard let clip = taken, let response else { break }
            if index > 0 { clipWaitMs += Int((CACurrentMediaTime() - asked) * 1000) }
            let bytes = clip.bytes
            // This clip is coming: ask for the next one now, so it's waiting when this one ends.
            clips.prefetch(index + 1)
            let text = (response.value(forHTTPHeaderField: "x-nef-clip-text") ?? "").removingPercentEncoding ?? ""
            let emotion = response.value(forHTTPHeaderField: "x-nef-emotion") ?? "default"
            let type = response.value(forHTTPHeaderField: "content-type") ?? ""
            let markIndex = clipMarks.count
            clipMarks.append(ClipMark(speechId: id, index: index, text: text, startsAt: nil))
            var announced = false
            func announce(_ startAt: CFTimeInterval) {
                guard !announced else { return }
                announced = true
                if token == gen, markIndex < clipMarks.count { clipMarks[markIndex].startsAt = startAt }
                if index > 0, gaps.lastGapMs > 0 {
                    boundaryGaps += 1
                    boundaryGapMs += gaps.lastGapMs
                }
                if index == 0 {
                    if repliesStarted > 0 { replyGapMs += gaps.lastGapMs }
                    repliesStarted += 1
                }
                announceClip(at: startAt, text: text, emotion: emotion, agentId: agentId, first: index == 0, token: token)
            }
            if type.hasPrefix("audio/pcm") {
                let rate = Double(response.value(forHTTPHeaderField: "x-nef-sample-rate") ?? "") ?? 24_000
                var chunk: [UInt8] = []
                chunk.reserveCapacity(9_600)
                do {
                    for try await byte in bytes {
                        chunk.append(byte)
                        // About 100 ms of audio per buffer, kept to whole samples.
                        if chunk.count >= 4_800 {
                            guard token == gen else { break }
                            if let start = schedule(chunk, rate: rate, on: player) { announce(start) }
                            chunk.removeAll(keepingCapacity: true)
                        }
                    }
                } catch {}
                if token == gen, chunk.count >= 2 {
                    if chunk.count % 2 == 1 { chunk.removeLast() }
                    if let start = schedule(chunk, rate: rate, on: player) { announce(start) }
                }
            } else {
                var data = Data()
                do { for try await byte in bytes { data.append(byte) } } catch {}
                guard token == gen else { break }
                let ext = type.contains("mpeg") ? "mp3" : type.contains("wav") ? "wav" : "mp3"
                if player.scheduleFile(data, fileExtension: ext) {
                    // A whole file: its length isn't read here, so count a second, as the Mac does.
                    announce(gaps.schedule(seconds: 1, now: CACurrentMediaTime()))
                }
            }
            watch.end.progress(CACurrentMediaTime())
            index += 1
        }
        clips.cancel()
    }

    /// Waiting on a clip: has it gone on too long (`ReplyEnd.overdue`)?
    private func clipOverdue(_ watch: ReplyWatch, token: Int) -> Bool {
        token != gen || watch.end.overdue(CACurrentMediaTime(), turnOpen: turnWords.isOpen(token))
    }

    /// Shows her line and mood when the clip actually starts sounding.
    private func announceClip(at startAt: CFTimeInterval, text: String, emotion: String, agentId: String?, first: Bool, token: Int) {
        let wait = max(0, startAt - CACurrentMediaTime())
        DispatchQueue.main.asyncAfter(deadline: .now() + wait) { [weak self] in
            MainActor.assumeIsolated {
                guard let self, token == self.gen else { return }
                if first, self.marks["firstAudio"] == nil {
                    self.mark("firstAudio")
                    self.emitTiming()
                }
                self.set(.speaking, agentId: agentId)
                self.emit("clip", ["text": text, "emotion": emotion, "agentId": agentId ?? ""])
            }
        }
    }

    /// Schedules 16-bit PCM; returns when it starts sounding on the media clock.
    private func schedule(_ bytes: [UInt8], rate: Double, on player: ReplyPlayer) -> CFTimeInterval? {
        guard player.schedulePCM(bytes, rate: rate) else {
            NSLog("[nef] schedulePCM refused %d bytes at %f", bytes.count, rate)
            return nil
        }
        // After the audio ran dry the player holds the piece back a little (TalkCore `Rebuffer`).
        return gaps.schedule(seconds: Double(bytes.count / 2) / rate, now: CACurrentMediaTime(), lead: max(0.02, player.lastStartDelay))
    }

    private func emitTiming() {
        emit("timing", marks.mapValues { $0 as Any })
    }

    /// The whole turn's numbers, once her voice has finished: first audio and the gaps heard.
    private func logTiming() {
        guard !marks.isEmpty else { return }
        var all = marks
        all["gaps"] = gaps.count
        all["gapMs"] = gaps.totalMs
        all["maxGapMs"] = gaps.maxMs
        all["audioMs"] = gaps.audioMs
        all["clipWaitMs"] = clipWaitMs
        all["boundaryGaps"] = boundaryGaps
        all["boundaryGapMs"] = boundaryGapMs
        all["replies"] = repliesStarted
        all["replyGapMs"] = replyGapMs
        let line = all.keys.sorted().map { "\($0)=\(all[$0]!)" }.joined(separator: " ")
        TalkDiagnostics.log("timing prefetch=\(prefetchThisTurn) \(line)")
        emit("timing", all.mapValues { $0 as Any })
    }

    // MARK: Ending

    private func turnEnded(_ outcome: Outcome) {
        TalkDiagnostics.log("turn ended \(outcome) handsFree=\(handsFree)")
        logTiming()
        MouthBus.shared.clear()
        switch outcome {
        case .replied:
            unheardInARow = 0
            guard handsFree else { return endSession() }
        case .unheard:
            unheardInARow += 1
            guard handsFree, unheardInARow < 2 else {
                notice("unheard", "Didn't catch that")
                return endSession()
            }
        case .failed:
            return endSession()
        }
        // Her voice's tail in the room mustn't start the next turn.
        set(.idle)
        let token = gen
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.45) { [weak self] in
            guard let self, token == self.gen, self.handsFree else { return }
            TalkDiagnostics.log("listening again")
            self.startListening()
        }
    }

    private func endSession() {
        handsFree = false
        set(.idle)
        emit("ended", [:])
        releaseAudio()
        sayHeldReminder()
    }

    /// Hands the audio back so music or a podcast the conversation paused resumes.
    private func releaseAudio() {
        player?.release()
        player = nil
        playerOnDuplex = false
        closeTalkOver()
        AudioSessionSetup.deactivate()
    }

    /// Cut everything in flight: the mic, the turn, her voice (and tell the hub to stop rendering it).
    /// `reason` "moved" when her voice went to another device: a read-back still waits for the yes there.
    private func cutOff(reason: String? = nil, keepTalkOverMic: Bool = false) {
        gen += 1
        // A touch line gives way to whatever cut in; one waiting behind it isn't said.
        touchGiveWay("something else started")
        stopMic()
        turnTask?.cancel()
        turnTask = nil
        speechChain?.cancel()
        speechChain = nil
        volumeRamp?.cancel()
        volumeRamp = nil
        player?.release()
        player = nil
        playerOnDuplex = false
        if !keepTalkOverMic { closeTalkOver() }
        pendingInterrupt = nil
        resume = nil
        resumeBuffer.removeAll(keepingCapacity: true)
        clipMarks = []
        turnSpeechIds = []
        gaps.reset()
        MouthBus.shared.clear()
        let ids = liveIds
        liveIds = []
        if !ids.isEmpty, let hub = HubStore.load() {
            Task.detached {
                var stop: [String: Any] = ["ids": Array(ids.suffix(50))]
                if let reason { stop["reason"] = reason }
                let body = try? JSONSerialization.data(withJSONObject: stop)
                guard let request = try? await HubHTTP.request(hub, "/api/speech/stop", method: "POST", body: body, contentType: "application/json") else { return }
                _ = try? await HubHTTP.data(request)
            }
        }
    }

    func stop(reason: String? = nil) {
        if phase == .listening { Haptics.play(.rigid) }
        cutOff(reason: reason)
        handsFree = false
        set(.idle)
        // Always: a stop between hands-free turns (already idle) still ends the Live Activity.
        emit("ended", [:])
        releaseAudio()
    }

    // MARK: One speaker at a time

    /// The screens pass on the hub's `speaker` event. Another device was used: whatever plays or
    /// listens here stops, and the stage says where her voice went.
    /// Returns whether this phone has her voice after it, for the notifications to follow.
    @discardableResult
    func setVoiceHere(_ here: Bool, name: String, seq: Int) -> Bool {
        // Word from before this phone's own claim: older than the claim's seq, or (while the hub's
        // answer to the claim is on its way) within a few seconds of it. It doesn't stop what just started.
        if !here, seq < claimSeq || (!claimSeqKnown && CACurrentMediaTime() - claimedAt < 3) { return voiceHere }
        voiceHere = here
        guard !here, conversing else { return voiceHere }
        TalkDiagnostics.log("speaker moved elsewhere while \(phase)")
        stop(reason: "moved")
        notice("moved", name.isEmpty ? "Her voice moved to your other device" : "Her voice moved to \(name)")
        return voiceHere
    }

    /// Pressing talk makes this phone the speaker at once, before anything is said, so the Mac
    /// goes quiet. (The turn itself claims it again on the hub.)
    private func claimSpeaker() {
        voiceHere = true
        claimedAt = CACurrentMediaTime()
        claimSeqKnown = false
        ReminderAlerts.claimed()
        guard let hub = HubStore.load() else { return }
        Task { [weak self] in
            guard let request = try? await HubHTTP.request(hub, "/api/speaker", method: "POST"),
                  let (data, response) = try? await HubHTTP.data(request), response.statusCode == 200,
                  let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
                  let seq = (json["seq"] as? NSNumber)?.intValue, let self else { return }
            self.claimSeq = max(self.claimSeq, seq)
            self.claimSeqKnown = true
        }
    }

    // MARK: Reminders out loud

    /// A reminder went off and this phone says it (the app is open and the owner used it last):
    /// her line in her voice, as on the Mac (`POST /api/threads/:id/speak`), with the stage
    /// showing it. During a conversation it waits until the conversation ends.
    /// `replay`: sent again on reconnect; skipped if its notification already rang here.
    func sayReminder(_ reminder: HeldReminder, replay: Bool) {
        guard voiceHere, !reminder.threadId.isEmpty, !reminder.messageId.isEmpty else { return }
        Task { [weak self] in
            if await ReminderAlerts.alreadyHandled(reminder.reminderId, dueAt: reminder.dueAt, replay: replay) {
                TalkDiagnostics.log("reminder: \(reminder.reminderId) already rang or was said here")
                return
            }
            self?.say(reminder)
        }
    }

    private func say(_ reminder: HeldReminder) {
        guard voiceHere else { return }
        if conversing {
            heldReminders.append(reminder)
            return
        }
        let (threadId, messageId, agentId, line) = (reminder.threadId, reminder.messageId, reminder.agentId, reminder.line)
        // A reminder is said out loud now: a touch line on its way gives way to it.
        touchGiveWay("she's saying a reminder")
        gen += 1
        let token = gen
        TalkDiagnostics.log("reminder: saying \(messageId)")
        speechChain = Task { [weak self] in
            guard let self, let hub = HubStore.load() else { return }
            let body = try? JSONSerialization.data(withJSONObject: ["messageId": messageId])
            guard let request = try? await HubHTTP.request(hub, "/api/threads/\(threadId)/speak", method: "POST", body: body, contentType: "application/json"),
                  let (data, response) = try? await HubHTTP.data(request) else { return }
            guard token == self.gen, self.voiceHere, response.statusCode == 200, !data.isEmpty else {
                TalkDiagnostics.log("reminder: no audio (\(response.statusCode))")
                return
            }
            do { try AudioSessionSetup.activate(recording: false) } catch { return }
            let type = (response.value(forHTTPHeaderField: "content-type") ?? "").lowercased()
            let ext = type.contains("wav") ? "wav" : type.contains("mp4") || type.contains("aac") ? "m4a" : "mp3"
            let player = self.ensurePlayer(talkOver: false)
            guard player.scheduleFile(data, fileExtension: ext) else { return }
            // Not a reply: talking over it must not report the last reply as cut off.
            self.clipMarks = []
            self.turnSpeechIds = []
            self.set(.speaking, agentId: agentId)
            self.emit("clip", ["text": line, "emotion": "default", "agentId": agentId, "reminder": true])
            ReminderAlerts.said(reminder.reminderId, dueAt: reminder.dueAt)
            await player.drain()
            guard token == self.gen else { return }
            self.speechChain = nil
            MouthBus.shared.clear()
            self.endSession()
        }
    }

    // MARK: Read aloud

    /// One of her past replies in her voice, from the chat's menu (`POST /api/threads/:id/speak`):
    /// it stops whatever was going on, shows thinking while the hub renders it, then plays it
    /// like a reply (her mouth follows, Stop stops it).
    func readAloud(threadId: String, messageId: String) {
        guard !threadId.isEmpty, !messageId.isEmpty else { return }
        cutOff()
        handsFree = false
        claimSpeaker()
        self.threadId = threadId
        let token = gen
        TalkDiagnostics.log("read aloud: \(messageId)")
        set(.thinking)
        speechChain = Task { [weak self] in
            guard let self else { return }
            guard let hub = HubStore.load() else {
                self.notice("notPaired", "Pair with your Mac first")
                return self.endSession()
            }
            let body = try? JSONSerialization.data(withJSONObject: ["messageId": messageId])
            let fetched: (Data, HTTPURLResponse)?
            if let request = try? await HubHTTP.request(hub, "/api/threads/\(threadId)/speak", method: "POST", body: body, contentType: "application/json") {
                fetched = try? await HubHTTP.data(request)
            } else {
                fetched = nil
            }
            guard token == self.gen else { return }
            guard let (data, response) = fetched, response.statusCode == 200, !data.isEmpty else {
                TalkDiagnostics.log("read aloud: no audio (\(fetched?.1.statusCode ?? 0))")
                self.notice("failed", "Couldn't read that aloud")
                return self.endSession()
            }
            do { try AudioSessionSetup.activate(recording: false) } catch { return self.endSession() }
            let type = (response.value(forHTTPHeaderField: "content-type") ?? "").lowercased()
            let ext = type.contains("wav") ? "wav" : type.contains("mp4") || type.contains("aac") ? "m4a" : "mp3"
            let player = self.ensurePlayer(talkOver: false)
            guard player.scheduleFile(data, fileExtension: ext) else { return self.endSession() }
            // Not a reply in this turn: talking over it must not report a reply as cut off.
            self.clipMarks = []
            self.turnSpeechIds = []
            self.set(.speaking)
            self.emit("clip", ["text": "", "emotion": "default", "messageId": messageId, "readAloud": true])
            await player.drain()
            guard token == self.gen else { return }
            self.speechChain = nil
            MouthBus.shared.clear()
            self.endSession()
        }
    }

    // MARK: Touch lines out loud

    /// She was touched on stage and has a line for it (the stage page fetched it): her clip
    /// plays here, through the same player and session as her replies, so the silent switch
    /// doesn't mute it, nothing fights over the audio session, and her mouth follows it
    /// (`MouthBus`). Said whenever she isn't answering (`TouchTurn`): idle, or listening in a
    /// conversation. Listening goes on while the clip comes; once it's here the mic waits while
    /// she says it (not if the owner has started talking) and listens again after, and talking
    /// over her line works as over a reply. Behind her last touch line it waits its turn.
    /// `done(true)` once it has played, `done(false)` if it never started.
    func sayTouch(path: String, agentId: String, line: String, done: @escaping @MainActor (Bool) -> Void) {
        let touch = PendingTouch(path: path, agentId: agentId, line: line, asked: CACurrentMediaTime(), done: done)
        guard TouchClipPath.isAllowed(path) else {
            reportTouch(clip: path, outcome: "failed", reason: "not a touch clip", ms: touch.ms)
            return done(false)
        }
        switch TouchTurn.decide(phase: phase.rawValue, ownerTalking: ownerTalkingNow, touchPlaying: touchPlaying) {
        case .skip(let why):
            reportTouch(clip: path, outcome: "skipped", reason: why, ms: touch.ms)
            done(false)
        case .queue:
            // Only the newest waits: an older one waiting was answered by her face.
            if let older = touchQueued {
                reportTouch(clip: older.path, outcome: "skipped", reason: "a newer touch came", ms: older.ms)
                older.done(false)
            }
            touchQueued = touch
        case .play:
            playTouch(touch)
        }
    }

    /// One touch line asked for, with who to tell when it's over.
    private struct PendingTouch {
        let path: String
        let agentId: String
        let line: String
        let asked: CFTimeInterval
        let done: @MainActor (Bool) -> Void
        var ms: Int { Int((CACurrentMediaTime() - asked) * 1000) }
    }

    /// The owner is talking in the listen under way (or a word has just begun).
    private var ownerTalkingNow: Bool {
        phase == .listening && TouchTurn.ownerTalking(heard: vad.heard, quietMs: quietMs)
    }

    /// The touch line in flight is called off for something else (`why`), and the one waiting with it.
    private func touchGiveWay(_ why: String) {
        guard touchPlaying || touchQueued != nil else { return }
        touchSerial += 1
        touchGaveWay = why
        touchPlaying = false
        touchVoicing = false
        touchResumeListen = false
        touchTask?.cancel()
        touchTask = nil
        if let waiting = touchQueued {
            touchQueued = nil
            reportTouch(clip: waiting.path, outcome: "skipped", reason: why, ms: waiting.ms)
            waiting.done(false)
        }
    }

    private func playTouch(_ touch: PendingTouch) {
        touchSerial += 1
        let serial = touchSerial
        touchPlaying = true
        touchGaveWay = nil
        touchTask = Task { [weak self] in
            guard let self else { return touch.done(false) }
            var started = false
            var outcome = "failed"
            var reason = "stopped"
            defer {
                // Called off (a reminder, the owner pressing talk, a reply): skipped, for that reason.
                let calledOff = serial != self.touchSerial
                if started { outcome = "played" } else if calledOff, let why = self.touchGaveWay { outcome = "skipped"; reason = why }
                touch.done(started)
                self.reportTouch(clip: touch.path, outcome: outcome, reason: started ? nil : reason, ms: touch.ms)
                // Whatever happened, a touch line that wasn't called off is over now: never left "playing".
                if !calledOff { self.touchFinished(started: started) }
            }
            guard let hub = HubStore.load() else { reason = "not linked to a hub"; return }
            if Self.touchTestReminder, !self.touchTestReminderSent {
                // Simulator check: a reminder goes off while this clip is still coming (a slow clip).
                self.touchTestReminderSent = true
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { [weak self] in
                    self?.say(HeldReminder(threadId: "touch-test", messageId: "touch-test", agentId: touch.agentId, line: "", reminderId: -1, dueAt: "", at: Date()))
                }
                try? await Task.sleep(for: .milliseconds(800))
            }
            guard var request = try? await HubHTTP.request(hub, touch.path) else { reason = "hub out of reach"; return }
            // The hub may still be rendering it (a voice not yet cached): give it time. A listen goes on meanwhile.
            request.timeoutInterval = 30
            guard let (data, response) = try? await HubHTTP.data(request) else { reason = "the clip didn't come"; return }
            guard serial == self.touchSerial, !Task.isCancelled else { return }
            guard response.statusCode == 200, !data.isEmpty else { reason = "no audio (\(response.statusCode))"; return }
            // What is she doing now that it's here?
            switch TouchTurn.whenReady(phase: self.phase.rawValue, ownerTalking: self.ownerTalkingNow) {
            case .skip(let why):
                outcome = "skipped"
                reason = why
                return
            case .play(let cutListen):
                if cutListen {
                    // The mic waits while she says it: her own line mustn't be taken for the owner's words.
                    TalkDiagnostics.log("touch: listening waits for her line")
                    self.stopMic()
                    self.touchResumeListen = true
                }
            }
            // Her voice now: a listen-again on its way waits for her.
            self.gen += 1
            do { try AudioSessionSetup.activate(recording: false) } catch {
                reason = "audio session refused (\((error as NSError).code))"
                return
            }
            let type = (response.value(forHTTPHeaderField: "content-type") ?? "").lowercased()
            let ext = type.contains("wav") ? "wav" : type.contains("mp4") || type.contains("aac") ? "m4a" : "mp3"
            // In a conversation, through the talk-over engine: the echo canceller hears her, so the owner
            // can talk over her line (and her own voice isn't taken for theirs).
            let player = self.ensurePlayer(talkOver: self.duplex != nil)
            guard player.scheduleFile(data, fileExtension: ext) else { reason = "the player refused the clip"; return }
            started = true
            TalkDiagnostics.log("touch: playing \(touch.path) (\(data.count) bytes)")
            // Not a reply: talking over it must not report the last reply as cut off.
            self.clipMarks = []
            self.turnSpeechIds = []
            if self.duplex != nil, self.talkOverMode != .off {
                // Talking over her line: a fresh detector, and what they say becomes the next turn.
                self.detector = TalkOverDetector(tuning: TalkOverDetector.tuning(herLevelCounts: self.talkOverMode == .speaker))
            }
            self.touchVoicing = true
            self.set(.speaking, agentId: touch.agentId)
            self.emit("clip", ["text": touch.line, "emotion": "default", "agentId": touch.agentId, "touch": true])
            await player.drain()
        }
    }

    /// Her touch line is over (played, skipped or failed): the one waiting behind it, else the listen
    /// it stopped goes on (or a conversation listens again), else the session ends as before.
    private func touchFinished(started: Bool) {
        touchPlaying = false
        touchVoicing = false
        touchTask = nil
        if started { MouthBus.shared.clear() }
        if let next = touchQueued {
            touchQueued = nil
            if CACurrentMediaTime() - next.asked < TouchTurn.queueMaxAge {
                if phase == .speaking { set(.idle) }
                return playTouch(next)
            }
            reportTouch(clip: next.path, outcome: "skipped", reason: "waited too long", ms: next.ms)
            next.done(false)
        }
        let sameTurn = touchResumeListen
        touchResumeListen = false
        // Her line took the voice from a conversation (or a listen): listen again. A line that never
        // played left any listen (and a listen-again on its way) as it was.
        guard sameTurn || (started && handsFree) else {
            if started { endSession() }
            return
        }
        // Her voice's tail in the room mustn't start the next turn.
        set(.idle)
        // The listen her line stopped carries on as the same turn (the same wait for the owner to start).
        if sameTurn { turnInSession = max(0, turnInSession - 1) }
        let token = gen
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.45) { [weak self] in
            guard let self, token == self.gen, !self.touchPlaying, self.phase == .idle else { return }
            TalkDiagnostics.log("touch: listening again")
            self.startListening()
        }
    }

    /// What became of a touch line, for the hub's log (`POST /api/stage/touch-result`). Best effort.
    func reportTouch(clip: String?, outcome: String, reason: String?, via: String = "app", ms: Int? = nil) {
        guard let hub = HubStore.load() else { return }
        var body: [String: Any] = ["outcome": outcome, "via": via]
        if let clip, !clip.isEmpty { body["clip"] = clip }
        if let reason, !reason.isEmpty { body["reason"] = String(reason.prefix(120)) }
        if let ms { body["ms"] = max(0, ms) }
        TalkDiagnostics.log("touch: \(outcome)\(reason.map { ": \($0)" } ?? "") \(clip ?? "")")
        Task.detached {
            guard let data = try? JSONSerialization.data(withJSONObject: body),
                  let request = try? await HubHTTP.request(hub, "/api/stage/touch-result", method: "POST", body: data, contentType: "application/json") else { return }
            _ = try? await HubHTTP.data(request)
        }
    }

    /// One held during a conversation, if it went off in the last two minutes.
    private func sayHeldReminder() {
        heldReminders.removeAll { Date().timeIntervalSince($0.at) > 120 }
        guard !heldReminders.isEmpty else { return }
        let next = heldReminders.removeFirst()
        let token = gen
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { [weak self] in
            guard let self, token == self.gen, !self.conversing else { return }
            self.say(next)
        }
    }
}

// MARK: - Talking over her

extension TalkEngine {
    /// What she was saying right now, for the hub: this turn's replies playing or queued, and the
    /// words of the clips heard of the one cut off. Nil when nothing of hers is under way.
    private func interruptNow() -> InterruptPayload? {
        guard phase == .speaking || ((phase == .thinking || phase == .sending) && !turnSpeechIds.isEmpty) else { return nil }
        return InterruptPayload.build(marks: clipMarks, speechIds: turnSpeechIds, now: CACurrentMediaTime())
    }

    /// Decides how talk-over works for the reply on its way, and opens its mic if it needs one.
    /// Called as a voice turn is sent, so the mic is ready by her first word.
    private func prepareTalkOver() {
        let route = TalkOverSettings.route()
        let mode = TalkOverMode.choose(on: TalkOverSettings.on, speaker: TalkOverSettings.speaker, bluetooth: TalkOverSettings.bluetooth, route: route,
                                       spoken: spokenTurn && Self.testFiles == nil && AudioSessionSetup.permission == .granted)
        if Self.testOpenMic {
            // Simulator check: the open test mic stands in for the talk-over mic, as with headphones.
            talkOverMode = testMicOpen ? .headphones : .off
            detector = TalkOverDetector(tuning: TalkOverDetector.tuning(herLevelCounts: false))
            return
        }
        if mode != talkOverMode || (duplex.map { $0.voiceProcessing != mode.voiceProcessing } ?? false) { closeTalkOver() }
        // The player is reused across a hands-free session: start each reply at full volume.
        restoreVolume()
        talkOverMode = mode
        detector = TalkOverDetector(tuning: TalkOverDetector.tuning(herLevelCounts: mode == .speaker))
        // A player from before (another route) that doesn't go through the echo canceller: a new one.
        if mode == .speaker, player != nil, !playerOnDuplex, speechChain == nil {
            player?.release()
            player = nil
        }
        guard mode != .off, duplex == nil else { return }
        let mic = DuplexMic(voiceProcessing: mode.voiceProcessing)
        do {
            let stream = try mic.start()
            mic.onRestart = { [weak self] in self?.player?.engineRestarted() }
            duplex = mic
            recentMic.clear()
            frameBuffer.removeAll(keepingCapacity: true)
            duplexPump = Task { [weak self] in
                for await chunk in stream {
                    guard let self else { return }
                    self.duplexChunk(chunk)
                }
            }
            TalkDiagnostics.log("talk-over: mic open (\(mode), \(TalkOverSettings.describeRoute()))")
        } catch {
            TalkDiagnostics.log("talk-over: the mic didn't open: \(error.localizedDescription)")
            talkOverMode = .off
        }
    }

    /// The open test mic: the file at the pace of live audio, then silence, through the same path as
    /// the talk-over mic's chunks (`duplexChunk`).
    private func openTestMic(_ file: URL) {
        guard !testMicOpen else { return }
        testMicOpen = true
        recentMic.clear()
        frameBuffer.removeAll(keepingCapacity: true)
        TalkDiagnostics.log("test: open mic from \(file.lastPathComponent)")
        testFeed = Task { [weak self] in
            let samples = await Task.detached { TestFeed.readMono16k(file) ?? [] }.value
            let step = WAV.sampleRate / 10
            var offset = 0
            // The file, then up to two minutes of quiet.
            while offset < samples.count + WAV.sampleRate * 120 {
                guard !Task.isCancelled, let self, self.testMicOpen else { return }
                let chunk: [Float] = (offset..<(offset + step)).map { $0 < samples.count ? samples[$0] : 0 }
                if offset < samples.count, offset + step >= samples.count { TalkDiagnostics.log("test: open mic file done") }
                self.duplexChunk(MicChunk(samples: chunk, at: CACurrentMediaTime()))
                offset += step
                try? await Task.sleep(for: .milliseconds(100))
            }
        }
    }

    /// Closes the talk-over mic (and turns voice processing off). The player on its engine goes first.
    private func closeTalkOver() {
        if testMicOpen {
            testMicOpen = false
            testFeed?.cancel()
            testFeed = nil
        }
        if playerOnDuplex {
            player?.release()
            player = nil
            playerOnDuplex = false
        }
        duplexPump?.cancel()
        duplexPump = nil
        listeningOnDuplex = false
        if let duplex {
            self.duplex = nil
            duplex.stop()
            TalkDiagnostics.log("talk-over: mic closed")
        }
        recentMic.clear()
        frameBuffer.removeAll(keepingCapacity: true)
    }

    /// The next listening turn reads the talk-over mic, already open: after she was talked over
    /// (`prefill` is what they said so far), or the next hands-free turn.
    private func listenOnDuplex(prefill: [Float], carry: [Int16], token: Int) -> Bool {
        guard micOpen else { return false }
        turnInSession += 1
        vad = VoiceActivity()
        quietMs = .infinity
        vad.waitMs = turnInSession > 1 ? 8_000 : 30_000
        samples = carry
        samples.reserveCapacity(16_000 * 10)
        listeningOnDuplex = true
        set(.listening)
        liveWords.start()
        if !prefill.isEmpty {
            TalkDiagnostics.log(String(format: "listening on the talk-over mic (%.1fs already heard)", Double(prefill.count) / 16_000))
        }
        // What they said before she stopped, as if it had just come in (100 ms at a time).
        var offset = 0
        while offset < prefill.count, phase == .listening, token == gen {
            take(Array(prefill[offset..<min(offset + 1_600, prefill.count)]))
            offset += 1_600
        }
        return true
    }

    /// One chunk from the talk-over mic: the listening turn's audio, or the detector's while she speaks.
    private func duplexChunk(_ chunk: MicChunk) {
        if phase == .listening, listeningOnDuplex {
            take(chunk.samples)
            return
        }
        recentMic.push(chunk.samples)
        if resume != nil { watchResume(chunk) }
        guard phase == .speaking, talkOverMode != .off, !detector.cut, !liveIds.isEmpty || touchVoicing else {
            frameBuffer.removeAll(keepingCapacity: true)
            return
        }
        if frameBuffer.isEmpty { frameAt = chunk.at }
        frameBuffer.append(contentsOf: chunk.samples)
        let size = TalkOverDetector.frameSamples
        let rate = Double(TalkOverDetector.sampleRate)
        var offset = 0
        while frameBuffer.count - offset >= size {
            let frame = frameBuffer[offset..<(offset + size)]
            let at = frameAt + Double(offset) / rate
            let her = talkOverMode == .speaker ? levels.held(at: at) : -120
            switch detector.push(micDb: TalkOverDetector.db(frame), playbackDb: her) {
            case .duck?: duck(true)
            case .restore?: duck(false)
            case .hold?: hold()
            case .resume?:
                TalkDiagnostics.log("talk-over: quiet without her voice, it was her echo; back to full (bar +\(Int(Float(detector.raises) * detector.tuning.raiseDb)) dB)")
                duck(false)
            case .cut?:
                frameBuffer.removeAll(keepingCapacity: true)
                talkedOver(chunkSeconds: Double(chunk.samples.count) / rate)
                return
            case nil: break
            }
            offset += size
        }
        frameBuffer.removeFirst(offset)
        frameAt += Double(offset) / rate
    }

    /// Ducked to 40% while they start talking; back to full after half a second of quiet.
    private func duck(_ on: Bool) {
        TalkDiagnostics.log(on ? "talk-over: duck" : "talk-over: back to full")
        rampVolume(to: on ? Self.duckVolume : 1)
        emit("talkOver", ["state": on ? "ducked" : "full"])
    }

    static let duckVolume: Float = 0.4

    /// Held: she goes silent at once (still running, so nothing is lost if it was her echo) while
    /// the mic is checked without her voice in the room.
    private func hold() {
        TalkDiagnostics.log("talk-over: hold (checking the mic without her)")
        rampVolume(to: 0, steps: 2)
        emit("talkOver", ["state": "ducked"])
    }

    /// Back to full at once, with any ramp in flight called off.
    private func restoreVolume() {
        volumeRamp?.cancel()
        volumeRamp = nil
        player?.volume = 1
    }

    /// About 90 ms (`steps` × 15 ms), so the change doesn't click.
    private func rampVolume(to target: Float, steps: Int = 6) {
        volumeRamp?.cancel()
        guard let player else { return }
        let from = player.volume
        volumeRamp = Task { [weak self] in
            for step in 1...steps {
                try? await Task.sleep(for: .milliseconds(15))
                guard !Task.isCancelled, let self, self.player === player else { return }
                player.volume = from + (target - from) * Float(step) / Float(steps)
            }
        }
    }

    /// They kept talking: she stops, the rest of her reply is called off (`/api/speech/stop`), and
    /// what they're saying becomes the next turn, from just before they started.
    private func talkedOver(chunkSeconds: Double) {
        let payload = interruptNow()
        let prefill = recentMic.tail(detector.spokenMs / 1000 + RecentMic.preRollSeconds + chunkSeconds)
        TalkDiagnostics.log("talk-over: cut her off (\(payload?.speechIds.count ?? 0) replies, heard \(payload?.heardText.count ?? 0) characters)")
        emit("talkOver", ["state": "cut"])
        cutOff(keepTalkOverMic: true)
        MouthBus.shared.clear()
        pendingInterrupt = payload
        cutHerText = payload?.heardText ?? ""
        startListening(prefill: prefill, afterCut: true)
    }

    /// Between the send and her voice: are they going on with what they were saying?
    private func watchResume(_ chunk: MicChunk) {
        guard var watch = resume else { return }
        let started = marks["firstAudio"] != nil || clipMarks.contains { $0.startsAt != nil }
        guard TurnResume.allowed(phase: phase.rawValue, herVoiceStarted: started, touchVoicing: touchVoicing) else {
            resume = nil
            resumeBuffer.removeAll(keepingCapacity: true)
            return
        }
        resumeBuffer.append(contentsOf: chunk.samples)
        let size = TalkOverDetector.frameSamples
        var offset = 0
        var wentOn = false
        while !wentOn, resumeBuffer.count - offset >= size {
            wentOn = watch.push(micDb: TalkOverDetector.db(resumeBuffer[offset..<(offset + size)]))
            offset += size
        }
        resumeBuffer.removeFirst(offset)
        resume = watch.expired ? nil : watch
        if wentOn { wentOnTalking(spokenMs: watch.spokenMs + Double(resumeBuffer.count) / Double(TalkOverDetector.sampleRate) * 1000) }
    }

    /// They went on talking before she answered: the turn on its way is called off and what they
    /// say now continues it. The hub hadn't heard the first part: it goes again, joined. It had: it's
    /// in the chat, and only the rest goes; the reply it started (never heard) is removed.
    private func wentOnTalking(spokenMs: Double) {
        let heardByHub = marks["heard"] != nil
        let carry = TurnResume.carried(previous: sentSamples, heardByHub: heardByHub)
        let ids = turnSpeechIds
        let prefill = recentMic.tail(spokenMs / 1000 + RecentMic.preRollSeconds)
        TalkDiagnostics.log(String(format: "went on talking %.1fs after the send (hub %@); the same turn", (CACurrentMediaTime() - spokeEndAt), heardByHub ? "had heard the first part" : "hadn't heard it yet, sent again joined"))
        cutOff(keepTalkOverMic: true)
        // Takes the chat over on the hub: without an interruption a chat still answering refuses the
        // next turn (409). Nothing of hers was heard: a reply it started is removed.
        pendingInterrupt = InterruptPayload(speechIds: Array(ids.prefix(50)), heardText: "")
        startListening(prefill: prefill, carry: carry)
    }
}

/// Simulator checks, from launch arguments: `-NefTalkThread <chat id>` with
/// `-NefTalkTestWav a.wav,b.wav` starts a hands-free conversation a few seconds after launch,
/// reading the files in place of the mic (one per turn, then silence ends it). Nothing happens
/// without both.
///
/// Debug builds only: `-NefTalkDry YES` ends each turn where it would post to the hub (for
/// checking live words, haptics and the Live Activity without writing to a real chat), logging
/// the live words; `-NefTalkActivity YES` starts the way the Action button does, Live Activity
/// included (`simctl privacy grant microphone` first). `-NefTalkActivityDemo YES` (or one phase:
/// listening, thinking, tool, longtool, replying, japanese) puts up a made-up Live Activity, no
/// hub or mic needed (`TalkLauncher.demo`).
public enum TalkTestHook {
    #if DEBUG
    static let dry = UserDefaults.standard.bool(forKey: "NefTalkDry")
    #endif

    @MainActor public static func start() {
        let defaults = UserDefaults.standard
        #if DEBUG
        if let demo = defaults.string(forKey: "NefTalkActivityDemo"), !demo.isEmpty, #available(iOS 16.2, *) {
            // After TalkLauncher.appLaunched has cleared activities left from before.
            DispatchQueue.main.asyncAfter(deadline: .now() + 2) {
                MainActor.assumeIsolated { TalkLauncher.demo(demo) }
            }
            return
        }
        #endif
        guard let thread = defaults.string(forKey: "NefTalkThread"), defaults.string(forKey: "NefTalkTestWav") != nil else { return }
        #if DEBUG
        if dry {
            _ = TalkEngine.shared.addListener { name, data in
                if name == "liveWords" { TalkDiagnostics.log("dry run: liveWords \(data)") }
            }
        }
        #endif
        DispatchQueue.main.asyncAfter(deadline: .now() + 5) {
            MainActor.assumeIsolated {
                #if DEBUG
                if defaults.bool(forKey: "NefTalkActivity"), #available(iOS 16.2, *) {
                    HubStore.threadId = thread
                    Task {
                        do { try await TalkLauncher.startFromIntent(inForeground: true) } catch { TalkDiagnostics.log("test activity: \(error)") }
                    }
                    return
                }
                #endif
                TalkEngine.shared.listen(threadId: thread, handsFree: true)
            }
        }
    }
}
