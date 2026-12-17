import Foundation
import Testing
@testable import NefarithMac

/// Talking over her: the detector on synthetic 10 ms frames, what goes to the hub, and when it's on.
@Suite struct TalkOverDetectorTests {
    /// Feeds `ms` of frames at `mic` dB with her at `her` dB; returns the events with the time they came.
    private func feed(_ detector: inout TalkOverDetector, mic: Float, her: Float = -120, ms: Int, from start: Int = 0) -> [(Int, TalkOverDetector.Event)] {
        var events: [(Int, TalkOverDetector.Event)] = []
        for i in 0..<(ms / 10) {
            if let event = detector.push(micDb: mic, playbackDb: her) { events.append((start + i * 10, event)) }
        }
        return events
    }

    /// A quiet room for two seconds, so the floor settles at about −60 dB.
    private func settled(_ tuning: TalkOverDetector.Tuning = .init()) -> TalkOverDetector {
        var detector = TalkOverDetector(tuning: tuning)
        _ = feed(&detector, mic: -60, ms: 2000)
        return detector
    }

    @Test func aQuietRoomNeverTriggers() {
        var detector = TalkOverDetector()
        #expect(feed(&detector, mic: -60, ms: 5000).isEmpty)
        #expect(abs(detector.floorDb - -60) < 0.01)
    }

    @Test func steadySpeechDucksAtThreeHundredMsHoldsAtSixHundredThenCuts() {
        var detector = settled()
        let events = feed(&detector, mic: -30, ms: 1500)
        #expect(events.map(\.1) == [.duck, .hold, .cut])
        #expect(events.first?.0 == 290) // the 30th frame completes 300 ms
        #expect(events.dropFirst().first?.0 == 590) // 600 ms of voiced frames
        // Held: 200 ms skipped while her echo dies away, then 150 ms of speech without her.
        #expect(events.last?.0 == 590 + 200 + 150)
        #expect(detector.cut)
        // Nothing more once she's cut off.
        #expect(feed(&detector, mic: -30, ms: 500).isEmpty)
    }

    @Test func herOwnEchoUnderTheBarDoesNothing() {
        // On the speakers: the mic hears her at −32 dB while she plays at −10 dB (bar: −30 dB).
        var detector = settled()
        #expect(feed(&detector, mic: -32, her: -10, ms: 4000).isEmpty)
    }

    @Test func theOwnerOverHerVoiceStillCounts() {
        // Louder than her held level − 20 dB and the floor + 12 dB.
        var detector = settled()
        let events = feed(&detector, mic: -22, her: -10, ms: 1500)
        #expect(events.map(\.1) == [.duck, .hold, .cut])
    }

    @Test func headphonesIgnoreHerLevel() {
        var detector = TalkOverDetector(tuning: NativeTalk.tuning(.headphones))
        _ = feed(&detector, mic: -60, ms: 2000)
        // Her level would hide this on the speakers; with headphones it's the owner.
        let events = feed(&detector, mic: -32, her: -10, ms: 1000)
        #expect(events.first?.1 == .duck)
        #expect(NativeTalk.tuning(.speakers).overPlaybackDb == -20)
    }

    @Test func shortBurstsDontDuck() {
        // A cough or a word: 200 ms on, 300 ms off, never 300 ms in a run.
        var detector = settled()
        var events: [(Int, TalkOverDetector.Event)] = []
        for _ in 0..<6 {
            events += feed(&detector, mic: -30, ms: 200)
            events += feed(&detector, mic: -60, ms: 300)
        }
        #expect(events.isEmpty)
    }

    @Test func gapsUpToOneHundredFiftyMsAreBridgedForTheDuck() {
        var detector = settled()
        var events = feed(&detector, mic: -30, ms: 150)
        events += feed(&detector, mic: -60, ms: 140)
        events += feed(&detector, mic: -30, ms: 20)
        #expect(events.map(\.1) == [.duck])
    }

