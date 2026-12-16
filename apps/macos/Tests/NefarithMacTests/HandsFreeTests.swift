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

    @Test func ownersShortNames() {
        // Defaults hold with nothing set.
        #expect(matcher.match("Hey Bea") == nil)
        let named = WakeMatcher(shortNames: [.amethyst: "Bea", .yuri: "Big Sis", .sonora: "Amy"])
        #expect(named.match("Hey Bea, what's up") == .init(companion: .amethyst, remainder: "whats up"))
        #expect(named.match("Hey big sis can you help") == .init(companion: .yuri, remainder: "can you help"))
        // Another companion's built-in name is never taken over.
        #expect(named.match("Hey Amy")?.companion == .amethyst)
        #expect(named.match("Hey Amethyst")?.companion == .amethyst)
        // The old default keeps working.
        #expect(named.match("Hey Yuri")?.companion == .yuri)
        // No greeting, no wake: a name alone is talk about her.
        #expect(named.match("Bea is out today") == nil)
        // A name that's only a greeting or filler is ignored.
        let filler = WakeMatcher(shortNames: [.nef: "Hey", .yuri: "ok"])
        #expect(filler.match("Hey there") == nil)
        #expect(filler.match("Hey Yuri")?.companion == .yuri)
        #expect(named.contextualStrings.contains("Hey Big Sis"))
        #expect(named.contextualStrings.contains("Hey Capella"))
    }

    @Test func shortNameFromANameMemory() {
        #expect(WakeMatcher.shortName(fromMemory: "Calls Capella “Elle”") == "Elle")
        #expect(WakeMatcher.shortName(fromMemory: "The owner calls Amethyst “Big Sis” now.") == "Big Sis")
        // Only a quoted name counts.
        #expect(WakeMatcher.shortName(fromMemory: "The owner calls Capella by her full name.") == nil)
        #expect(WakeMatcher.shortName(fromMemory: "Doesn't call Capella Ellie anymore") == nil)
        #expect(WakeMatcher.shortName(fromMemory: "Calls Capella “E”") == nil)
        #expect(WakeMatcher.shortName(fromMemory: "Calls Capella “a very long name that is really a sentence”") == nil)
        let list: [(key: String, content: String)] = [
            ("name", "Name: Sam"), ("name.capella", "Calls Capella “Elle”"), ("name.yuri", "Calls Yuri “Yuri”"), ("name.nobody", "Calls Bob “Bo”"),
            ("wake.yuri", "Calls Yuri with “Sis”"),
        ]
        #expect(OwnerProfile.shortNames(in: list) == [.capella: "Elle", .yuri: "Yuri"])
    }

    @Test func whatTheOwnerCallsThem() {
        // Every companion has a name: the typed one when it can be hers, else her default.
        let names = OwnerProfile.callNames([.capella: " Elle ", .amethyst: "Amy", .sonora: "  ", .nef: "Ellie"])
        #expect(names == [.nef: "Nef", .yuri: "Yuri", .capella: "Elle", .amethyst: "Amy", .sonora: "Sunny"])
        // Only names that differ from the default, in any case, reach the wake matcher.
        #expect(OwnerProfile.custom([.capella: "Elle", .amethyst: "amy", .sonora: "Sonora"]) == [.capella: "Elle", .sonora: "Sonora"])
    }

    @Test func namesThatCantBeHers() {
        let none: [Companion: String] = [:]
        #expect(OwnerProfile.problem(for: .capella, "Elle", names: none) == nil)
        #expect(OwnerProfile.problem(for: .capella, "", names: none) == nil)
        #expect(OwnerProfile.problem(for: .capella, "ellie", names: none) == nil)
        #expect(OwnerProfile.problem(for: .capella, "Amy", names: none) == "Amethyst already goes by Amy.")
        #expect(OwnerProfile.problem(for: .capella, "sonóra", names: none) == "Sonora already goes by Sonora.")
        #expect(OwnerProfile.problem(for: .capella, "Bea", names: [.amethyst: "Bea"]) == "Amethyst already goes by Bea.")
        #expect(OwnerProfile.problem(for: .capella, "Sonny", names: none) == "Sonora already goes by Sonny.")
        #expect(OwnerProfile.problem(for: .yuri, "Will", names: none) == "“Will” would be heard as part of a sentence. Pick another.")
        #expect(OwnerProfile.problem(for: .yuri, "Oh hey", names: none) == "“Oh hey” would be heard as part of a sentence. Pick another.")
        let shape = "Use a short name: up to three words, letters first."
        #expect(OwnerProfile.problem(for: .yuri, "E", names: none) == shape)
        #expect(OwnerProfile.problem(for: .yuri, "Elle!", names: none) == shape)
        #expect(OwnerProfile.problem(for: .yuri, "one two three four", names: none) == shape)
        #expect(OwnerProfile.problem(for: .yuri, "Big Sis", names: none) == nil)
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

    @Test func aTurnLimitShowsTheHubsWordsAndEndsTheSession() {
        let said = Data(#"{"error":"Too many messages in a short time. Wait a moment and try again.","reason":"limit"}"#.utf8)
        let notice = TalkNotice.refusal(status: 429, body: said)
        #expect(notice == .limited("Too many messages in a short time. Wait a moment and try again."))
        #expect(notice.text == "Too many messages in a short time. Wait a moment and try again.")
        // Matched on the status: a 429 that says "busy" isn't the 409 that gets one more try.
        #expect(TalkNotice.refusal(status: 429, body: Data(#"{"reason":"busy"}"#.utf8)) == .limited(TalkNotice.limitLine))
        #expect(TalkNotice.refusal(status: 429, body: Data()) == .limited(TalkNotice.limitLine))
        #expect(TalkNotice.refusal(status: 409, body: Data()) == .busy)
        var loop = ConversationLoop(handsFree: true)
        loop.beginTurn()
        #expect(loop.after(.failed(notice)) == .end(.notice(notice)))
    }

    @Test func aWakePhraseTurnWaitsLikeAFollowUp() {
        var loop = ConversationLoop(handsFree: true, byWake: true)
        loop.beginTurn()
        #expect(loop.waitMs == ConversationLoop.followUpWaitMs)
        #expect(loop.after(.silent) == .end(.quiet))
    }
}
