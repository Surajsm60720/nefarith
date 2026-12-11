import Foundation
import Testing
@testable import NefarithMac

/// The Mac's side of the lock and voices: requests marked as the Mac app, 423s and other refusals,
/// the stage's cookie, locked reminders, and setting up a voice. No network: nothing here calls the hub.
@Suite struct HubRequestTests {
    @Test func everyHubRequestSaysItsTheMacApp() {
        let request = URLRequest.hub("api/lock/unlock", timeout: 7, method: "POST")
        #expect(request.value(forHTTPHeaderField: "x-nef-client") == "macos")
        #expect(request.httpMethod == "POST")
        #expect(request.timeoutInterval == 7)
        #expect(request.url?.absoluteString == "http://127.0.0.1:8787/api/lock/unlock")
        // No Origin: the hub treats a page's requests as a browser's.
        #expect(request.value(forHTTPHeaderField: "Origin") == nil)
        let query = URLRequest.hub("api/lock/phrase", query: [URLQueryItem(name: "lang", value: "jp")])
        #expect(query.url?.absoluteString == "http://127.0.0.1:8787/api/lock/phrase?lang=jp")
        #expect(query.httpMethod == "GET")
    }

    @Test func jsonBodies() throws {
        var request = URLRequest.hub("api/lock/settings", method: "PATCH")
        request.json(["idleMinutes": 15])
        #expect(request.value(forHTTPHeaderField: "Content-Type") == "application/json")
        let data = try #require(request.httpBody)
        let body = try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
        #expect(body["idleMinutes"] as? Int == 15)
    }

