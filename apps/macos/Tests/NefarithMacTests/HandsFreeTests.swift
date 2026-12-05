import Foundation
import Testing
@testable import NefarithMac

@Suite struct WakePhraseMatching {
    let matcher = WakeMatcher()

    private func who(_ text: String) -> Companion? { matcher.match(text)?.companion }

    @Test func greetingPlusEachName() {
        #expect(who("Hey Nef") == .nef)
        #expect(who("Hey Nefarith") == .nef)
        #expect(who("Hey Yuri") == .yuri)
        #expect(who("hi Ellie") == .capella)
        #expect(who("Hey Capella") == .capella)
        #expect(who("Okay Amy") == .amethyst)
        #expect(who("OK Amethyst") == .amethyst)
        #expect(who("Hey Sunny") == .sonora)
        #expect(who("Hey Sonora") == .sonora)
    }

    @Test func commonMishearings() {
        #expect(who("Hey Elly") == .capella)
        #expect(who("Hey Elli") == .capella)
        #expect(who("hey ally") == .capella)
        #expect(who("Hey a cappella") == .capella)
        #expect(who("Hey Neff") == .nef)
        // What the recognizer wrote for "Hey Nef" in testing.
        #expect(who("Hey nephew") == .nef)
        #expect(who("Enough") == .nef)
        #expect(who("That's enough") == nil)
        #expect(who("Enough of this") == nil)
        #expect(who("hey Neferith what time is it") == .nef)
        #expect(who("Hey Nev") == .nef)
        #expect(who("Hey Nef arith") == .nef)
        #expect(who("Hey Nefereth") == .nef)
        #expect(who("Hey you're e") == .yuri)
        #expect(who("Hey Yury") == .yuri)
        #expect(who("Hey Aimee") == .amethyst)
        #expect(who("Hey Sonny") == .sonora)
        #expect(who("Hey Senora") == .sonora)
    }

    @Test func punctuationCaseAndLeadIn() {
        #expect(who("HEY, YURI!") == .yuri)
        #expect(who("Oh hey Nef") == .nef)
        #expect(who("Hey… Ellie?") == .capella)
    }

    @Test func siriIsNotYuri() {
        #expect(who("Hey Siri") == nil)
        #expect(who("Hey Siri what's the weather") == nil)
        #expect(who("OK Siri") == nil)
        #expect(who("Siri, hey Yuri") == nil)
        #expect(who("Hey Yuri") == .yuri)
        #expect(who("Hey Yuri, ask Siri later") == .yuri)
        #expect(matcher.contextualStrings.contains("Hey Siri"))
    }

    @Test func nothingWithoutAGreetingOrAName() {
        #expect(who("Yuri") == nil)
        #expect(who("Hey") == nil)
        #expect(who("Hey you") == nil)
        #expect(who("Hey Annie") == nil)
        #expect(who("Hey Jeff") == nil)
        #expect(who("I told Yuri hey about it") == nil)
        #expect(who("so I was saying to my friend hey Amy") == nil)
        #expect(who("") == nil)
    }

    @Test func keepsWhatComesAfter() {
        #expect(matcher.match("Hey Yuri, what's for dinner?") == .init(companion: .yuri, remainder: "whats for dinner"))
        #expect(matcher.match("Hey Yuri") == .init(companion: .yuri, remainder: ""))
        #expect(matcher.match("Hey a cappella, finish this") == .init(companion: .capella, remainder: "finish this"))
    }

    @Test func ownersPhrases() {
        let custom = WakeMatcher(custom: [.yuri: ["Sis, got a minute?"], .nef: ["Nef, you there?"]])
        #expect(custom.match("sis got a minute") == .init(companion: .yuri, remainder: ""))
        #expect(custom.match("Sis, got a minute? I need help") == .init(companion: .yuri, remainder: "i need help"))
        #expect(custom.match("Nef you there") == .init(companion: .nef, remainder: ""))
        #expect(custom.match("Neff, you there?")?.companion == .nef)
        // Built-ins still work alongside.
        #expect(custom.match("Hey Sunny")?.companion == .sonora)
        #expect(custom.match("got a minute") == nil)
    }

    @Test func phraseFromAWakeMemory() {
        #expect(WakeMatcher.phrase(fromMemory: "Calls Nef with “Hey Nef”") == "Hey Nef")
        #expect(WakeMatcher.phrase(fromMemory: "Calls Yuri with \"Sis, got a minute?\"") == "Sis, got a minute")
        #expect(WakeMatcher.phrase(fromMemory: "Calls Ellie with Ellie, look") == "Ellie, look")
        #expect(WakeMatcher.phrase(fromMemory: "Wakes to Ellie's voice.") == nil)
    }

    @Test func soundAlikeKeys() {
        #expect(WakeMatcher.phonetic("Ellie") == WakeMatcher.phonetic("Elly"))
        #expect(WakeMatcher.phonetic("Neff") == "nef")
        #expect(WakeMatcher.phonetic("Nev") == "nef")
        #expect(WakeMatcher.phonetic("Capella") == "kapela")
        #expect(WakeMatcher.distance("kitten", "sitting") == 3)
    }

    @Test func recognizerHintsNameEveryone() {
        let hints = matcher.contextualStrings
        for c in Companion.allCases {
            #expect(hints.contains("Hey \(c.shortName)"))
            #expect(hints.contains("Hey \(c.fullName)"))
        }
    }
}

