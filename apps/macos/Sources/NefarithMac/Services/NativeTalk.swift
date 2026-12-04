import AVFoundation
import AppKit
import Observation

/// Something to tell the owner in the pill after a native talk didn't go through.
enum TalkNotice: Equatable, Sendable {
    case micDenied, hubDown, unheard, busy, voicesStarting, failed

    var text: String {
        switch self {
        case .micDenied: "Allow the microphone in System Settings"
        case .hubDown: "Can't reach the hub"
        case .unheard: "Didn't catch that"
        case .busy: "She's still answering"
        case .voicesStarting: "Voices are still starting"
        case .failed: "Something went wrong"
        }
    }

    /// The pill's button, if this notice has something to fix.
    var actionTitle: String? { self == .micDenied ? "Open Settings" : nil }

    var seconds: Double { self == .micDenied ? 8 : 3.5 }
}

/// Talking with the window closed, like Siri: listen on the Mac's mic, send the clip to the
/// hub's `/listen`, read the turn's SSE, and play her spoken reply. Drives `model.presence`,
/// `model.micLevel` and `model.onStage`, so the menu bar item and the pill follow along.
///
/// Nothing runs while idle: the capture engine stops as soon as the clip is taken, the
/// playback engine as soon as she's done.
///
/// Test hook: with `NEF_TALK_TEST_WAV=/path/to.wav` in the environment, the clip comes from
/// that file instead of the mic (paced like live audio); the rest runs unchanged.
@MainActor
@Observable
final class NativeTalk {
    enum Phase: Equatable { case idle, listening, thinking, speaking }

    private(set) var phase: Phase = .idle

    private let model: AppModel
    /// Opens a native screen the companion asked for (`action` events).
    var openView: (String) -> Void = { _ in }
    /// A turn finished: the theatre should reload the open chat.
    var turnFinished: () -> Void = {}

    private var generation = 0
    private var addressed: Companion?
    private var capture: MicCapture?
    private var feeder: Task<Void, Never>?
    private var chunks: AsyncStream<[Float]>.Continuation?
    private var samples: [Float] = []
    private var vad = VoiceActivity()
    private var lastLevelAt = Date.distantPast
    private var work: Task<Void, Never>?
    private var player: ReplyPlayer?
    private var speechIds: [String] = []
    private var noticeTask: Task<Void, Never>?

    nonisolated static let testWAV: URL? = {
        guard let path = ProcessInfo.processInfo.environment["NEF_TALK_TEST_WAV"], !path.isEmpty else { return nil }
        return URL(fileURLWithPath: path)
    }()

    init(model: AppModel) {
        self.model = model
    }

    var isActive: Bool { phase != .idle }

    // MARK: Owner actions

    /// The talk shortcut: start, send, cancel or barge in, depending on where we are.
    func toggle(addressing companion: Companion? = nil) {
        switch phase {
        case .idle: start(addressing: companion)
        case .listening: stopListening()
        case .thinking: cancel()
        case .speaking:
            bargeIn()
            start(addressing: companion)
        }
    }

    /// Escape: drop everything, say nothing.
    func cancel() {
        if phase != .idle { Self.log("cancelled while \(phase)") }
        let ids = speechIds
        reset()
        if !ids.isEmpty { Task { await Self.stopSpeech(ids) } }
        set(.idle)
        clearNotice()
    }

    func openMicSettings() {
        NSWorkspace.shared.open(Capability.microphone.settingsURL)
        clearNotice()
    }

    // MARK: Listening

    private func start(addressing companion: Companion?) {
        reset()
        clearNotice()
        addressed = companion
        if let companion { model.onStage = companion }
        let gen = generation
        if let file = Self.testWAV {
            Self.log("start (test file \(file.lastPathComponent))")
            beginListening(gen: gen, fromFile: file)
            return
        }
        switch AVCaptureDevice.authorizationStatus(for: .audio) {
        case .authorized:
            beginListening(gen: gen, fromFile: nil)
        case .notDetermined:
            // The owner pressed the shortcut: asking now is what they'd expect.
            Task {
                let granted = await AVCaptureDevice.requestAccess(for: .audio)
                guard gen == generation else { return }
                model.permissions.refresh()
                if granted { beginListening(gen: gen, fromFile: nil) } else { show(.micDenied) }
            }
        default:
            show(.micDenied)
        }
    }