    @Test func lockedAnswers() {
        let locked = HubRefusal.from(status: 423, data: Data(#"{"error":"locked","reason":"locked"}"#.utf8))
        #expect(locked.isLocked)
        #expect(locked.reason == "locked")
        #expect(locked.errorDescription == "Unlock first.")
        let passcode = HubRefusal.from(status: 423, data: Data(#"{"error":"locked","reason":"passcode-needed","message":"Enter your passcode first."}"#.utf8))
        #expect(passcode.errorDescription == "Enter your passcode first.")
    }

    @Test func wrongPasscodeAndWaiting() {
        let wrong = HubRefusal.from(status: 401, data: Data(#"{"error":"That passcode isn't right.","reason":"wrong","triesLeft":2}"#.utf8))
        #expect(wrong.triesLeft == 2)
        #expect(wrong.errorDescription == "That passcode isn't right. 2 tries left.")
        let wait = HubRefusal.from(status: 429, data: Data(#"{"reason":"wait"}"#.utf8), retryAfterHeader: "300")
        #expect(wait.retryAfter == 300)
        #expect(wait.errorDescription == "Too many tries. Try again in 5 minutes.")
        #expect(HubRefusal.waitText(seconds: 30) == "Too many tries. Try again in 1 minute.")
        let notOwner = HubRefusal.from(status: 401, data: Data(#"{"reason":"not-owner"}"#.utf8))
        #expect(notOwner.errorDescription == "That didn't sound like you. Use your passcode.")
    }

    @Test func tooShortCarriesTheHubsNote() {
        let short = HubRefusal.from(status: 422, data: Data(#"{"error":"Too short.","reason":"too-short","quality":{"speechSeconds":1.2,"ok":false,"note":"That was too short. Say a sentence or two, about five seconds."}}"#.utf8))
        #expect(short.note == "That was too short. Say a sentence or two, about five seconds.")
        #expect(short.errorDescription == short.note)
        #expect(HubRefusal(status: 0).errorDescription == "Can't reach the hub.")
    }

    @Test func voiceTargets() {
        #expect(VoiceTarget.profile(7).header == "7")
        #expect(VoiceTarget.newOwner.header == "new-owner")
        #expect(VoiceTarget.newGuest("Zoë Park").header == "new-guest:Zo%C3%AB%20Park")
    }

    @Test func decodesTheVoiceStatus() throws {
        let json = #"""
        {"enabled":true,"model":{"status":"ready","ready":true},
         "profiles":[{"id":1,"name":"Sam","role":"owner","samples":{"mac":5,"iphone":0,"browser":1},"updated":"2026-12-11T09:00:00.000Z"},
                     {"id":2,"name":"Priya","role":"guest","samples":{"mac":3},"updated":null}],
         "lock":{"on":true,"unlocked":false,"until":null,"hasPasscode":true,"idleMinutes":10},
         "session":{"kind":"mac","deviceKind":"mac"}}
        """#
        let status = try JSONDecoder().decode(VoiceIDStatus.self, from: Data(json.utf8))
        #expect(status.owner?.name == "Sam")
        #expect(status.owner?.totalSamples == 6)
        #expect(status.guests.map(\.name) == ["Priya"])
        #expect(status.lock.hidesPrivate)
        #expect(status.guests.first?.count("iphone") == 0)
    }
}

@Suite struct StageCookieTests {
    @Test func theCookieIsTheOneTheHubWouldSet() throws {
        let cookie = try #require(StageCookieSync.cookie(StageCookie(name: "nef_unlock", value: "abc123"), for: URL(string: "http://127.0.0.1:8787")!))
        #expect(cookie.name == "nef_unlock")
        #expect(cookie.value == "abc123")
        #expect(cookie.domain == "127.0.0.1")
        #expect(cookie.path == "/")
        #expect(cookie.isHTTPOnly)
        #expect(cookie.isSessionOnly)
        #expect(!cookie.isSecure)
        #expect(cookie.sameSitePolicy == .sameSiteStrict)
    }

    @Test func onlyTheUnlockCookie() {
        let hub = URL(string: "http://127.0.0.1:8787")!
        #expect(StageCookieSync.cookie(StageCookie(name: "nef_device", value: "x"), for: hub) == nil)
        #expect(StageCookieSync.cookie(StageCookie(name: "nef_unlock", value: ""), for: hub) == nil)
    }

    @Test func clearingMatchesByNameAndHost() throws {
        let cookie = try #require(StageCookieSync.cookie(StageCookie(name: "nef_unlock", value: "v"), for: URL(string: "http://127.0.0.1:8787")!))
        #expect(StageCookieSync.matches(cookie, name: "nef_unlock", host: "127.0.0.1"))
        #expect(!StageCookieSync.matches(cookie, name: "nef_unlock", host: "localhost"))
        #expect(!StageCookieSync.matches(cookie, name: "other", host: "127.0.0.1"))
    }

    @Test func theStageHearsTheLock() throws {
        let json = LockBridge.json(LockState(on: true, unlocked: false, until: nil, hasPasscode: true, idleMinutes: 10))
        let body = try #require(try JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any])
        #expect(body["type"] as? String == "lock")
        #expect(body["on"] as? Bool == true)
        #expect(body["unlocked"] as? Bool == false)
    }

    @Test func unlockAnswersCarryTheCookie() throws {
        let json = #"{"lock":{"on":true,"unlocked":true,"until":"2026-12-11T10:00:00.000Z","hasPasscode":true,"idleMinutes":10},"stageCookie":{"name":"nef_unlock","value":"zz"}}"#
        let answer = try JSONDecoder().decode(LockAnswer.self, from: Data(json.utf8))
        #expect(answer.stageCookie == StageCookie(name: "nef_unlock", value: "zz"))
        #expect(answer.lock.unlocked && !answer.lock.hidesPrivate)
        #expect(PrivacyLock.date(answer.lock.until!) != nil)
    }
}

@Suite struct LockedReminderTests {
    @Test func aLockedReminderHasNoWords() throws {
        let json: [String: Any] = [
            "id": 3, "text": "", "line": "You have a reminder.", "locked": true,
            "threadId": "t1", "messageId": "m1", "firedAt": "2026-12-11T09:00:00.000Z", "agentId": "yuri",
        ]
        let reminder = try #require(FiredReminder(json: json))
        #expect(reminder.locked)
        #expect(reminder.text.isEmpty)
        #expect(reminder.line == "You have a reminder.")
        let open = try #require(FiredReminder(json: json.merging(["locked": false, "text": "Call the bank"]) { $1 }))
        #expect(!open.locked)
        // An older hub never says: not locked.
        var older = json
        older.removeValue(forKey: "locked")
        #expect(FiredReminder(json: older)?.locked == false)
    }
}

@Suite struct VoiceSetupTests {
    @Test func theOwnerReadsThreeLinesInEachLanguage() {
        var enrolment = VoiceEnrolment(.owner)
        #expect(enrolment.lines.count == 6)
        #expect(enrolment.lines.filter(Self.japanese).count == 3)
        #expect(enrolment.target == .newOwner)
        enrolment.tooShort("That was too short.")
        #expect(enrolment.index == 0)
        #expect(enrolment.lastResult == .tooShort("That was too short."))
        enrolment.kept(profileId: 9)
        #expect(enrolment.index == 1)
        // The rest go to the voice the first one made.
        #expect(enrolment.target == .profile(9))
        for _ in 0..<5 { enrolment.kept(profileId: 9) }
        #expect(enrolment.done)
        #expect(enrolment.kept == 6)
        enrolment.kept(profileId: 9)
        #expect(enrolment.kept == 6)
    }

    static func japanese(_ line: VoiceEnrolment.Line) -> Bool {
        line.text.unicodeScalars.contains { (0x3040...0x30FF).contains($0.value) || (0x4E00...0x9FFF).contains($0.value) }
    }

    @Test func everyJapaneseLineHasItsRomaji() {
        for line in VoiceEnrolment.ownerLines + VoiceEnrolment.guestLines + VoiceEnrolment.moreLines {
            if Self.japanese(line) {
                let reading = line.reading ?? ""
                #expect(!reading.isEmpty && !reading.unicodeScalars.contains { (0x3040...0x9FFF).contains($0.value) }, "\(line.text)")
            } else {
                #expect(line.reading == nil, "\(line.text)")
            }
        }
        #expect(VoiceEnrolment.ownerLines[1].reading == "Kyō wa chotto tsukareta kedo, mā daijōbu.")
    }

    @Test func unlockWordsCarryTheirRomaji() throws {
        let jp = try JSONDecoder().decode(UnlockPhrase.self, from: Data(#"{"phrase":"さくら つき","reading":"sakura tsuki","lang":"jp","expiresAt":"2026-12-11T10:01:00.000Z"}"#.utf8))
        #expect(jp.reading == "sakura tsuki")
        let en = try JSONDecoder().decode(UnlockPhrase.self, from: Data(#"{"phrase":"amber river","lang":"en"}"#.utf8))
        #expect(en.reading == nil)
    }

    @Test func othersReadTwoInEachLanguageUnderTheirName() {
        let guest = VoiceEnrolment(.guest(name: "Priya"))
        #expect(guest.lines.count == 4)
        #expect(guest.lines.filter(Self.japanese).count == 2)
        #expect(guest.target == .newGuest("Priya"))
        let more = VoiceEnrolment(.more(profileId: 4, name: "Sam"))
        #expect(more.target == .profile(4))
        #expect(more.lines.count == 4)
        #expect(more.lines.filter(Self.japanese).count == 2)
    }

    @Test func passcodeRules() {
        #expect(PasscodeRules.clean("12a3 45６") == "12345")
        #expect(PasscodeRules.clean("1234567890") == "12345678")
        #expect(PasscodeRules.valid("1234"))
        #expect(!PasscodeRules.valid("123"))
        #expect(!PasscodeRules.valid("123456789"))
        #expect(PasscodeRules.problem("123", "123") == "Use 4 to 8 digits.")
        #expect(PasscodeRules.problem("1234", "1235") == "Those don't match. Type the same digits twice.")
        #expect(PasscodeRules.problem("2468", "2468") == nil)
    }
}
