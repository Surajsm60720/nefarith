import Foundation
import Testing
@testable import NefarithMac

/// Who tells the owner a reminder went off, and how (owner's plan r12).
@Suite struct ReminderRouting {
    private typealias S = ReminderDelivery.Situation

    @Test func theStageInSightSaysItItself() {
        #expect(ReminderDelivery.route(S(stageVisible: true)) == .page)
        // Even with voices off: the page shows her line and its Done/Snooze.
        #expect(ReminderDelivery.route(S(stageVisible: true, voiceOn: false)) == .page)
    }

    @Test func outOfSightSheSaysItAndTheNotificationKeepsIt() {
        #expect(ReminderDelivery.route(S()) == .speakAndNotify)
    }

    @Test func voicesOffOrMutedMeansTheNotificationAlone() {
        #expect(ReminderDelivery.route(S(voiceOn: false)) == .notify)
        #expect(ReminderDelivery.route(S(outputSilent: true)) == .notify)
    }

    @Test func aLockedScreenGetsTheNotificationNowAndHerVoiceOnReturn() {
        #expect(ReminderDelivery.route(S(screenAway: true)) == .notifyAndSpeakOnReturn)
        // A locked screen hides the stage, whatever the window says.
        #expect(ReminderDelivery.route(S(stageVisible: true, screenAway: true)) == .notifyAndSpeakOnReturn)
        #expect(ReminderDelivery.route(S(screenAway: true, voiceOn: false)) == .notify)
    }

    @Test func theIPhoneUsedLastSaysItAndTheMacOnlyShowsIt() {
        // One speaker at a time: the hub says the iPhone has it (`speakHere` false).
        #expect(ReminderDelivery.route(S(elsewhere: true)) == .notify)
        #expect(ReminderDelivery.route(S(screenAway: true, elsewhere: true)) == .notify)
        // The stage in sight still shows her line; the page itself stays quiet.
        #expect(ReminderDelivery.route(S(stageVisible: true, elsewhere: true)) == .page)
        #expect(ReminderDelivery.recheck(S(stageVisible: true, elsewhere: true), stageVisibleNow: false, pageSpeaking: false) == .notify)
    }

    @Test func neverTwice() {
        #expect(ReminderDelivery.route(S(handled: true)) == .ignore)
        // Re-sent on reconnect long after: the page shows it when it opens; nothing is said now.
        #expect(ReminderDelivery.route(S(replay: true, firedAgo: 600)) == .ignore)
        // Re-sent just after the hub fired it (it restarted before the app was listening): still new.
        #expect(ReminderDelivery.route(S(replay: true, firedAgo: 30)) == .speakAndNotify)
    }

    @Test func aWindowClosedAsItWentOffLeavesItToTheApp() {
        let handedToPage = S(stageVisible: true)
        #expect(ReminderDelivery.route(handedToPage) == .page)
        #expect(ReminderDelivery.recheck(handedToPage, stageVisibleNow: true, pageSpeaking: false) == .page)
        #expect(ReminderDelivery.recheck(handedToPage, stageVisibleNow: false, pageSpeaking: false) == .speakAndNotify)
        // The page had already started: no second voice, the notification keeps it.
        #expect(ReminderDelivery.recheck(handedToPage, stageVisibleNow: false, pageSpeaking: true) == .notify)
        #expect(ReminderDelivery.recheck(S(stageVisible: true, voiceOn: false), stageVisibleNow: false, pageSpeaking: false) == .notify)
    }

    @Test func clearsOnlyNotificationsHandledElsewhere() {
        let delivered = ["reminder-7@2026-12-05T10:00:00.000Z", "reminder-8@2026-12-05T10:05:00.000Z", "other"]
        let gone = ReminderAlerts.handledElsewhere(delivered: delivered, waiting: ["8@2026-12-05T10:05:00.000Z"])
        #expect(gone == ["reminder-7@2026-12-05T10:00:00.000Z"])
        // Snoozed and gone off again: the old notification is for a going-off that's over.
        #expect(ReminderAlerts.handledElsewhere(delivered: ["reminder-8@2026-12-05T10:05:00.000Z"], waiting: ["8@2026-12-05T10:15:00.000Z"]).count == 1)
    }

    @Test func aTapThatLaunchedTheAppWaitsForTheHub() {
        #expect(ReminderAlerts.retries(0))
        #expect(ReminderAlerts.retries(503))
        #expect(!ReminderAlerts.retries(200))
        #expect(!ReminderAlerts.retries(409))
        #expect(!ReminderAlerts.retries(404))
    }