    @Test func speechInPiecesStillCutsOnceDucked() {
        // The owner's test on the speakers: the canceller chops their voice into pieces with gaps
        // over 150 ms, so one unbroken run never reaches the cut. 600 ms voiced within 1.2 s holds her.
        var detector = settled()
        var events = feed(&detector, mic: -30, ms: 320)
        #expect(events.map(\.1) == [.duck])
        for _ in 0..<6 {
            events += feed(&detector, mic: -60, ms: 120)
            events += feed(&detector, mic: -30, ms: 150)
        }
        #expect(events.map(\.1) == [.duck, .hold, .cut])
    }

    /// Her voice, back through the speakers louder than her level − 20 dB (the canceller hasn't caught
    /// up): −28 dB while she plays at −12 dB, 150 ms on, 50 ms between. `muted`: she's held, silent.
    private func echo(_ detector: inout TalkOverDetector, ms: Int, muted: Bool = false) -> [TalkOverDetector.Event] {
        var events: [TalkOverDetector.Event] = []
        for i in 0..<(ms / 10) {
            let frame: (Float, Float) = muted ? (-60, -120) : i % 20 < 15 ? (-28, -12) : (-55, -37)
            if let event = detector.push(micDb: frame.0, playbackDb: frame.1) { events.append(event) }
        }
        return events
    }

    @Test func herOwnEchoOverTheBarHoldsButNeverCutsHer() {
        var detector = settled()
        #expect(detector.isSpeech(micDb: -28, playbackDb: -12))
        // The old rule (450 ms within a second, gaps bridged) cut her here.
        #expect(echo(&detector, ms: 1000) == [.duck, .hold])
        // Held, she's silent and so is the room: it was her. She resumes, the bar 6 dB higher.
        #expect(echo(&detector, ms: 700, muted: true) == [.resume])
        #expect(!detector.cut)
        #expect(detector.raises == 1)
        // The rest of her reply plays through: the same echo is under the raised bar.
        #expect(echo(&detector, ms: 4000).isEmpty)
    }

    @Test func theOwnerAfterAFalseHoldStillCuts() {
        var detector = settled()
        _ = echo(&detector, ms: 1000)
        _ = echo(&detector, ms: 700, muted: true)
        #expect(detector.raises == 1)
        let events = feed(&detector, mic: -14, her: -12, ms: 1500)
        #expect(events.map(\.1) == [.duck, .hold, .cut])
    }

    @Test func theBarRisesAtMostTwice() {
        var detector = settled()
        for _ in 0..<4 {
            _ = feed(&detector, mic: -10, her: -40, ms: 620)
            _ = feed(&detector, mic: -60, ms: 700)
        }
        #expect(detector.raises == 2)
        #expect(!detector.cut)
    }

    @Test func quietWhileDuckedRestoresHer() {
        var detector = settled()
        var events = feed(&detector, mic: -30, ms: 310)
        events += feed(&detector, mic: -60, ms: 600)
        #expect(events.map(\.1) == [.duck, .restore])
        #expect(!detector.ducked)
        // And it can duck again.
        // (with the first burst still in the last 1.2 s, enough to hold her straight after).
        events += feed(&detector, mic: -30, ms: 310)
        #expect(events.map(\.1).dropFirst(2).first == .duck)
    }

    @Test func digitalSilenceIsIgnored() {
        // Voice processing starts with exact zeros: they don't drag the floor down.
        var detector = settled()
        _ = feed(&detector, mic: -140, ms: 3000)
        #expect(detector.floorDb > -61)
        #expect(!detector.isSpeech(micDb: -140, playbackDb: -120))
    }

    @Test func aNoisyRoomBecomesTheFloor() {
        // A fan at −45 dB from the start: the floor is the room, not −60.
        var detector = TalkOverDetector()
        #expect(feed(&detector, mic: -45, ms: 4000).isEmpty)
        #expect(abs(detector.floorDb - -45) < 0.01)
        // And the owner's voice over it still counts.
        #expect(feed(&detector, mic: -25, ms: 400).first?.1 == .duck)
    }

    @Test func spokenTimeCountsFromTheStartOfTheRun() {
        var detector = settled()
        _ = feed(&detector, mic: -30, ms: 300)
        #expect(detector.ducked)
        #expect(detector.spokenMs == 300)
        _ = feed(&detector, mic: -60, ms: 100)
        #expect(detector.spokenMs == 400)
    }

