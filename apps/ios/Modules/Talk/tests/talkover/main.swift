import Foundation

// Checks for the talk-over rules in ../../ios/TalkOverPure.swift, without the app:
// `bun run test:native` (apps/ios) compiles the two files together and runs this.

var failures = 0
var checks = 0
func expect(_ condition: @autoclosure () -> Bool, _ what: String, line: Int = #line) {
    checks += 1
    if !condition() {
        failures += 1
        print("FAIL line \(line): \(what)")
    }
}

/// Feeds `frames` 10 ms frames; returns each event with the frame it came on.
func run(_ detector: inout TalkOverDetector, _ frames: [(mic: Float, her: Float)]) -> [(Int, TalkOverDetector.Event)] {
    var events: [(Int, TalkOverDetector.Event)] = []
    for (index, frame) in frames.enumerated() {
        if let event = detector.push(micDb: frame.mic, playbackDb: frame.her) { events.append((index, event)) }
    }
    return events
}

func repeated(_ count: Int, mic: Float, her: Float) -> [(mic: Float, her: Float)] {
    Array(repeating: (mic, her), count: count)
}

// The room for a second (floor), then she speaks: her echo in the mic, under her level − 20 dB.
let room = repeated(100, mic: -60, her: -120)

do {
    // Her voice alone for 5 s, echo varying: never ducks or cuts.
    var detector = TalkOverDetector()
    var frames = room
    for i in 0..<500 { frames.append((mic: -42 + Float(i % 7), her: -10)) }
    expect(run(&detector, frames).isEmpty, "her own echo neither ducks nor cuts")
}

do {
    // The owner talks over her, louder than her echo: duck at 300 ms, hold (she goes silent) at
    // 600 ms of voiced speech, cut once 150 ms more of it is heard without her (after 200 ms skipped).
    var detector = TalkOverDetector()
    let frames = room + repeated(100, mic: -35, her: -10) + repeated(150, mic: -18, her: -10)
    let events = run(&detector, frames)
    expect(events.map(\.1) == [.duck, .hold, .cut], "duck, hold, cut: \(events)")
    expect(events.first?.0 == 200 + 29, "ducks after 300 ms of speech: \(events)")
    expect(events.dropFirst().first?.0 == 200 + 59, "holds after 600 ms of voiced speech: \(events)")
    expect(events.last?.0 == 200 + 59 + 20 + 15, "cuts 350 ms into the hold (200 skipped, 150 heard): \(events)")
    expect(detector.spokenMs >= 940 && detector.spokenMs <= 960, "spoken since they started: \(detector.spokenMs)")
}

do {
    // A cough (200 ms): no duck.
    var detector = TalkOverDetector()
    let frames = room + repeated(20, mic: -15, her: -10) + repeated(200, mic: -35, her: -10)
    expect(run(&detector, frames).isEmpty, "a 200 ms sound doesn't duck her")
}

do {
    // Ducked, then quiet: back to full after 500 ms.
    var detector = TalkOverDetector()
    let frames = room + repeated(32, mic: -18, her: -10) + repeated(100, mic: -35, her: -10)
    let events = run(&detector, frames).map(\.1)
    expect(events == [.duck, .restore], "duck, then restore after quiet: \(events)")
}

do {
    // A breath or one short word (450 ms): ducks, but isn't enough to hold or cut her.
    var detector = TalkOverDetector()
    let frames = room + repeated(45, mic: -18, her: -10) + repeated(100, mic: -35, her: -10)
    let events = run(&detector, frames).map(\.1)
    expect(events == [.duck, .restore], "450 ms of speech: duck and back, no cut: \(events)")
}

do {
    // Speech in pieces (the canceller suppresses the mic while both talk): 120 ms on, 100 ms off.
    var detector = TalkOverDetector()
    var frames = room
    for _ in 0..<10 { frames += repeated(12, mic: -18, her: -10) + repeated(10, mic: -40, her: -10) }
    let events = run(&detector, frames).map(\.1)
    expect(events == [.duck, .hold, .cut], "pieces with short gaps still cut her off: \(events)")
}

