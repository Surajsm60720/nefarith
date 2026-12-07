import Foundation
import TalkCore
import Testing
import TalkCore
@testable import NefarithMac

@Suite struct TestFileReading {
    @Test func resamplesA24kFileTo16kMono() throws {
        // One second of a 440 Hz tone at 24 kHz, as the voice server writes it.
        let tone: [Int16] = (0..<24_000).map { Int16(sin(Double($0) * 2 * .pi * 440 / 24_000) * 16_000) }
        let url = FileManager.default.temporaryDirectory.appending(path: "nef-talk-test-\(UUID().uuidString).wav")
        try WAV.encode(tone, sampleRate: 24_000).write(to: url)
        defer { try? FileManager.default.removeItem(at: url) }
        let samples = try #require(NativeTalk.readMono16k(url))
        #expect(abs(samples.count - 16_000) < 200)
        let rms = samples.withUnsafeBufferPointer(WAV.rms)
        #expect(rms > 0.3 && rms < 0.4)   // 16000/32767 ≈ 0.49 peak → ≈ 0.345 RMS
    }
}