    @Test func frameLevels() {
        #expect(TalkOverDetector.db(ArraySlice(Array(repeating: Float(0), count: 160))) < -130)
        let full = TalkOverDetector.db(ArraySlice(Array(repeating: Float(1), count: 160)))
        #expect(abs(full) < 0.001)
        let half = TalkOverDetector.db(ArraySlice(Array(repeating: Float(0.5), count: 160)))
        #expect(abs(half - -6.02) < 0.01)
        #expect(TalkOverDetector.frameSamples == 160)
    }
}

@Suite struct TalkOverPiecesTests {
    @Test func whenItsOn() {
        typealias M = TalkOverMode
        #expect(M.choose(enabled: true, speakersToo: false, headphones: true, voiceOn: true, testing: false) == .headphones)
        #expect(M.choose(enabled: true, speakersToo: false, headphones: false, voiceOn: true, testing: false) == .off)
        #expect(M.choose(enabled: true, speakersToo: true, headphones: false, voiceOn: true, testing: false) == .speakers)
        #expect(M.choose(enabled: true, speakersToo: true, headphones: nil, voiceOn: true, testing: false) == .speakers)
        #expect(M.choose(enabled: false, speakersToo: true, headphones: true, voiceOn: true, testing: false) == .off)
        // Nothing to talk over with her voice off, and test files aren't a room.
        #expect(M.choose(enabled: true, speakersToo: true, headphones: true, voiceOn: false, testing: false) == .off)
        #expect(M.choose(enabled: true, speakersToo: true, headphones: true, voiceOn: true, testing: true) == .off)
        #expect(M.speakers.voiceProcessing && !M.headphones.voiceProcessing)
    }

    @Test func theMainWindowsPageFollowsTheSameRule() throws {
        typealias M = TalkOverMode
        #expect(M.pageAllows(enabled: true, speakersToo: false, headphones: true))
        #expect(!M.pageAllows(enabled: true, speakersToo: false, headphones: false))
        #expect(M.pageAllows(enabled: true, speakersToo: true, headphones: false))
        #expect(M.pageAllows(enabled: true, speakersToo: true, headphones: nil))
        #expect(!M.pageAllows(enabled: false, speakersToo: true, headphones: true))
        let command = try #require(JSONSerialization.jsonObject(with: Data(M.pageCommand(on: true).utf8)) as? [String: Any])
        #expect(command["type"] as? String == "talkOver")
        #expect(command["on"] as? Bool == true)
        #expect(M.pageCommand(on: false) == #"{"type":"talkOver","on":false}"#)
    }

    @Test func recentMicKeepsTheTail() {
        var mic = RecentMic(seconds: 1)
        mic.push(Array(repeating: 1, count: 16_000))
        mic.push(Array(repeating: 2, count: 4_000))
        let tail = mic.tail(0.5)
        #expect(tail.count == 8_000)
        #expect(tail.last == 2 && tail.first == 1)
        // Never more than it holds.
        #expect(mic.tail(5).count == 16_000)
        mic.clear()
        #expect(mic.tail(1).isEmpty)
    }

    @Test func herLevelIsHeldAroundAFrame() {
        let levels = PlaybackLevels()
        levels.add(at: 10.00, db: -30)
        levels.add(at: 10.05, db: -12)
        levels.add(at: 10.30, db: -40)
        // Within 150 ms before and 120 ms after.
        #expect(levels.held(at: 10.10) == -12)
        #expect(levels.held(at: 9.95) == -12)
        #expect(levels.held(at: 10.40) == -40)
        #expect(levels.held(at: 11.00) == -120)
        levels.clear()
        #expect(levels.held(at: 10.05) == -120)
    }
}

@Suite struct InterruptTests {
    private func mark(_ id: String, _ index: Int, _ text: String, _ at: Double?) -> ClipMark {
        ClipMark(speechId: id, index: index, text: text, startsAt: at)
    }