@Suite struct WakeEnergyGate {
    /// Feeds `ms` of 100 ms chunks at `level`; returns the events.
    private func run(_ gate: inout WakeGate, level: Float, ms: Int) -> [WakeGate.Event] {
        var out: [WakeGate.Event] = []
        for _ in 0..<(ms / 100) { if let e = gate.push(level: level, ms: 100) { out.append(e) } }
        return out
    }

    @Test func staysShutInAQuietRoom() {
        var gate = WakeGate()
        #expect(run(&gate, level: 0.002, ms: 60_000).isEmpty)
        #expect(!gate.isOpen)
    }

    @Test func opensForSpeechAndClosesAfterIt() {
        var gate = WakeGate()
        _ = run(&gate, level: 0.002, ms: 1_000)
        #expect(run(&gate, level: 0.08, ms: 1_200) == [.open])
        #expect(run(&gate, level: 0.002, ms: 1_000) == [.close])
        #expect(run(&gate, level: 0.08, ms: 300) == [.open])
    }

    @Test func aClickDoesNotOpenIt() {
        var gate = WakeGate()
        _ = run(&gate, level: 0.002, ms: 1_000)
        #expect(run(&gate, level: 0.2, ms: 100).isEmpty)
        #expect(run(&gate, level: 0.002, ms: 500).isEmpty)
    }

    @Test func continuousSoundIsCutOffAndMustGoQuietFirst() {
        var gate = WakeGate()
        _ = run(&gate, level: 0.002, ms: 1_000)
        // A TV: opens once, closes at the six-second cap, stays shut while it keeps going.
        #expect(run(&gate, level: 0.08, ms: 20_000) == [.open, .close])
        // Quiet for a moment re-arms it.
        _ = run(&gate, level: 0.002, ms: 1_000)
        #expect(run(&gate, level: 0.08, ms: 300) == [.open])
    }

    @Test func aSteadyNoiseStopsCountingInTime() {
        var gate = WakeGate()
        // A fan just loud enough to count: after a few minutes it's part of the room.
        var opens = 0
        for _ in 0..<30 {
            opens += run(&gate, level: 0.03, ms: 10_000).filter { $0 == .open }.count
        }
        #expect(opens >= 1)
        #expect(run(&gate, level: 0.03, ms: 30_000).filter { $0 == .open }.isEmpty)
        // A voice over the fan still opens it.
        _ = run(&gate, level: 0.03, ms: 2_000)
        #expect(run(&gate, level: 0.2, ms: 500).contains(.open))
    }
}

@Suite struct HandsFreeLoop {
    @Test func listensAgainAfterEachAnswer() {
        var loop = ConversationLoop(handsFree: true)
        loop.beginTurn()
        #expect(loop.waitMs == ConversationLoop.firstWaitMs)
        #expect(loop.after(.replied) == .listen)
        loop.beginTurn()
        #expect(loop.waitMs == ConversationLoop.followUpWaitMs)
        #expect(loop.after(.replied) == .listen)
        loop.beginTurn()
        #expect(loop.turn == 3)
    }

    @Test func endsQuietlyWhenTheOwnerStopsTalking() {
        var loop = ConversationLoop(handsFree: true)
        loop.beginTurn()
        _ = loop.after(.replied)
        loop.beginTurn()
        #expect(loop.after(.silent) == .end(.quiet))
    }

    @Test func aKeyPressWithNothingSaidStillSaysSo() {
        var loop = ConversationLoop(handsFree: true)
        loop.beginTurn()
        #expect(loop.after(.silent) == .end(.notice(.unheard)))
    }

    @Test func pressingToSendMakesItTheLastTurn() {
        var loop = ConversationLoop(handsFree: true)
        loop.beginTurn()
        _ = loop.after(.replied)
        loop.beginTurn()
        loop.ownerSent()
        #expect(!loop.continues)
        #expect(loop.after(.replied) == .end(nil))
    }

    @Test func offMeansOneTurn() {
        var loop = ConversationLoop(handsFree: false)
        loop.beginTurn()
        #expect(loop.after(.replied) == .end(nil))
        var unheard = ConversationLoop(handsFree: false)
        unheard.beginTurn()
        #expect(unheard.after(.unheard) == .end(.notice(.unheard)))
    }

    @Test func oneMumbleIsForgivenTwoEndIt() {
        var loop = ConversationLoop(handsFree: true)
        loop.beginTurn()
        #expect(loop.after(.unheard) == .listen)
        loop.beginTurn()
        #expect(loop.after(.unheard) == .end(.notice(.unheard)))

        var recovered = ConversationLoop(handsFree: true)
        recovered.beginTurn()
        _ = recovered.after(.unheard)
        recovered.beginTurn()
        _ = recovered.after(.replied)
        recovered.beginTurn()
        #expect(recovered.after(.unheard) == .listen)
    }

    @Test func failuresEndTheSession() {
        var loop = ConversationLoop(handsFree: true)
        loop.beginTurn()
        #expect(loop.after(.failed(.hubDown)) == .end(.notice(.hubDown)))
    }

    @Test func aWakePhraseTurnWaitsLikeAFollowUp() {
        var loop = ConversationLoop(handsFree: true, byWake: true)
        loop.beginTurn()
        #expect(loop.waitMs == ConversationLoop.followUpWaitMs)
        #expect(loop.after(.silent) == .end(.quiet))
    }
}
