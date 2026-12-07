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
    /// When everything scheduled so far finishes sounding, on the media clock.
    private var audioEndsAt: CFTimeInterval = 0

    // Hands-free: listen again after each reply until you go quiet.
    private var handsFree = false
    private var turnInSession = 0
    private var unheardInARow = 0
    private var threadId = ""

    // Latency marks for the turn in flight (media clock).
    private var spokeEndAt: CFTimeInterval = 0
    private var marks: [String: Int] = [:]

    private init() {
        TalkDiagnostics.install()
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
            MainActor.assumeIsolated { TalkEngine.shared.stop() }
        }
        center.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated { TalkEngine.shared.stop() }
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

    func listen(threadId: String, handsFree: Bool) {
        TalkDiagnostics.log("listen handsFree=\(handsFree) appState=\(UIApplication.shared.applicationState.rawValue)")
        cutOff()
        self.threadId = threadId
        self.handsFree = handsFree
        turnInSession = 0
        unheardInARow = 0
        HubStore.threadId = threadId
        startListening()
    }

    private func startListening() {
        gen += 1
        let token = gen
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
            try AudioSessionSetup.activate(recording: Self.testFiles == nil)
        } catch {
            TalkDiagnostics.log("audio session failed: \(error)")
            notice("failed", "The microphone is busy")
            endSession()
            return
        }
        turnInSession += 1
        vad = VoiceActivity()
        // A follow-up waits 8 s for you to start; the first press waits as long as the web page.
        vad.waitMs = turnInSession > 1 ? 8_000 : 30_000
        samples = []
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
        let now = CACurrentMediaTime()
        if now - levelAt > 1.0 / 15 {
            levelAt = now
            emit("level", ["level": min(1, Double(level) * 4)])
        }
        switch vad.push(level: level, ms: ms) {
        case .speech?: emit("speech", [:])
        case .end?, .max?: endCapture(send: true)
        case .idle?: endCapture(send: false)
        case nil: break
        }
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
        testFeed?.cancel()
        testFeed = nil
        mic?.stop()
        mic = nil
        micStream?.finish()
        micStream = nil
        captureTask = nil
    }

    private func endCapture(send: Bool) {
        stopMic()
        guard send else {
            // Nobody spoke: the first press says so; a session under way ends quietly.
            if turnInSession <= 1 { notice("unheard", "Didn't catch that") }
            endSession()
            return
        }
        let wav = WAV.encode(samples)
        samples = []
        spokeEndAt = CACurrentMediaTime()
        marks = [:]
        set(.sending)
        runTurn(spoken: true) { hub in
            try await HubHTTP.request(hub, "/api/threads/\(self.threadId)/listen", method: "POST", body: wav, contentType: "audio/wav")
        }
    }

    // MARK: Typed

    func send(threadId: String, text: String, speak: Bool) {
        cutOff()
        handsFree = false
        self.threadId = threadId
        HubStore.threadId = threadId
        gen += 1
        spokeEndAt = CACurrentMediaTime()
        marks = [:]
        set(.thinking)
        if speak { try? AudioSessionSetup.activate(recording: false) }
        let body = try? JSONSerialization.data(withJSONObject: ["content": text, "speak": speak])
        runTurn(spoken: speak) { hub in
            try await HubHTTP.request(hub, "/api/threads/\(threadId)/messages", method: "POST", body: body, contentType: "application/json")
        }
    }

    // MARK: A turn

    private enum Outcome { case replied, unheard, failed }

    private func runTurn(spoken: Bool, _ build: @escaping (StoredHub) async throws -> URLRequest) {
        let token = gen
        turnTask = Task { [weak self] in
            guard let self else { return }
            let outcome = await self.readTurn(token: token, spoken: spoken, build)
            // Her voice finishes before the turn counts as over.
            await self.speechChain?.value
            guard token == self.gen else { return }
            self.turnEnded(outcome)
        }
    }

    private func readTurn(token: Int, spoken: Bool, _ build: (StoredHub) async throws -> URLRequest) async -> Outcome {
        guard let hub = HubStore.load() else {
            notice("notPaired", "Pair with your Mac first")
            return .failed
        }
        do {
            let request = try await build(hub)
            let (bytes, response) = try await HubHTTP.bytes(request)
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
        let previous = speechChain
        speechChain = Task { [weak self] in
            await previous?.value
            guard let self, token == self.gen else { return }
            await self.play(id, agentId: agentId, token: token)
        }
    }

    private func ensurePlayer() -> ReplyPlayer {
        if let player { return player }
        let made = ReplyPlayer()
        made.onOutput { buffer in MouthBus.shared.push(buffer) }
        player = made
        return made
    }

    private func play(_ id: String, agentId: String?, token: Int) async {
        guard let hub = HubStore.load() else { return }
        let player = ensurePlayer()
        var index = 0
        var failures = 0
        while token == gen {
            let request: URLRequest
            do {
                request = try await HubHTTP.request(hub, "/api/speech/\(id)/\(index)")
            } catch { break }
            guard let (bytes, response) = try? await HubHTTP.bytes(request), token == gen else { break }
            if response.statusCode == 204 || response.statusCode == 404 { break }
            if response.statusCode != 200 {
                // One sentence failed to voice: skip it. Anything else (unlinked, hub trouble) ends the reply.
                failures += 1
                guard response.statusCode == 502, response.value(forHTTPHeaderField: "x-nef-clip-failed") != nil, failures < 4 else { break }
                index += 1
                continue
            }
            failures = 0
            let text = (response.value(forHTTPHeaderField: "x-nef-clip-text") ?? "").removingPercentEncoding ?? ""
            let emotion = response.value(forHTTPHeaderField: "x-nef-emotion") ?? "default"
            let type = response.value(forHTTPHeaderField: "content-type") ?? ""
            var announced = false
            func announce(_ startAt: CFTimeInterval) {
                guard !announced else { return }
                announced = true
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
                    let start = max(CACurrentMediaTime(), audioEndsAt)
                    audioEndsAt = start + 1
                    announce(start)
                }
            }
            index += 1
        }
        if token == gen { await player.drain() }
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
        let start = max(CACurrentMediaTime() + 0.02, audioEndsAt)
        audioEndsAt = start + Double(bytes.count / 2) / rate
        return start
    }

    private func emitTiming() {
        emit("timing", marks.mapValues { $0 as Any })
    }

    // MARK: Ending

    private func turnEnded(_ outcome: Outcome) {
        TalkDiagnostics.log("turn ended \(outcome) handsFree=\(handsFree)")
        if marks["firstAudio"] == nil, !marks.isEmpty { emitTiming() }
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
    }

    /// Hands the audio back so music or a podcast the conversation paused resumes.
    private func releaseAudio() {
        player?.stop()
        player?.onOutput(nil)
        player = nil
        AudioSessionSetup.deactivate()
    }

    /// Cut everything in flight: the mic, the turn, her voice (and tell the hub to stop rendering it).
    private func cutOff() {
        gen += 1
        stopMic()
        turnTask?.cancel()
        turnTask = nil
        speechChain?.cancel()
        speechChain = nil
        player?.stop()
        player?.onOutput(nil)
        player = nil
        audioEndsAt = 0
        MouthBus.shared.clear()
        let ids = liveIds
        liveIds = []
        if !ids.isEmpty, let hub = HubStore.load() {
            Task.detached {
                let body = try? JSONSerialization.data(withJSONObject: ["ids": Array(ids.suffix(50))])
                guard let request = try? await HubHTTP.request(hub, "/api/speech/stop", method: "POST", body: body, contentType: "application/json") else { return }
                _ = try? await HubHTTP.data(request)
            }
        }
    }

    func stop() {
        cutOff()
        handsFree = false
        set(.idle)
        // Always: a stop between hands-free turns (already idle) still ends the Live Activity.
        emit("ended", [:])
        releaseAudio()
    }
}
