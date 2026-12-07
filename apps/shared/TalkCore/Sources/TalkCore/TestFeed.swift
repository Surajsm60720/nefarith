import AVFoundation

/// Test hook for both apps: a recording played into the talk pipeline in place of the mic,
/// at the pace of live audio, so a whole spoken turn runs without anyone speaking.
public enum TestFeed {
    /// Reads a WAV (any rate or channel count) as 16 kHz mono floats.
    public static func readMono16k(_ url: URL) -> [Float]? {
        guard let file = try? AVAudioFile(forReading: url),
              let input = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: AVAudioFrameCount(file.length)),
              (try? file.read(into: input)) != nil,
              let resampler = AudioResampler(from: file.processingFormat, to: AudioResampler.mono16k),
              let output = resampler.convert(input, endOfStream: true),
              let data = output.floatChannelData?[0] else { return nil }
        return Array(UnsafeBufferPointer(start: data, count: Int(output.frameLength)))
    }

    /// Feeds the file in 100 ms chunks, then a little silence so the detector ends.
    public static func feed(file url: URL, into continuation: AsyncStream<[Float]>.Continuation) async {
        defer { continuation.finish() }
        guard let samples = readMono16k(url) else {
            TalkLog.write("test file unreadable: \(url.path)")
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

    /// Quiet at the pace of live audio, until the turn gives up waiting.
    public static func feedSilence(into continuation: AsyncStream<[Float]>.Continuation) async {
        defer { continuation.finish() }
        let chunk = [Float](repeating: 0, count: WAV.sampleRate / 10)
        for _ in 0..<600 {
            if Task.isCancelled { return }
            continuation.yield(chunk)
            try? await Task.sleep(for: .milliseconds(100))
        }
    }
}
