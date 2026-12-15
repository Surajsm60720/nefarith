import Foundation

// The pure rules behind the Action button and its Live Activity: what a press does, how the
// audio session is set up from the background, what a refusal means, and how the activity ends.
// Foundation only, so `bun run test:native` compiles this file with its tests and runs them
// without the app (Modules/Talk/tests/actionbutton). TalkLauncher and AudioSessionSetup follow
// these rules; docs/apps/IOS.md › Action button says why.

// MARK: - A press

/// What pressing the Action button (or Siri, Shortcuts, Control Center) does right now.
enum ActionPress: Equatable {
    /// Nothing under way: start listening, hands-free.
    case start
    /// She's listening: you're done talking (sends what you said, or ends if you said nothing).
    case finishListening
    /// Anything else under way (sending, thinking, her reply, the pause between hands-free
    /// turns): the conversation ends now, her reply cut off.
    case stop

    /// `phase`: the engine's phase name. `conversing`: a turn in flight or the pause between
    /// hands-free turns.
    static func decide(phase: String, conversing: Bool) -> ActionPress {
        switch phase {
        case "listening": return .finishListening
        case "idle": return conversing ? .stop : .start
        default: return .stop
        }
    }
}

// MARK: - The audio session

/// How the app's audio session is set up: recording (`playAndRecord`) or playback only, and
/// whether it mixes with other apps' audio (and ducks it).
struct SessionShape: Equatable {
    var recording: Bool
    var mixable: Bool
}

enum SessionStep: Equatable {
    /// The active session already does the job: touch nothing. A second `setActive` from the
    /// background is what iOS refused ('!int') on the owner's phone, right after the first
    /// one had succeeded.
    case reuse
    /// Set the category and activate.
    case activate(SessionShape)
}

enum SessionPlan {
    /// `current`: the session this app has active, nil when none. `foreground`: the app is on
    /// screen. From the background iOS only lets a session start that mixes with other audio
    /// ('!int', cannotInterruptOthers, otherwise); in front, the full non-mixable one (other
    /// audio pauses, AirPods keep full-bandwidth recording) is allowed, so a mixable session
    /// started from the Action button is upgraded once the app is in front, but only when
    /// `idle` (nothing of hers playing, no talk-over mic): changing the category under running
    /// audio engines would stop them mid-reply.
    static func next(current: SessionShape?, wantRecording: Bool, foreground: Bool, idle: Bool = true) -> SessionStep {
        guard let current else {
            return .activate(SessionShape(recording: wantRecording, mixable: wantRecording && !foreground))
        }
        if !wantRecording { return .reuse }
        if !current.recording { return .activate(SessionShape(recording: true, mixable: !foreground)) }
        if current.mixable && foreground && idle { return .activate(SessionShape(recording: true, mixable: false)) }
        return .reuse
    }
}

// MARK: - A refused background start

/// What to do when iOS won't start the microphone for a press made from the background.
enum BackgroundRefusal: Equatable {
    /// Something higher-priority holds the audio (a phone or FaceTime call, Siri): opening the
    /// app wouldn't help either, so the Dynamic Island says "Mic busy" and the press ends there.
    case micBusy
    /// A refusal the app could get past in front: open it, and say why in the log.
    case openApp

    /// `code`: the `NSOSStatusErrorDomain` code from `setActive`.
    static func classify(code: Int) -> BackgroundRefusal {
        switch code {
        case Codes.insufficientPriority, Codes.siriIsRecording: return .micBusy
        default: return .openApp
        }
    }

    /// `AVAudioSession.ErrorCode` values, as four-character codes.
    enum Codes {
        /// '!int': a non-mixable session activated from the background.
        static let cannotInterruptOthers = 560_557_684
        /// '!pri': another app (a call) has higher priority.
        static let insufficientPriority = 561_017_449
        /// 'siri': Siri is recording.
        static let siriIsRecording = 1_936_290_409
        /// '!rec': recording isn't allowed right now.
        static let cannotStartRecording = 561_145_187
    }

    /// '!int' and the like, readable in the log.
    static func fourCC(_ code: Int) -> String {
        let value = UInt32(truncatingIfNeeded: code)
        let bytes = [24, 16, 8, 0].map { UInt8((value >> UInt32($0)) & 0xFF) }
        guard bytes.allSatisfy({ $0 >= 32 && $0 < 127 }) else { return "\(code)" }
        return "'" + String(decoding: bytes, as: UTF8.self) + "'"
    }
}

// MARK: - The Live Activity

enum ActivityRule {
    /// Before a new activity is requested: every one this app has up goes, except the one being
    /// reused. Never more than one.
    static func toEnd(existing: [String], keeping: String?) -> [String] {
        existing.filter { $0 != keeping }
    }

    enum Dismissal: Equatable {
        /// Gone at once: the conversation ended (Stop, the Action button again, or she finished).
        case now
        /// Up a few seconds so the reason can be read ("Mic busy", "Didn't catch that").
        case afterReading
    }

    /// How the activity goes when the conversation ends, from the last phase it showed.
    static func dismissal(lastPhase: String) -> Dismissal {
        lastPhase == "trouble" ? .afterReading : .now
    }

    /// Seconds a trouble notice stays up.
    static let readingSeconds: TimeInterval = 4
}
