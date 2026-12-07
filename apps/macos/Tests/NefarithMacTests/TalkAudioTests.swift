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

@Suite struct PlaybackClockTests {
    @Test func theNextReplyStartsWhenTheQueuedVoiceEnds() {
        var clock = PlaybackClock()
        // Nef's first two chunks, queued as they arrive.
        #expect(clock.queue(seconds: 0.1, now: 10) == 10)
        #expect(clock.queue(seconds: 0.1, now: 10.05) == 10.1)
        // Yuri's first chunk is queued while Nef still has audio to play: she starts after it.
        let yuri = clock.queue(seconds: PlaybackClock.seconds(pcmBytes: 4_800, rate: 24_000), now: 10.12)
        #expect(abs(yuri - 10.2) < 1e-9)
        #expect(abs(clock.endsAt - 10.3) < 1e-9)
    }

    @Test func aGapMeansSheStartsAtOnce() {
        var clock = PlaybackClock()
        _ = clock.queue(seconds: 0.5, now: 1)
        // Everything played out before the next reply's first chunk arrived.
        #expect(clock.queue(seconds: 0.1, now: 3) == 3)
    }

    @Test func pcmSeconds() {
        #expect(PlaybackClock.seconds(pcmBytes: 48_000, rate: 24_000) == 1)
        #expect(PlaybackClock.seconds(pcmBytes: 100, rate: 0) == 0)
    }
}