    @Test func theCutReplyFirstWithWhatWasHeard() {
        let marks = [
            mark("a", 0, "First, the weather.", 1),
            mark("a", 1, "It's sunny all day,", 3),
            mark("a", 2, "with a breeze later.", 6),
        ]
        let payload = InterruptPayload.build(marks: marks, speechIds: ["a", "b"], now: 4)
        #expect(payload == InterruptPayload(speechIds: ["a", "b"], heardText: "First, the weather. It's sunny all day,"))
    }

    @Test func finishedRepliesAreLeftOut() {
        // Yuri's reply had played; Capella's was sounding when they cut in.
        let marks = [
            mark("yuri", 0, "Sure.", 0),
            mark("capella", 0, "I'd add one thing:", 2),
            mark("capella", 1, "bring an umbrella.", 9),
        ]
        let payload = InterruptPayload.build(marks: marks, speechIds: ["yuri", "capella", "nef"], now: 3)
        #expect(payload?.speechIds == ["capella", "nef"])
        #expect(payload?.heardText == "I'd add one thing:")
    }

    @Test func beforeAnyAudioNothingWasHeard() {
        let payload = InterruptPayload.build(marks: [mark("a", 0, "Hello", nil)], speechIds: ["a"], now: 5)
        #expect(payload == InterruptPayload(speechIds: ["a"], heardText: ""))
        #expect(InterruptPayload.build(marks: [], speechIds: [], now: 5) == nil)
    }

    @Test func theHeaderIsEncodeURIComponentOfTheJSON() throws {
        let payload = InterruptPayload(speechIds: ["s-1"], heardText: "Wait — 今日は? 100% & more")
        let header = payload.header
        #expect(!header.contains(" ") && !header.contains("&"))
        #expect(header.allSatisfy { $0.isASCII })
        let decoded = try #require(header.removingPercentEncoding)
        let json = try #require(try JSONSerialization.jsonObject(with: Data(decoded.utf8)) as? [String: Any])
        #expect(json["speechIds"] as? [String] == ["s-1"])
        #expect(json["heardText"] as? String == "Wait — 今日は? 100% & more")
    }

    @Test func headerTextMatchesEncodeURIComponent() {
        // encodeURIComponent leaves A–Z a–z 0–9 - _ . ! ~ * ' ( ) alone.
        #expect(HeaderText.encode("a-b_c.d!e~f*g'h(i)j") == "a-b_c.d!e~f*g'h(i)j")
        #expect(HeaderText.encode("a b/c:d") == "a%20b%2Fc%3Ad")
        #expect(HeaderText.decode("Sam%E2%80%99s") == "Sam’s")
    }
}

/// The spike's recordings of her alone on the built-in speakers with voice processing
/// (tmp/duplex-spike/runs, kept out of git): the detector must never duck or cut on them.
/// Skipped where the recordings aren't on disk.
@Suite struct TalkOverRecordedTests {
    static let runs: URL = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent().deletingLastPathComponent()
        .appending(path: "tmp/duplex-spike/runs")
    static let herAlone = ["B_vp_alone", "H_duck_alone", "I_vp_loud", "E_chan"]
    static var present: Bool { FileManager.default.fileExists(atPath: runs.appending(path: "B_vp_alone/frames.csv").path) }

    @Test(.enabled(if: present)) func herOwnVoiceNeverTriggers() throws {
        var seconds = 0.0
        for run in Self.herAlone {
            let csv = try String(contentsOf: Self.runs.appending(path: "\(run)/frames.csv"), encoding: .utf8)
            var detector = TalkOverDetector(tuning: NativeTalk.tuning(.speakers))
            var events: [TalkOverDetector.Event] = []
            for line in csv.split(separator: "\n").dropFirst() {
                let cols = line.split(separator: ",")
                guard cols.count >= 3, let mic = Float(cols[1]), let her = Float(cols[2]) else { continue }
                if let event = detector.push(micDb: mic, playbackDb: her) { events.append(event) }
                seconds += 0.01
            }
            #expect(events.isEmpty, "\(run): \(events)")
        }
        #expect(seconds > 100)
    }
}