    private func beginListening(gen: Int, fromFile file: URL?) {
        samples.removeAll(keepingCapacity: true)
        vad = VoiceActivity()
        let (stream, continuation) = AsyncStream<[Float]>.makeStream(bufferingPolicy: .unbounded)
        chunks = continuation
        if let file {
            feeder = Task.detached { await Self.feed(file: file, into: continuation) }
        } else {
            let mic = MicCapture()
            do {
                try mic.start(continuation)
                capture = mic
            } catch {
                Self.log("mic failed: \(error.localizedDescription)")
                continuation.finish()
                show(.failed)
                return
            }
        }
        set(.listening)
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
        case .end?, .max?: stopListening()
        case .idle?:
            endCapture()
            Self.log("nothing said")
            set(.idle)
            show(.unheard)
        default: break
        }
    }

    /// Stop the mic and send what was heard; nothing heard yet means cancel quietly.
    private func stopListening() {
        endCapture()
        guard vad.heard else {
            Self.log("stopped before speech")
            set(.idle)
            return
        }
        let seconds = Double(samples.count) / Double(WAV.sampleRate)
        guard seconds >= 0.3 else {
            set(.idle)
            show(.unheard)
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
        model.micLevel = 0
    }

    // MARK: The turn

    private func send(_ wav: Data, gen: Int) async {
        do {
            let thread = try await Self.currentThread(preferring: model.openThreadID)
            if let addressed { await Self.handOff(thread: thread, to: addressed) }
            guard gen == generation else { return }
            var response = try await Self.listen(thread: thread, wav: wav)
            if case .busy = response.failure {
                // The last turn may still be closing; one more go after a moment.
                try await Task.sleep(for: .milliseconds(1500))
                guard gen == generation else { return }
                response = try await Self.listen(thread: thread, wav: wav)
            }
            if let failure = response.failure {
                Self.log("listen refused: \(failure)")
                finish(gen: gen, notice: failure)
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
            finish(gen: gen, notice: .hubDown)
        } catch {
            Self.log("turn failed: \(error.localizedDescription)")
            finish(gen: gen, notice: .failed)
        }
    }

    private func readTurn(_ bytes: URLSession.AsyncBytes, gen: Int) async throws {
        let (ids, queue) = AsyncStream<String>.makeStream()
        let player = ReplyPlayer()
        self.player = player
        let playback = Task { [weak self] in
            for await id in ids {
                guard let self, gen == self.generation else { return }
                await self.play(speech: id, on: player, gen: gen)
            }
        }
        var parser = SSEParser()
        var tookTurn = false
        var failed = false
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
                    finish(gen: gen, notice: .unheard)
                    return
                case "user":
                    tookTurn = true
                case "agent":
                    if let agent = (data["id"] as? String).flatMap(Companion.init(rawValue:)) { model.onStage = agent }
                    if let id = data["speechId"] as? String, !id.isEmpty {
                        speechIds.append(id)
                        queue.yield(id)
                    }
                case "action":
                    if data["type"] as? String == "open", let view = data["view"] as? String {
                        Self.log("open \(view)")
                        openView(view)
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
        if tookTurn { turnFinished() }
        finish(gen: gen, notice: failed ? .failed : nil)
    }

    /// Plays one reply's clips in order: 0, 1, 2… until the hub says there are no more.
    private func play(speech id: String, on player: ReplyPlayer, gen: Int) async {
        var index = 0
        while gen == generation, index < 200 {
            let url = Services.hubURL.appending(path: "api/speech/\(id)/\(index)")
            index += 1
            do {
                var request = URLRequest(url: url, timeoutInterval: 60)
                request.setValue("macos", forHTTPHeaderField: "x-nef-client")
                let (bytes, response) = try await URLSession.shared.bytes(for: request)
                let http = response as? HTTPURLResponse
                switch http?.statusCode ?? 0 {
                case 200: break
                case 502 where http?.value(forHTTPHeaderField: "x-nef-clip-failed") == "1":
                    Self.log("clip \(index - 1) of \(id) failed; skipping")
                    continue
                default:
                    // 204: no more clips. 404: the hub doesn't know this reply.
                    await player.drain()
                    return
                }
                let type = http?.value(forHTTPHeaderField: "content-type") ?? ""
                if type.hasPrefix("audio/pcm") {
                    let rate = Double(http?.value(forHTTPHeaderField: "x-nef-sample-rate") ?? "") ?? 24_000
                    try await streamPCM(bytes, rate: rate, on: player, gen: gen)
                } else {
                    var data = Data()
                    for try await byte in bytes { data.append(byte) }
                    guard gen == generation else { return }
                    if player.scheduleFile(data) { set(.speaking) }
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
                if player.schedulePCM(pending, rate: rate) { set(.speaking) }
                pending.removeAll(keepingCapacity: true)
            }
        }
        if pending.count >= 2, gen == generation, player.schedulePCM(pending, rate: rate) { set(.speaking) }
    }

    /// She stopped being needed mid-sentence: stop playback and the hub's rendering.
    private func bargeIn() {
        let ids = speechIds
        Self.log("barge-in, stopping \(ids.count) repl\(ids.count == 1 ? "y" : "ies")")
        reset()
        if !ids.isEmpty { Task { await Self.stopSpeech(ids) } }
    }

    private func finish(gen: Int, notice: TalkNotice?) {
        guard gen == generation else { return }
        player?.stop()
        player = nil
        speechIds.removeAll()
        set(.idle)
        if let notice { show(notice) }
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
        addressed = nil
    }

    // MARK: State

    private func set(_ next: Phase) {
        if next != phase { Self.log("phase \(next)") }
        phase = next
        model.nativeTalking = next != .idle
        model.presence = switch next {
        case .idle: .idle
        case .listening: .listening
        case .thinking: .thinking
        case .speaking: .speaking
        }
        if next != .listening { model.micLevel = 0 }
        updateEscape()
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

    private static func listen(thread: String, wav: Data) async throws -> ListenResponse {
        var request = URLRequest(url: Services.hubURL.appending(path: "api/threads/\(thread)/listen"), timeoutInterval: 120)
        request.httpMethod = "POST"
        request.setValue("audio/wav", forHTTPHeaderField: "Content-Type")
        request.setValue("macos", forHTTPHeaderField: "x-nef-client")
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
        case (503, _), (502, _), (504, _): .hubDown
        case (400, "bad-audio"?): .unheard
        default: .failed
        }
        return ListenResponse(failure: notice)
    }

    nonisolated private static func stopSpeech(_ ids: [String]) async {
        var request = URLRequest(url: Services.hubURL.appending(path: "api/speech/stop"), timeoutInterval: 5)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try? JSONSerialization.data(withJSONObject: ["ids": ids])
        _ = try? await URLSession.shared.data(for: request)
    }

    // MARK: Test hook

    /// Reads a WAV (any rate or channel count), turns it into 16 kHz mono, and feeds it in
    /// 100 ms chunks at the pace of live audio, then a little silence so the detector ends.
    nonisolated private static func feed(file url: URL, into continuation: AsyncStream<[Float]>.Continuation) async {
        defer { continuation.finish() }
        guard let samples = readMono16k(url) else {
            log("test file unreadable: \(url.path)")
            return
        }
        let step = WAV.sampleRate / 10
        var offset = 0
        let total = samples.count + WAV.sampleRate * 3 / 2
        while offset < total {
            if Task.isCancelled { return }
            let end = min(offset + step, total)
            let chunk: [Float] = (offset..<end).map { $0 < samples.count ? samples[$0] : 0 }
            continuation.yield(chunk)
            offset = end
            try? await Task.sleep(for: .milliseconds(100))
        }
    }

    nonisolated static func readMono16k(_ url: URL) -> [Float]? {
        guard let file = try? AVAudioFile(forReading: url),
              let input = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: AVAudioFrameCount(file.length)),
              (try? file.read(into: input)) != nil,
              let resampler = AudioResampler(from: file.processingFormat, to: AudioResampler.mono16k),
              let output = resampler.convert(input, endOfStream: true),
              let data = output.floatChannelData?[0] else { return nil }
        return Array(UnsafeBufferPointer(start: data, count: Int(output.frameLength)))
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
