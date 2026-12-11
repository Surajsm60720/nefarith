import AVFoundation
import Foundation
import QuartzCore
import TalkCore

/// One short recording, for setting up a voice (a line read out) or saying the unlock words:
/// 16 kHz mono 16-bit WAV, the format the hub's `/api/voice-id/samples` and `/api/lock/unlock`
/// take. Stops by itself a moment after you stop talking, at `maxSeconds`, or when nothing was
/// said for a while. Saved as a file the screens hand back to `post` (the recording never passes
/// through JavaScript), and deleted once posted or cancelled.
@MainActor
final class ClipRecorder {
    static let shared = ClipRecorder()

    struct Clip {
        var path: String
        var seconds: Double
        /// Speech was heard in it (the detector's guess; the hub decides).
        var heard: Bool
    }

    enum Failure: Error, LocalizedError {
        case micDenied, busy, cancelled
        var errorDescription: String? {
            switch self {
            case .micDenied: "Allow the microphone in Settings"
            case .busy: "The microphone is busy"
            case .cancelled: "Cancelled"
            }
        }
    }

    private var mic: MicCapture?
    private var continuation: AsyncStream<[Float]>.Continuation?
    private var cancelled = false
    private var running = 0

    /// Records one clip. `onLevel` gets the mic level (0...1) about 15 times a second.
    func record(maxSeconds: Double, onLevel: @escaping (Double) -> Void) async throws -> Clip {
        stopCurrent(cancel: true)
        running += 1
        let mine = running
        // A conversation holds the mic: it ends first.
        if TalkEngine.shared.conversing { TalkEngine.shared.stop() }
        switch AudioSessionSetup.permission {
        case .denied: throw Failure.micDenied
        case .undetermined:
            guard await AudioSessionSetup.requestPermission() else { throw Failure.micDenied }
        case .granted: break
        }
        guard mine == running else { throw Failure.cancelled }
        do { try AudioSessionSetup.activate(recording: true) } catch { throw Failure.busy }
        defer { if mine == running { AudioSessionSetup.deactivate() } }
        let (stream, continuation) = AsyncStream.makeStream(of: [Float].self)
        let capture = MicCapture()
        do { try capture.start(continuation) } catch { throw Failure.busy }
        mic = capture
        self.continuation = continuation
        cancelled = false

        var vad = VoiceActivity()
        // Reading a line has pauses between words: a second of quiet ends it; nothing said in 6 s gives up.
        vad.endMs = 1_000
        vad.waitMs = 6_000
        vad.maxMs = maxSeconds * 1000
        var samples: [Int16] = []
        samples.reserveCapacity(Int(maxSeconds * 16_000))
        var levelAt: CFTimeInterval = 0
        let limit = Int(maxSeconds * Double(WAV.sampleRate))
        for await chunk in stream {
            guard mine == running, !chunk.isEmpty else { break }
            samples.append(contentsOf: chunk.withUnsafeBufferPointer(WAV.int16))
            let level = chunk.withUnsafeBufferPointer(WAV.rms)
            let now = CACurrentMediaTime()
            if now - levelAt > 1.0 / 15 {
                levelAt = now
                onLevel(min(1, Double(level) * 4))
            }
            let event = vad.push(level: level, ms: Double(chunk.count) / Double(WAV.sampleRate) * 1000)
            if event == .end || event == .max || event == .idle || samples.count >= limit { break }
        }
        capture.stop()
        if mic === capture {
            mic = nil
            self.continuation = nil
        }
        onLevel(0)
        guard mine == running, !cancelled else { throw Failure.cancelled }
        if samples.count > limit { samples.removeLast(samples.count - limit) }
        let url = FileManager.default.temporaryDirectory.appending(path: "nef-clip-\(UUID().uuidString).wav")
        try WAV.encode(samples).write(to: url)
        return Clip(path: url.path, seconds: Double(samples.count) / Double(WAV.sampleRate), heard: vad.heard)
    }

    /// Stop now and keep what was said.
    func finish() { stopCurrent(cancel: false) }

    /// Stop now and throw it away.
    func cancel() { stopCurrent(cancel: true) }

    private func stopCurrent(cancel: Bool) {
        guard mic != nil else { return }
        cancelled = cancel
        continuation?.finish()
    }

    /// Posts a recorded clip to the hub as this phone (`audio/wav`), with `headers`, then deletes
    /// it. Answers the status and the body as text (status 0 when the hub couldn't be reached).
    nonisolated static func post(path: String, route: String, method: String, headers: [String: String]) async -> (status: Int, body: String) {
        let url = URL(fileURLWithPath: path)
        defer { if isOurs(url) { try? FileManager.default.removeItem(at: url) } }
        // Only the clips this recorder wrote.
        guard isOurs(url),
              let data = try? Data(contentsOf: url) else { return (400, #"{"error":"The recording is gone. Record it again."}"#) }
        guard let hub = HubStore.load() else { return (0, #"{"error":"Pair with your Mac first"}"#) }
        do {
            var request = try await HubHTTP.request(hub, route, method: method, body: data, contentType: "audio/wav")
            for (name, value) in headers { request.setValue(value, forHTTPHeaderField: name) }
            let (body, response) = try await HubHTTP.data(request)
            return (response.statusCode, String(decoding: body, as: UTF8.self))
        } catch {
            return (0, #"{"error":"Can't reach your Mac"}"#)
        }
    }

    /// Deletes a recorded clip that won't be posted.
    nonisolated static func discard(path: String) {
        let url = URL(fileURLWithPath: path)
        guard isOurs(url) else { return }
        try? FileManager.default.removeItem(at: url)
    }

    nonisolated private static func isOurs(_ url: URL) -> Bool {
        url.lastPathComponent.hasPrefix("nef-clip-") && url.pathExtension == "wav"
            && url.deletingLastPathComponent().standardizedFileURL.path == FileManager.default.temporaryDirectory.standardizedFileURL.path
    }
}