/// 17 Dec, 08:10 (live hub): her reply began "Honestly? I'm not planning anything tonight." and the
/// phone sent "Honestly." as the owner's turn, cutting her off; her next reply ("Mm. You said
/// "honestly" like there's something under it.") was cut the same way by "So the on." Her own voice,
/// back through the speaker: the echo canceller hadn't caught up, so the echo sat above her level − 20 dB.
/// `echo` is that: the mic following her (−12 dB) at −28 dB while she speaks, nothing else in the room.
func echo(_ ms: Int, herDb: Float = -12, echoDb: Float = -28, muted: Bool = false) -> [(mic: Float, her: Float)] {
    // Her words: 150 ms on, 50 ms between, the echo in step with her.
    (0..<(ms / 10)).map { i in
        if muted { return (mic: -60, her: -120) }
        return i % 20 < 15 ? (mic: echoDb, her: herDb) : (mic: -55, her: herDb - 25)
    }
}

do {
    var detector = TalkOverDetector()
    // The echo passes the frame test (why it was taken for the owner)...
    expect(detector.isSpeech(micDb: -28, playbackDb: -12), "her echo at −28 dB counts as speech against her −12 dB")
    // ...and the old rule (450 ms within a second, gaps bridged) would have cut her 450 ms in.
    var frames = room + echo(1_000)
    var events = run(&detector, frames)
    expect(events.map(\.1) == [.duck, .hold], "her echo ducks and holds her, no cut yet: \(events)")
    // Held, she's silent (muted): her level and her echo go. Nothing in the room: it was her.
    frames = echo(200, muted: false).map { _ in (mic: -60, her: -120) } + repeated(500, mic: -60, her: -120)
    events = run(&detector, frames)
    expect(events.first?.1 == .resume, "no speech without her: she resumes, no cut: \(events)")
    expect(!detector.cut && detector.raises == 1, "not cut; the bar went up 6 dB")
    // She goes on ("I'm not planning anything tonight. My peace of mind is fine..."): the same echo now stays under the bar.
    events = run(&detector, echo(4_000))
    expect(events.isEmpty, "the rest of her reply plays through: \(events)")
    expect(!detector.isSpeech(micDb: -28, playbackDb: -12), "with the raised bar her echo is under it")
}

do {
    // The same reply, and the owner really does talk over her (louder than the echo, and on
    // through the hold): she's cut off.
    var detector = TalkOverDetector()
    var frames = room + echo(400)
    frames += repeated(150, mic: -16, her: -12)
    let events = run(&detector, frames).map(\.1)
    expect(events == [.duck, .hold, .cut], "a real talk-over still cuts her off: \(events)")
}

do {
    // A false hold, then the owner talks over her for real: the raised bar still lets them through.
    var detector = TalkOverDetector()
    _ = run(&detector, room + echo(1_000) + repeated(70, mic: -60, her: -120))
    expect(detector.raises == 1 && !detector.cut, "one false hold")
    let events = run(&detector, repeated(150, mic: -14, her: -12)).map(\.1)
    expect(events == [.duck, .hold, .cut], "the owner over her after a false hold: \(events)")
}

do {
    // The bar goes up at most twice.
    var detector = TalkOverDetector()
    _ = run(&detector, room)
    for _ in 0..<4 { _ = run(&detector, repeated(62, mic: -10, her: -40) + repeated(70, mic: -60, her: -120)) }
    expect(detector.raises == 2, "at most two raises: \(detector.raises)")
}

