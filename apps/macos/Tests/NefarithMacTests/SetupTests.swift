import Foundation
import Testing
@testable import NefarithMac

@Suite struct SetupResume {
    @Test func midwayThroughTheFirstTourResumesOnTheEarliestUnseenStep() {
        // The nine-step tour: welcome, aboutYou, machine, voices, brain, permissions, shortcuts, privacy, ready.
        let expected: [SetupStep] = [.welcome, .aboutYou, .machine, .brain, .brain, .speech, .speech, .speech, .speech]
        for (index, step) in expected.enumerated() {
            #expect(SetupStep.migrated(index, fromLayout: 0) == step.rawValue, "old step \(index)")
        }
        #expect(SetupStep.migrated(42, fromLayout: 0) == 0)
        #expect(SetupStep.migrated(-1, fromLayout: 0) == 0)
    }

    @Test func aFinishedTourKeepsTheSameStep() {
        let old: [SetupStep] = [.welcome, .aboutYou, .machine, .voices, .brain, .permissions, .shortcuts, .privacy, .ready]
        for (index, step) in old.enumerated() {
            #expect(SetupStep.migrated(index, fromLayout: 0, completed: true) == step.rawValue)
        }
    }

    @Test func savedStepFromThisTourStays() {
        for step in SetupStep.allCases {
            #expect(SetupStep.migrated(step.rawValue, fromLayout: SetupStep.layout) == step.rawValue)
        }
        #expect(SetupStep.migrated(99, fromLayout: SetupStep.layout) == 0)
    }

    @Test func orderPutsSpeakingAndLanguageAfterVoicesAndConnectorsLast() {
        #expect(SetupStep.allCases.map(\.title) == [
            "Welcome", "About You", "Your Mac", "Chat Model", "Voices", "Speaking", "Language",
            "Permissions", "Shortcuts", "Privacy", "Connections", "Ready",
        ])
    }

    @MainActor
    @Test func preferencesMigrateOnceAndRememberTheLayout() throws {
        let name = "nefarith.tests.setup.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: name))
        defer { defaults.removePersistentDomain(forName: name) }
        defaults.set(6, forKey: "setupStep") // Shortcuts in the first tour
        let first = Preferences(defaults: defaults)
        #expect(first.setupStep == SetupStep.speech.rawValue)
        #expect(defaults.integer(forKey: "setupStepLayout") == SetupStep.layout)
        // Read again: already in this tour's order, so it isn't moved twice.
        #expect(Preferences(defaults: defaults).setupStep == SetupStep.speech.rawValue)
    }

    @MainActor
    @Test func newPreferencesStartUnchosen() throws {
        let name = "nefarith.tests.setup.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: name))
        defer { defaults.removePersistentDomain(forName: name) }
        let prefs = Preferences(defaults: defaults)
        #expect(prefs.speechRecognition)
        #expect(prefs.speakReplies == nil)
        #expect(prefs.replyLanguage == nil)
        prefs.speakReplies = false
        prefs.replyLanguage = .jp
        let again = Preferences(defaults: defaults)
        #expect(again.speakReplies == false)
        #expect(again.replyLanguage == .jp)
    }
}

@Suite struct VoiceServerEnvironment {
    @Test func mostlyTypingTurnsSpeechRecognitionOff() {
        #expect(AppModel.voiceEnvironment(pack: .recommended, speechRecognition: true) == [:])
        #expect(AppModel.voiceEnvironment(pack: .light, speechRecognition: true) == ["NEF_QWEN": "0"])
        #expect(AppModel.voiceEnvironment(pack: .recommended, speechRecognition: false) == ["NEF_STT": "0"])
        #expect(AppModel.voiceEnvironment(pack: .light, speechRecognition: false) == ["NEF_QWEN": "0", "NEF_STT": "0"])
    }
}

@Suite struct OwnPhrases {
    @Test func greetingOnlyPhrasesNeverWakeAnyone() {
        let matcher = WakeMatcher(custom: [.yuri: ["Hey", "Morning", "OK", "Good morning"], .amethyst: ["Sis"]])
        #expect(matcher.match("hey what's for dinner") == nil)
        #expect(matcher.match("morning everyone") == nil)
        #expect(matcher.match("good morning") == nil)
        #expect(matcher.match("sis got a minute")?.companion == .amethyst)
        #expect(matcher.match("hey yuri")?.companion == .yuri)
    }

    @Test func aClearedPhraseIsArchived() {
        #expect(OwnerProfile.cleared(from: [.yuri: "Sis", .nef: "Boss"], to: [.yuri: "  ", .nef: "Boss"]) == [.yuri])
        #expect(OwnerProfile.cleared(from: [.yuri: "Sis"], to: [:]) == [.yuri])
        #expect(OwnerProfile.cleared(from: [.yuri: ""], to: [:]).isEmpty)
        #expect(OwnerProfile.cleared(from: [:], to: [.yuri: "Sis"]).isEmpty)
    }
}
