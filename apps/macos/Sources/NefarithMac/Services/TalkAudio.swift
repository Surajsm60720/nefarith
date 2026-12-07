import Foundation
import TalkCore

// MARK: Conversation loop

/// Hands-free talk, like the web page's conversation mode: after she answers, listen again,
/// until the owner goes quiet, presses Escape or the shortcut, or something fails. The rules
/// live here, apart from audio and network code, so they can be tested.
struct ConversationLoop: Equatable {
    /// How a turn came out.
    enum Outcome: Equatable {
        /// She answered (or the turn finished without a spoken reply).
        case replied
        /// The hub heard no words, or the clip was too short.
        case unheard
        /// Nobody spoke before listening gave up.
        case silent
        /// The hub refused or the turn broke.
        case failed(TalkNotice)
    }

    /// How a session ends.
    enum Ending: Equatable {
        /// Something to fix or retry, shown in the pill.
        case notice(TalkNotice)
        /// The owner went quiet in a hands-free session: a short, calm note.
        case quiet
    }

    enum Next: Equatable {
        case listen
        case end(Ending?)
    }

    /// Follow-up turns (and a turn started by a wake phrase) wait this long for the owner to
    /// start talking; then the session ends quietly.
    static let followUpWaitMs: Double = 8_000
    /// The first turn after a key press waits as long as the page does.
    static let firstWaitMs: Double = 30_000
    /// After her last clip has played, before the mic opens: her voice's tail in the room
    /// mustn't start the next turn (the web waits 350 ms).
    static let reopenDelay: Duration = .milliseconds(450)
    /// Mumbles or noise the hub can't make words of, in a row, before giving up.
    static let maxUnheardInARow = 2

    /// Listen again after she answers.
    let handsFree: Bool
    /// Started by "Hey …" rather than a key press: the owner already spoke, so the first
    /// turn waits only as long as a follow-up.
    let byWake: Bool
    /// Turns started so far, counting the one in progress.
    private(set) var turn = 0
    private(set) var unheardInARow = 0
    /// The owner pressed the shortcut to send: this is the last turn.
    private(set) var lastTurn = false

    init(handsFree: Bool, byWake: Bool = false) {
        self.handsFree = handsFree
        self.byWake = byWake
    }

    mutating func beginTurn() { turn += 1 }

    /// The owner pressed the shortcut while talking: send what they said, then stop.
    mutating func ownerSent() { lastTurn = true }

    /// How long listening waits for the owner to start talking this turn.
    var waitMs: Double { turn > 1 || byWake ? Self.followUpWaitMs : Self.firstWaitMs }

    /// Whether more turns will follow this one, if it goes well.
    var continues: Bool { handsFree && !lastTurn }

    mutating func after(_ outcome: Outcome) -> Next {
        switch outcome {
        case .replied:
            unheardInARow = 0
            return continues ? .listen : .end(nil)
        case .unheard:
            unheardInARow += 1
            return continues && unheardInARow < Self.maxUnheardInARow ? .listen : .end(.notice(.unheard))
        case .silent:
            // A key press with nothing said gets the usual note; a session already under
            // way (or one a wake phrase began) ends calmly.
            return turn <= 1 && !byWake ? .end(.notice(.unheard)) : .end(.quiet)
        case .failed(let notice):
            return .end(.notice(notice))
        }
    }
}