    @Test func thePageKnowsBeforeItsFirstEvent() {
        let script = TheatreWindowController.nativeScript(version: "0.1.0", ax: false, offStage: true, said: ["7@2026-12-05T10:00:00.000Z"])
        #expect(script.contains(#"version: "0.1.0""#))
        #expect(script.contains("remindersOffStage: true"))
        #expect(script.contains(#"saidReminders: ["7@2026-12-05T10:00:00.000Z"]"#))
        #expect(TheatreWindowController.nativeScript(version: #"x"y"#, ax: true, offStage: false, said: []).contains(#"version: "x\"y""#))
    }

    @Test func onReturnOnlyWhatStillWaitsAndIsRecent() {
        #expect(ReminderDelivery.sayOnReturn(firedAgo: 120, stillWaiting: true, voiceOn: true, outputSilent: false))
        #expect(!ReminderDelivery.sayOnReturn(firedAgo: 120, stillWaiting: false, voiceOn: true, outputSilent: false))
        #expect(!ReminderDelivery.sayOnReturn(firedAgo: 16 * 60, stillWaiting: true, voiceOn: true, outputSilent: false))
        #expect(!ReminderDelivery.sayOnReturn(firedAgo: 120, stillWaiting: true, voiceOn: false, outputSilent: false))
        #expect(!ReminderDelivery.sayOnReturn(firedAgo: 120, stillWaiting: true, voiceOn: true, outputSilent: true))
    }

    @Test func readsTheHubsEvent() {
        let json: [String: Any] = [
            "id": 7, "text": "call mum", "line": "Hey, it's time to call your mum.", "agentId": "yuri",
            "threadId": "t1", "messageId": "m1", "firedAt": "2026-12-05T10:00:00.000Z", "late": false, "dueAt": "2026-12-05T10:00:00.000Z",
        ]
        let reminder = FiredReminder(json: json)
        #expect(reminder?.key == "7@2026-12-05T10:00:00.000Z")
        #expect(reminder?.companion == .yuri)
        #expect(reminder?.replay == false)
        #expect(reminder?.firedDate == Date(timeIntervalSince1970: 1_796_464_800))
        var replayed = json
        replayed["replay"] = true
        #expect(FiredReminder(json: replayed)?.replay == true)
        // An older hub doesn't say who speaks: the Mac does, as before.
        #expect(reminder?.speakHere == true)
        var elsewhere = json
        elsewhere["speakHere"] = false
        #expect(FiredReminder(json: elsewhere)?.speakHere == false)
        // Nothing to say or to point at: not a reminder the app can act on.
        var empty = json
        empty["line"] = ""
        #expect(FiredReminder(json: empty) == nil)
        #expect(FiredReminder(json: ["id": "7"]) == nil)
    }

    @Test func decodesTheClipByItsType() {
        #expect(ReminderAlerts.fileExtension(forAudioType: "audio/wav") == "wav")
        #expect(ReminderAlerts.fileExtension(forAudioType: "audio/x-wav") == "wav")
        #expect(ReminderAlerts.fileExtension(forAudioType: "audio/mpeg") == "mp3")
        #expect(ReminderAlerts.fileExtension(forAudioType: "") == "mp3")
    }

    @Test func reconnectsWithAGrowingWait() {
        #expect([1, 2, 3, 5, 6, 9].map(HubEvents.backoff) == [1, 2, 4, 16, 30, 30])
    }
}

/// The menu bar's dot for memories waiting for the owner's OK (owner's plan r11).
@Suite struct MemoryBadgeState {
    @Test func saysHowManyFromTheOwnersSide() {
        #expect(MemoryBadge.text(0) == nil)
        #expect(MemoryBadge.text(1) == "1 memory waiting for your OK")
        #expect(MemoryBadge.text(3) == "3 memories waiting for your OK")
        #expect(MemoryBadge.accessibilityLabel(0) == "Nefarith")
        #expect(MemoryBadge.accessibilityLabel(2) == "Nefarith, 2 memories waiting for your OK")
    }

    @Test func aNewImageOnlyWhenWhatItShowsChanges() {
        let glyph = StatusItemController.glyph
        #expect(glyph(.idle, true, .yuri, 0) == "idle")
        #expect(glyph(.idle, true, .yuri, 1) == "idle.dot")
        // 1 → 4 waiting: the same still image, so AppKit isn't asked to redraw the item.
        #expect(glyph(.idle, true, .yuri, 4) == glyph(.idle, true, .yuri, 1))
        // Who's on stage only matters while she's active.
        #expect(glyph(.idle, true, .nef, 1) == glyph(.idle, true, .yuri, 1))
        #expect(glyph(.speaking, true, .yuri, 1) == "yuri.speaking.dot")
        #expect(glyph(.speaking, false, .yuri, 1) == "idle.dot")
    }
}
