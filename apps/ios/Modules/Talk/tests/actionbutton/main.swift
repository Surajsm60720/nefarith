import Foundation

// Checks for the Action button rules in ../../ios/ActionButtonPure.swift, without the app:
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

// MARK: A press

expect(ActionPress.decide(phase: "idle", conversing: false) == .start, "idle, nothing under way: start")
expect(ActionPress.decide(phase: "listening", conversing: true) == .finishListening, "listening: done talking")
expect(ActionPress.decide(phase: "idle", conversing: true) == .stop, "the pause between hands-free turns: stop")
for phase in ["sending", "thinking", "speaking"] {
    expect(ActionPress.decide(phase: phase, conversing: true) == .stop, "\(phase): stop, her reply cut off")
}

/// The press, the engine and the activity together: a model of TalkLauncher's rules, played
/// through the presses the owner makes.
struct Model {
    var phase = "idle"
    var conversing = false
    var activities: [String] = []
    var nextId = 0
    var session: SessionShape?
    var activations = 0
    var foreground = false
    /// iOS from the background: one mixable activation allowed; anything after it is refused.
    var refusedSecond = true

    mutating func activate(recording: Bool, idle: Bool) -> Bool {
        switch SessionPlan.next(current: session, wantRecording: recording, foreground: foreground, idle: idle) {
        case .reuse: return true
        case .activate(let shape):
            if !foreground && (!shape.mixable && shape.recording || (refusedSecond && activations > 0)) { return false }
            activations += 1
            session = shape
            return true
        }
    }

    mutating func startActivity() {
        for id in ActivityRule.toEnd(existing: activities, keeping: nil) { activities.removeAll { $0 == id } }
        nextId += 1
        activities.append("a\(nextId)")
    }

    mutating func end() {
        activities = []
        session = nil
        activations = 0
        phase = "idle"
        conversing = false
    }

    mutating func press() {
        switch ActionPress.decide(phase: phase, conversing: conversing) {
        case .start:
            startActivity()
            // TalkLauncher's background start, then the engine's own activate (reused).
            guard activate(recording: true, idle: true), activate(recording: true, idle: true) else { return end() }
            phase = "listening"
            conversing = true
        case .finishListening:
            phase = "thinking"
        case .stop:
            end()
        }
    }
}

do {
    var model = Model()
    model.press()
    expect(model.phase == "listening", "a locked press listens")
    expect(model.activities.count == 1, "one activity per press")
    expect(model.activations == 1, "the session is activated once")
    expect(model.session == SessionShape(recording: true, mixable: true), "from the background the session mixes")
    model.press()
    expect(model.phase == "thinking", "the second press sends")
    expect(model.activities.count == 1, "still one activity while she answers")
    // Her reply plays on the same session.
    expect(model.activate(recording: false, idle: false), "playback reuses the recording session")
    expect(model.activations == 1, "playback doesn't activate again")
    model.press()
    expect(model.phase == "idle" && model.activities.isEmpty, "a press while she answers ends it and its activity")
    model.press()
    expect(model.activities.count == 1 && model.activations == 1, "the next conversation starts fresh, one activity")
}

do {
    // The old flow: the engine activated again after the launcher's mixable activation.
    var model = Model()
    model.startActivity()
    expect(model.activate(recording: true, idle: true), "first background activation")
    let again = SessionPlan.next(current: model.session, wantRecording: true, foreground: false, idle: true)
    expect(again == .reuse, "the engine reuses it rather than activating again (what iOS refused)")
}

// MARK: The audio session

let mixable = SessionShape(recording: true, mixable: true)
let full = SessionShape(recording: true, mixable: false)
let playback = SessionShape(recording: false, mixable: false)
expect(SessionPlan.next(current: nil, wantRecording: true, foreground: false) == .activate(mixable), "background start: mixable")
expect(SessionPlan.next(current: nil, wantRecording: true, foreground: true) == .activate(full), "in front: the full session")
expect(SessionPlan.next(current: nil, wantRecording: false, foreground: false) == .activate(playback), "a reply read out: playback")
expect(SessionPlan.next(current: mixable, wantRecording: true, foreground: false) == .reuse, "background, already up: reuse")
expect(SessionPlan.next(current: mixable, wantRecording: false, foreground: false) == .reuse, "her reply on the mixable session: reuse")
expect(SessionPlan.next(current: full, wantRecording: true, foreground: false) == .reuse, "locked mid-conversation: keep the full session")
expect(SessionPlan.next(current: mixable, wantRecording: true, foreground: true, idle: true) == .activate(full), "app in front, nothing playing: upgrade")
expect(SessionPlan.next(current: mixable, wantRecording: true, foreground: true, idle: false) == .reuse, "app in front mid-reply: no upgrade under running audio")
expect(SessionPlan.next(current: playback, wantRecording: true, foreground: false) == .activate(mixable), "playback to recording from the background: mixable")
expect(SessionPlan.next(current: playback, wantRecording: true, foreground: true) == .activate(full), "playback to recording in front: full")

// MARK: Refusals

expect(BackgroundRefusal.fourCC(560_557_684) == "'!int'", "'!int' reads as such")
expect(BackgroundRefusal.fourCC(561_017_449) == "'!pri'", "'!pri' reads as such")
expect(BackgroundRefusal.fourCC(1_936_290_409) == "'siri'", "'siri' reads as such")
expect(BackgroundRefusal.fourCC(-50) == "-50", "plain codes stay numbers")
expect(BackgroundRefusal.classify(code: BackgroundRefusal.Codes.insufficientPriority) == .micBusy, "a call: Mic busy, app stays closed")
expect(BackgroundRefusal.classify(code: BackgroundRefusal.Codes.siriIsRecording) == .micBusy, "Siri: Mic busy")
expect(BackgroundRefusal.classify(code: BackgroundRefusal.Codes.cannotInterruptOthers) == .openApp, "'!int' even mixable: the app in front can")
expect(BackgroundRefusal.classify(code: BackgroundRefusal.Codes.cannotStartRecording) == .openApp, "'!rec': the app in front can")

// MARK: The activity

expect(ActivityRule.toEnd(existing: ["a", "b"], keeping: nil) == ["a", "b"], "a new activity: all others end first")
expect(ActivityRule.toEnd(existing: ["a", "b"], keeping: "b") == ["a"], "reusing one: the rest end")
expect(ActivityRule.dismissal(lastPhase: "listening") == .now, "stopped while listening: gone at once")
expect(ActivityRule.dismissal(lastPhase: "speaking") == .now, "she finished: gone at once")
expect(ActivityRule.dismissal(lastPhase: "trouble") == .afterReading, "Mic busy: up long enough to read")

print("\(checks - failures)/\(checks) Action button checks passed")
exit(failures == 0 ? 0 : 1)
