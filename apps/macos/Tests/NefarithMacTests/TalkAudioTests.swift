import Foundation
import Testing
@testable import NefarithMac

@Suite struct WAVEncoding {
    private func u32(_ d: Data, _ at: Int) -> UInt32 { d.subdata(in: at..<at + 4).withUnsafeBytes { $0.loadUnaligned(as: UInt32.self) } }
    private func u16(_ d: Data, _ at: Int) -> UInt16 { d.subdata(in: at..<at + 2).withUnsafeBytes { $0.loadUnaligned(as: UInt16.self) } }
    private func tag(_ d: Data, _ at: Int) -> String { String(decoding: d.subdata(in: at..<at + 4), as: UTF8.self) }

    @Test func headerIs16kMono16Bit() {
        let samples: [Int16] = [0, 1, -1, 32_767, -32_768]
        let wav = WAV.encode(samples)
        #expect(wav.count == 44 + samples.count * 2)
        #expect(tag(wav, 0) == "RIFF")
        #expect(u32(wav, 4) == UInt32(36 + samples.count * 2))
        #expect(tag(wav, 8) == "WAVE")
        #expect(tag(wav, 12) == "fmt ")
        #expect(u32(wav, 16) == 16)
        #expect(u16(wav, 20) == 1)        // PCM
        #expect(u16(wav, 22) == 1)        // mono
        #expect(u32(wav, 24) == 16_000)
        #expect(u32(wav, 28) == 32_000)   // byte rate
        #expect(u16(wav, 32) == 2)        // block align
        #expect(u16(wav, 34) == 16)
        #expect(tag(wav, 36) == "data")
        #expect(u32(wav, 40) == UInt32(samples.count * 2))
        #expect(Int16(bitPattern: u16(wav, 44 + 6)) == 32_767)
        #expect(Int16(bitPattern: u16(wav, 44 + 8)) == -32_768)
    }

    @Test func clipsFloatsWhenConverting() {
        let floats: [Float] = [0, 1.5, -2, 0.5]
        let ints = floats.withUnsafeBufferPointer(WAV.int16)
        #expect(ints == [0, 32_767, -32_767, 16_383])
    }
}

@Suite struct VoiceActivityDetection {
    /// Feeds `ms` of 20 ms chunks at `level`; returns the events that came out.
    private func run(_ vad: inout VoiceActivity, level: Float, ms: Int) -> [VoiceActivity.Event] {
        var events: [VoiceActivity.Event] = []
        for _ in 0..<(ms / 20) { if let e = vad.push(level: level, ms: 20) { events.append(e) } }
        return events
    }

    @Test func hearsSpeechThenItsEnd() {
        var vad = VoiceActivity()
        #expect(run(&vad, level: 0.002, ms: 400).isEmpty)
        #expect(run(&vad, level: 0.1, ms: 100).isEmpty)       // under 120 ms: not yet
        #expect(run(&vad, level: 0.1, ms: 60) == [.speech])
        #expect(vad.heard)
        #expect(run(&vad, level: 0.1, ms: 1000).isEmpty)
        #expect(run(&vad, level: 0.002, ms: 780).isEmpty)     // under 800 ms of quiet
        #expect(run(&vad, level: 0.002, ms: 40) == [.end])
        #expect(run(&vad, level: 0.1, ms: 400).isEmpty)       // done: nothing more
    }

    @Test func aSoftWordDoesntEndIt() {
        var vad = VoiceActivity()
        _ = run(&vad, level: 0.002, ms: 300)
        #expect(run(&vad, level: 0.05, ms: 200) == [.speech])
        // Above 0.6 × the threshold (0.012) counts as still talking.
        #expect(run(&vad, level: 0.009, ms: 2000).isEmpty)
    }

    @Test func clicksArentSpeech() {
        var vad = VoiceActivity()
        _ = run(&vad, level: 0.002, ms: 300)
        for _ in 0..<20 {
            #expect(run(&vad, level: 0.2, ms: 60).isEmpty)
            _ = run(&vad, level: 0.002, ms: 200)
        }
        #expect(!vad.heard)
    }

    @Test func givesUpAfterThirtySecondsOfQuiet() {
        var vad = VoiceActivity()
        let events = run(&vad, level: 0.003, ms: 30_000)
        #expect(events == [.idle])
        #expect(!vad.heard)
    }

    @Test func cutsAtThirtySecondsOfSpeech() {
        var vad = VoiceActivity()
        _ = run(&vad, level: 0.002, ms: 300)
        #expect(run(&vad, level: 0.2, ms: 200) == [.speech])
        let events = run(&vad, level: 0.2, ms: 31_000)
        #expect(events == [.max])
    }

    @Test func loudRoomRaisesTheBar() {
        var vad = VoiceActivity()
        // A noisy room above the minimum: calibration caps the floor at 0.012, so the bar is 0.036.
        _ = run(&vad, level: 0.02, ms: 300)
        #expect(run(&vad, level: 0.03, ms: 400).isEmpty)
        #expect(run(&vad, level: 0.2, ms: 200) == [.speech])
    }
}

@Suite struct SSEParsing {
    @Test func readsEventsAcrossSplitChunks() {
        var parser = SSEParser()
        let stream = "event: heard\ndata: {\"text\":\"hi\"}\n\nevent: agent\ndata: {\"id\":\"nef\",\"speechId\":\"s1\"}\n\n"
        let bytes = Array(stream.utf8)
        var events: [SSEEvent] = []
        // Every split point, including mid-line and mid-terminator.
        for cut in stride(from: 0, to: bytes.count, by: 7) {
            events += parser.feed(bytes[cut..<min(cut + 7, bytes.count)])
        }
        #expect(events.map(\.event) == ["heard", "agent"])
        #expect(events[0].json["text"] as? String == "hi")
        #expect(events[1].json["speechId"] as? String == "s1")
    }

    @Test func joinsMultiLineDataAndIgnoresComments() {
        var parser = SSEParser()
        let events = parser.feed(Array(": keepalive\r\nevent: delta\r\ndata: one\r\ndata:two\r\n\r\n".utf8))
        #expect(events == [SSEEvent(event: "delta", data: "one\ntwo")])
    }

    @Test func defaultsToMessageAndSkipsEmptyEvents() {
        var parser = SSEParser()
        let events = parser.feed(Array("\n\nevent: done\n\ndata: x\n\n".utf8))
        // "event: done" with no data dispatches nothing; the next block has no name.
        #expect(events == [SSEEvent(event: "message", data: "x")])
    }
}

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