// A fragment after cutting her off.
expect(TurnFragment.holdBack("Honestly.", herText: "Honestly? I'm not planning anything tonight."), "fragment: \"Honestly.\" isn't a turn")
expect(TurnFragment.holdBack("Um", herText: ""), "fragment: um")
expect(TurnFragment.holdBack("So, um...", herText: ""), "fragment: so, um")
expect(TurnFragment.holdBack("anything tonight", herText: "Honestly? I'm not planning anything tonight."), "fragment: a few of her own words back")
expect(!TurnFragment.holdBack("So the on.", herText: "Mm. You said \"honestly\" like there's something under it."), "fragment: not filler by its words (the hold catches that echo)")
expect(!TurnFragment.holdBack("No, stop.", herText: "Honestly? I'm not planning anything tonight."), "fragment: a real one-word answer goes")
expect(!TurnFragment.holdBack("Wait, I meant tomorrow", herText: ""), "fragment: real words go")
expect(!TurnFragment.holdBack("Honestly, I'd rather stay in.", herText: "Honestly?"), "fragment: filler then the rest goes")
expect(!TurnFragment.holdBack("", herText: "anything"), "fragment: no live words, sent as before")
expect(TurnFragment.words("I'm  fine, honestly!") == ["i'm", "fine", "honestly"], "fragment words: \(TurnFragment.words("I'm  fine, honestly!"))")

// Going on after the send: "Hey Nef, regarding the afternoon plans," 1.8 s "what were you thinking?"
// End of speech is called 800 ms into the pause and the first part sent; the rest of the pause (1 s)
// and then the rest of the sentence come while the turn is on its way.
do {
    var watch = TurnResume()
    var at: Int?
    let frames = repeated(100, mic: -60, her: -120) + repeated(120, mic: -20, her: -120) + repeated(50, mic: -60, her: -120)
    for (index, frame) in frames.enumerated() where watch.push(micDb: frame.mic) { at = index }
    expect(at == 100 + 29, "goes on: 300 ms into the rest of the sentence: \(String(describing: at))")
    expect(watch.resumed && watch.spokenMs >= 290 && watch.spokenMs <= 310, "spoken so far: \(watch.spokenMs)")
}

do {
    // The same after digital silence (voice processing's mutes, a test file's quiet): the floor
    // isn't learned from the speech alone.
    var watch = TurnResume()
    var went = false
    for frame in repeated(100, mic: -140, her: -120) + repeated(60, mic: -24, her: -120) where watch.push(micDb: frame.mic) { went = true }
    expect(went, "goes on after digital silence")
    // Quiet murmur under −45 dBFS doesn't.
    var murmur = TurnResume()
    went = false
    for frame in repeated(100, mic: -140, her: -120) + repeated(60, mic: -50, her: -120) where murmur.push(micDb: frame.mic) { went = true }
    expect(!went, "a murmur under −45 dBFS isn't going on")
}

do {
    // Talking again 5 s after the send is a new turn (her reply has started by then anyway).
    var watch = TurnResume()
    var went = false
    for frame in repeated(500, mic: -60, her: -120) + repeated(100, mic: -20, her: -120) where watch.push(micDb: frame.mic) { went = true }
    expect(!went && !watch.resumed, "past the window: not the same turn")
    expect(watch.expired || watch.elapsedMs > TurnResume.windowMs, "past the window")
    // A cough while she thinks isn't going on.
    var cough = TurnResume()
    went = false
    for frame in repeated(50, mic: -60, her: -120) + repeated(20, mic: -15, her: -120) + repeated(100, mic: -60, her: -120) where cough.push(micDb: frame.mic) { went = true }
    expect(!went, "a 200 ms cough doesn't take the turn back")
}

expect(TurnResume.allowed(phase: "sending", herVoiceStarted: false, touchVoicing: false), "resume: while sending")
expect(TurnResume.allowed(phase: "thinking", herVoiceStarted: false, touchVoicing: false), "resume: while thinking")
expect(!TurnResume.allowed(phase: "thinking", herVoiceStarted: true, touchVoicing: false), "resume: not once her voice is queued")
expect(!TurnResume.allowed(phase: "speaking", herVoiceStarted: true, touchVoicing: false), "resume: speaking is talking over her")
expect(!TurnResume.allowed(phase: "listening", herVoiceStarted: false, touchVoicing: false), "resume: not while listening")
expect(TurnResume.carried(previous: [1, 2, 3], heardByHub: false) == [1, 2, 3], "resume: unheard first part goes again, joined")
expect(TurnResume.carried(previous: [1, 2, 3], heardByHub: true).isEmpty, "resume: heard first part stays in the chat, only the rest goes")

do {
    // Short sounds far apart (200 ms, then 600 ms quiet) neither duck nor cut.
    var detector = TalkOverDetector()
    var frames = room
    for _ in 0..<6 { frames += repeated(20, mic: -18, her: -10) + repeated(60, mic: -40, her: -10) }
    let events = run(&detector, frames).map(\.1)
    expect(events.isEmpty, "short sounds far apart: \(events)")
}

do {
    // Headphones: her level doesn't count, so speech quieter than her still ducks.
    var detector = TalkOverDetector(tuning: TalkOverDetector.tuning(herLevelCounts: false))
    let frames = room + repeated(50, mic: -40, her: -5)
    expect(run(&detector, frames).first?.1 == .duck, "with headphones the floor alone decides")
    var speaker = TalkOverDetector()
    expect(run(&speaker, frames).isEmpty, "on the speaker, the same speech is under her level − 20 dB")
}

do {
    // Digital silence (voice processing's mutes) is neither speech nor floor.
    let detector = TalkOverDetector()
    expect(!detector.isSpeech(micDb: -120, playbackDb: -120), "silence isn't speech")
    expect(TalkOverDetector.db([0.1, -0.1, 0.1, -0.1][...]) > -21 && TalkOverDetector.db([0.1, -0.1][...]) < -19, "dBFS of 0.1 rms is −20")
}

do {
    // Her held level: the loudest within the window around a frame.
    let levels = PlaybackLevels()
    levels.add(at: 10.0, db: -30)
    levels.add(at: 10.1, db: -8)
    levels.add(at: 10.5, db: -40)
    expect(levels.held(at: 10.05) == -8, "held level includes what plays just after")
    expect(levels.held(at: 10.3) == -120, "nothing within 150 ms before or 120 ms after 10.3")
    expect(levels.held(at: 10.4) == -40, "the next one, 100 ms after 10.4")
    expect(levels.held(at: 20) == -120, "silent long after")
}

do {
    var mic = RecentMic(seconds: 1)
    mic.push(Array(repeating: 0.5, count: 8_000))
    mic.push(Array(repeating: 0.25, count: 16_000))
    expect(mic.tail(0.5).count == 8_000 && mic.tail(0.5).allSatisfy { $0 == 0.25 }, "the last half second")
    expect(mic.tail(5).count <= 16_000 + 8_000, "never more than it holds")
}

do {
    // What was heard: the clips of the reply sounding when cut, in order; later replies named too.
    let marks = [
        ClipMark(speechId: "a", index: 0, text: "Morning!", startsAt: 1),
        ClipMark(speechId: "b", index: 0, text: "So, about today.", startsAt: 5),
        ClipMark(speechId: "b", index: 1, text: " The bank closes at four.", startsAt: 7),
        ClipMark(speechId: "b", index: 2, text: "Want me to remind you?", startsAt: 12),
        ClipMark(speechId: "c", index: 0, text: "I'll add that.", startsAt: nil),
    ]
    let payload = InterruptPayload.build(marks: marks, speechIds: ["a", "b", "c"], now: 8)
    expect(payload?.speechIds == ["b", "c"], "the cut reply first, then the queued one: \(String(describing: payload))")
    expect(payload?.heardText == "So, about today. The bank closes at four.", "words of clips that started: \(payload?.heardText ?? "")")
    let none = InterruptPayload.build(marks: [], speechIds: ["x"], now: 1)
    expect(none?.speechIds == ["x"] && none?.heardText == "", "nothing played yet: the reply, nothing heard")
    expect(InterruptPayload.build(marks: [], speechIds: [], now: 1) == nil, "no replies, no interruption")

    let header = InterruptPayload(speechIds: ["b"], heardText: "Café, 100% — ok?").header
    expect(!header.contains(where: { " \"{}:,%é—".contains($0) && $0 != "%" }), "header is URL-encoded: \(header)")
    let decoded = header.removingPercentEncoding.flatMap { try? JSONSerialization.jsonObject(with: Data($0.utf8)) as? [String: Any] }
    expect(decoded?["heardText"] as? String == "Café, 100% — ok?" && (decoded?["speechIds"] as? [String]) == ["b"], "decodes to the JSON the hub reads")
}

do {
    // When it's on.
    expect(TalkOverMode.choose(on: true, speaker: true, bluetooth: false, route: .speaker, spoken: true) == .speaker, "speaker: on with voice processing when asked")
    expect(TalkOverMode.choose(on: true, speaker: false, bluetooth: false, route: .speaker, spoken: true) == .off, "speaker: off by default")
    expect(TalkOverMode.choose(on: true, speaker: false, bluetooth: false, route: .wired, spoken: true) == .headphones, "wired: on")
    expect(TalkOverMode.choose(on: true, speaker: false, bluetooth: false, route: .bluetooth, spoken: true) == .off, "AirPods: off by default")
    expect(TalkOverMode.choose(on: true, speaker: false, bluetooth: true, route: .bluetooth, spoken: true) == .headphones, "AirPods: on when asked")
    expect(TalkOverMode.choose(on: true, speaker: true, bluetooth: true, route: .other, spoken: true) == .off, "car audio, AirPlay: off")
    expect(TalkOverMode.choose(on: false, speaker: true, bluetooth: true, route: .speaker, spoken: true) == .off, "the switch off")
    expect(TalkOverMode.choose(on: true, speaker: true, bluetooth: true, route: .speaker, spoken: false) == .off, "typed turns: off")
    expect(TalkOverMode.speakerDefault(savedOn: nil) == false, "speaker: off when nothing was saved")
    expect(TalkOverMode.speakerDefault(savedOn: true) == true, "speaker: kept on for an owner who saved talk-over on")
    expect(TalkOverMode.speakerDefault(savedOn: false) == false, "speaker: off when talk-over was saved off")
    expect(TalkOverMode.speaker.voiceProcessing && !TalkOverMode.headphones.voiceProcessing, "voice processing only on the speaker")
}

// Touch clips: only a plain clip id after the prefix.
expect(TouchClipPath.isAllowed("/api/stage/touch-clip/abc123"), "touch clip: a plain id")
expect(!TouchClipPath.isAllowed("/api/stage/touch-clip/"), "touch clip: no id")
expect(!TouchClipPath.isAllowed("/api/stage/touch-clip/../threads"), "touch clip: no ..")
expect(!TouchClipPath.isAllowed("/api/stage/touch-clip/%2e%2e/threads"), "touch clip: no encoded dots")
expect(!TouchClipPath.isAllowed("/api/stage/touch-clip/%2E%2E"), "touch clip: no encoded dots, upper case")
expect(!TouchClipPath.isAllowed("/api/stage/touch-clip/a?x=1"), "touch clip: no query")
expect(!TouchClipPath.isAllowed("/api/stage/touch-clip/a/b"), "touch clip: one segment")
expect(!TouchClipPath.isAllowed("/api/threads/x"), "touch clip: other routes")

// Touch lines: said whenever she isn't answering.
expect(TouchTurn.decide(phase: "idle", ownerTalking: false, touchPlaying: false) == .play, "touch: idle plays")
expect(TouchTurn.decide(phase: "listening", ownerTalking: false, touchPlaying: false) == .play, "touch: listening, nothing said yet, plays")
expect(TouchTurn.decide(phase: "listening", ownerTalking: true, touchPlaying: false) == .skip("you were talking"), "touch: the owner mid-sentence isn't cut off")
expect(TouchTurn.decide(phase: "speaking", ownerTalking: false, touchPlaying: true) == .queue, "touch: behind her last touch line, queued")
expect(TouchTurn.decide(phase: "idle", ownerTalking: false, touchPlaying: true) == .queue, "touch: while the last one is still coming, queued")
for phase in ["sending", "thinking", "speaking"] {
    expect(TouchTurn.decide(phase: phase, ownerTalking: false, touchPlaying: false) == .skip("she's answering"), "touch: a reply in progress (\(phase)) wins")
    expect(TouchTurn.whenReady(phase: phase, ownerTalking: false) == .skip("she's answering"), "touch: a reply that started while the clip came (\(phase)) wins")
}
expect(TouchTurn.whenReady(phase: "idle", ownerTalking: false) == .play(cutListen: false), "touch ready: idle plays")
expect(TouchTurn.whenReady(phase: "listening", ownerTalking: false) == .play(cutListen: true), "touch ready: the listen waits while she says it")
expect(TouchTurn.whenReady(phase: "listening", ownerTalking: true) == .skip("you were talking"), "touch ready: they started talking while it came")
expect(TouchTurn.ownerTalking(heard: true, quietMs: .infinity), "owner talking: speech heard")
expect(TouchTurn.ownerTalking(heard: false, quietMs: 120), "owner talking: a word just begun")
expect(!TouchTurn.ownerTalking(heard: false, quietMs: 900), "owner talking: quiet for a while")
expect(!TouchTurn.ownerTalking(heard: false, quietMs: .infinity), "owner talking: nothing loud yet")

// A touch or reminder clip clears the last reply's ids, so talking over it sends no interrupt.
expect(InterruptPayload.build(marks: [], speechIds: [], now: 10) == nil, "aside clip: nothing to report")

print("\(checks - failures)/\(checks) talk-over checks passed")
exit(failures == 0 ? 0 : 1)
