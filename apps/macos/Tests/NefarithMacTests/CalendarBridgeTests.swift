import Foundation
import Testing
@testable import NefarithMac

// Apple Calendar's request rules (CalendarBridge.swift): no EventKit, no Calendar access asked.

private let kolkata: Calendar = {
    var cal = Calendar(identifier: .gregorian)
    cal.timeZone = TimeZone(identifier: "Asia/Kolkata")!
    return cal
}()

private func iso(_ text: String) -> Date { ISO8601DateFormatter().date(from: text)! }

@Suite struct CalendarBridgeTests {
    @Test func readsOnlyCalendarRequestsWithAnID() throws {
        let id = "6f1c2e7a-0b9e-4d5e-9a3b-2f4c1d0e8a77"
        let request = try #require(CalendarRequest(json: ["id": id, "family": "calendar", "op": "agenda", "params": ["from": "2026-12-05T18:30:00.000Z", "to": "2026-12-06T18:30:00.000Z"]]))
        #expect(request.op == .agenda)
        #expect(request.params["from"] as? String == "2026-12-05T18:30:00.000Z")
        #expect(CalendarRequest(json: ["id": id, "family": "reminders", "op": "agenda"]) == nil)
        #expect(CalendarRequest(json: ["id": "not-a-uuid", "family": "calendar", "op": "agenda"]) == nil)
        #expect(CalendarRequest(json: ["id": id, "family": "calendar", "op": "send"]) == nil)
        let bare = try #require(CalendarRequest(json: ["id": id, "family": "calendar", "op": "status"]))
        #expect(bare.params.isEmpty)
    }

    @Test func readsTimesAndRanges() throws {
        #expect(CalendarParams.date("2026-12-09T04:30:00.000Z") == iso("2026-12-09T04:30:00Z"))
        #expect(CalendarParams.date("2026-12-09T04:30:00Z") == iso("2026-12-09T04:30:00Z"))
        #expect(CalendarParams.date("tomorrow") == nil)
        #expect(CalendarParams.day("2026-12-09", calendar: kolkata) == iso("2026-12-08T18:30:00Z"))
        #expect(CalendarParams.day("2026-02-30", calendar: kolkata) == nil)
        let range = try CalendarParams.range(["from": "2026-12-05T18:30:00.000Z", "to": "2026-12-06T18:30:00.000Z"])
        #expect(range.to.timeIntervalSince(range.from) == 86_400)
        #expect(throws: CalendarFailure.invalid("The range ends before it starts.")) {
            try CalendarParams.range(["from": "2026-12-06T18:30:00Z", "to": "2026-12-05T18:30:00Z"])
        }
        #expect(throws: CalendarFailure.self) { try CalendarParams.range(["from": "2026-01-01T00:00:00Z", "to": "2027-06-01T00:00:00Z"]) }
    }

    @Test func parsesATimedAddWithAnHourByDefault() throws {
        let draft = try EventDraft.parse(["title": "  Dinner ", "start": "2026-12-09T14:30:00.000Z", "allDay": false, "calendar": "Home", "location": "Café"])
        #expect(draft == EventDraft(title: "Dinner", start: iso("2026-12-09T14:30:00Z"), end: iso("2026-12-09T15:30:00Z"), allDay: false, calendar: "Home", location: "Café", notes: nil))
        #expect(throws: CalendarFailure.invalid("The event needs a title.")) { try EventDraft.parse(["start": "2026-12-09T14:30:00Z"]) }
        #expect(throws: CalendarFailure.invalid("It ends before it starts.")) {
            try EventDraft.parse(["title": "x", "start": "2026-12-09T14:30:00Z", "end": "2026-12-09T13:30:00Z"])
        }
    }

    @Test func allDayEndsOnItsLastDayForEventKit() throws {
        // The hub sends the day after the last one (exclusive), as Google does.
        let draft = try EventDraft.parse(["title": "Leave", "allDay": true, "startDate": "2026-12-24", "endDate": "2026-12-27", "start": "2026-12-23T18:30:00.000Z"], calendar: kolkata)
        #expect(draft.allDay)
        #expect(draft.start == iso("2026-12-23T18:30:00Z"))
        #expect(draft.end == iso("2026-12-25T18:30:00Z"), "the 26th's midnight: EventKit's last day")
        let oneDay = try EventDraft.parse(["title": "Off", "allDay": true, "startDate": "2026-12-24", "endDate": "2026-12-25"], calendar: kolkata)
        #expect(oneDay.start == oneDay.end)
    }

    @Test func parsesEditsAndRefusesEmptyOnes() throws {
        let move = try EventChange.parse(["id": "ABC-123:XYZ|1765004400", "name": "Standup", "series": false, "start": "2026-12-06T05:00:00.000Z", "end": "2026-12-06T05:15:00.000Z", "allDay": false])
        #expect(move.id == EventID(identifier: "ABC-123:XYZ", occurrence: Date(timeIntervalSince1970: 1_765_004_400)))
        #expect(move.start == iso("2026-12-06T05:00:00Z") && move.end == iso("2026-12-06T05:15:00Z"))
        #expect(move.changesTime && !move.series)
        let rename = try EventChange.parse(["id": "E1", "title": "Checkup", "series": true])
        #expect(rename.title == "Checkup" && rename.series && !rename.changesTime && rename.id.occurrence == nil)
        let clear = try EventChange.parse(["id": "E1", "location": ""])
        #expect(clear.location == "")
        let endOnly = try EventChange.parse(["id": "E1", "end": "2026-12-06T06:00:00.000Z"])
        #expect(endOnly.end == iso("2026-12-06T06:00:00Z") && endOnly.start == nil)
        #expect(throws: CalendarFailure.invalid("Say what to change.")) { try EventChange.parse(["id": "E1", "name": "x"]) }
        #expect(throws: CalendarFailure.self) { try EventChange.parse(["title": "x"]) }
    }

    @Test func eventIDsRoundTrip() throws {
        let id = EventID(identifier: "1A2B:3C4D", occurrence: iso("2026-12-06T04:30:00Z"))
        #expect(id.raw == "1A2B:3C4D|1796531400")
        #expect(EventID(raw: id.raw) == id)
        #expect(EventID(raw: "plain")?.occurrence == nil)
        #expect(EventID(raw: "") == nil)
    }

    @Test func formatsEventsForTheHub() throws {
        let timed = CalendarItem(identifier: "E2", title: "Standup", start: iso("2026-12-06T04:30:00Z"), end: iso("2026-12-06T04:45:00Z"), allDay: false, calendar: "Work", source: "Exchange", location: nil, notes: "agenda", recurring: true, free: false)
        let json = timed.json(calendar: kolkata)
        #expect(json["id"] as? String == "E2|1796531400")
        #expect(json["start"] as? String == "2026-12-06T04:30:00Z")
        #expect(json["end"] as? String == "2026-12-06T04:45:00Z")
        #expect(json["calendar"] as? String == "Work" && json["source"] as? String == "Exchange")
        #expect(json["recurring"] as? Bool == true)
        #expect(json["allDay"] == nil && json["free"] == nil && json["location"] == nil && json["notes"] == nil, "notes stay on this Mac")

        // EventKit's all-day event: midnight to 23:59:59 of its last day.
        let holiday = CalendarItem(identifier: "E3", title: "Holiday", start: iso("2026-12-05T18:30:00Z"), end: iso("2026-12-06T18:29:59Z"), allDay: true, calendar: "Holidays", source: "Other", location: nil, notes: nil, recurring: false, free: true)
        let day = holiday.json(calendar: kolkata)
        #expect(day["allDay"] as? Bool == true)
        #expect(day["startDate"] as? String == "2026-12-06")
        #expect(day["endDate"] as? String == "2026-12-07")
        #expect(day["free"] as? Bool == true)

        let reply = CalendarReply.events([timed, holiday], calendar: kolkata)
        let events = try #require(reply["events"] as? [[String: Any]])
        #expect(events.map { $0["title"] as? String } == ["Holiday", "Standup"])
        #expect(timed.matches("stand AGENDA") && !timed.matches("dentist") && !timed.matches("  "))
    }

    @Test func picksTheCalendarByNameAndAsksWhenTwoMatch() throws {
        let calendars = [
            CalendarChoice(identifier: "c1", title: "Home", source: "iCloud", writable: true),
            CalendarChoice(identifier: "c2", title: "Work", source: "iCloud", writable: true),
            CalendarChoice(identifier: "c3", title: "Work", source: "Exchange", writable: true),
            CalendarChoice(identifier: "c4", title: "Holidays", source: "Other", writable: false),
        ]
        #expect(try CalendarChoice.pick("home", from: calendars).identifier == "c1")
        #expect(try CalendarChoice.pick("Work (Exchange)", from: calendars).identifier == "c3")
        #expect(try CalendarChoice.pick("work  ( icloud )", from: calendars).identifier == "c2")
        #expect(throws: CalendarFailure(status: .ambiguous, message: "More than one calendar is called “Work” (iCloud, Exchange). Ask which one, like “Work (iCloud)”.")) {
            try CalendarChoice.pick("Work", from: calendars)
        }
        do {
            _ = try CalendarChoice.pick("Holidays", from: calendars)
            Issue.record("a read-only calendar can't be picked")
        } catch {
            #expect(error.status == .notFound)
            #expect(error.message.contains("Home, Work"))
        }
    }

    @Test func stopsWhenTheEventIsAnotherOneNow() {
        #expect(throws: Never.self) { try CalendarNames.check("standup", actual: "Standup") }
        #expect(throws: Never.self) { try CalendarNames.check(nil, actual: "Anything") }
        #expect(throws: CalendarFailure.invalid("That event is called “Dentist”, not “Standup”. Nothing changed; look it up again.")) {
            try CalendarNames.check("Standup", actual: "Dentist")
        }
    }

    @Test func buildsReplies() throws {
        let ok = CalendarReply.ok("i", ["access": "full"])
        #expect(ok["ok"] as? Bool == true && (ok["data"] as? [String: Any])?["access"] as? String == "full")
        let no = CalendarReply.failed("i", .needsAccess)
        #expect(no["ok"] as? Bool == false && no["status"] as? String == "needs_access")
        #expect(JSONSerialization.isValidJSONObject(no))
    }

    @Test func saysCalendarAccessPlainly() {
        #expect(CalendarAccess.notAsked.line == "Needs Calendar access")
        #expect(CalendarAccess.full.granted && !CalendarAccess.writeOnly.granted)
        #expect(CalendarAccess.notAsked.wire == "none" && CalendarAccess.full.wire == "full")
        var c = HubConnector(id: "applecalendar", name: "Apple Calendar", blurb: "", enabled: true, status: "ready", statusText: "On.", secrets: [])
        #expect(c.readsMacCalendar)
        #expect(ConnectorSummary.line(c, on: true, calendar: .notAsked) == "Needs Calendar access")
        #expect(ConnectorSummary.line(c, on: true, calendar: .full) == "On")
        #expect(ConnectorSummary.line(c, on: false, calendar: .notAsked) == "Off")
        c = HubConnector(id: "gmail", name: "Gmail", blurb: "", enabled: true, status: "ready", statusText: "On.", secrets: [])
        #expect(!c.readsMacCalendar)
    }
}

@Suite struct GoogleProviderTests {
    private func connector(_ id: String, scopes: [String]) -> HubConnector {
        var c = HubConnector(
            id: id, name: id, blurb: "", enabled: true, status: "needs_secret", statusText: "Not signed in.",
            secrets: [.init(key: "client_secret", label: "Client secret", help: nil, set: true, source: "mac", envName: nil, optional: true)],
            config: [.init(key: "client_id", label: "Client ID", type: "text", placeholder: nil, required: true, value: "123.apps.googleusercontent.com", source: "saved", envName: nil)])
        c.auth = .init(kind: "oauth", provider: "google", flow: "loopback", scopes: scopes, multiAccount: true)
        return c
    }

    @Test func isTheInstalledAppFlowWithPKCE() {
        let google = ConnectorProviders.google
        #expect(ConnectorProviders.byID["google"] == google)
        #expect(google.flow == .loopback)
        #expect(google.challenge == .s256)
        #expect(google.authorizeURL?.absoluteString == "https://accounts.google.com/o/oauth2/v2/auth")
        #expect(google.tokenURL?.absoluteString == "https://oauth2.googleapis.com/token")
        #expect(google.authorizeExtras == ["access_type": "offline", "prompt": "consent"])
        #expect(google.sendsClientSecret)
        #expect(google.scopes.isEmpty, "each connector brings its own scopes")
    }

    @Test func eachConnectorAsksForItsOwnScopes() throws {
        let gmail = ["https://www.googleapis.com/auth/gmail.readonly", "https://www.googleapis.com/auth/gmail.compose", "openid", "email", "profile"]
        let provider = ConnectorProviders.google.scoped(gmail)
        let url = try #require(OAuthRequest.authorizeURL(provider, clientID: "123.apps.googleusercontent.com", redirect: "http://127.0.0.1:49152/callback", state: "s", challenge: "c"))
        let items = Dictionary((URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []).map { ($0.name, $0.value ?? "") }, uniquingKeysWith: { a, _ in a })
        #expect(items["scope"] == gmail.joined(separator: " "))
        #expect(items["response_type"] == "code")
        #expect(items["redirect_uri"] == "http://127.0.0.1:49152/callback")
        #expect(items["code_challenge_method"] == "S256")
        #expect(items["access_type"] == "offline" && items["prompt"] == "consent")
        #expect(ConnectorProviders.google.scoped([]) == ConnectorProviders.google)
    }

    @MainActor @Test func signsInWithTheConnectorsScopesAndTheSavedSecret() async throws {
        let calendar = connector("googlecalendar", scopes: ["https://www.googleapis.com/auth/calendar.events", "openid"])
        var provider = ConnectorProviders.google
        // Same entry, pointed at the fake token endpoint.
        provider.tokenURL = URL(string: "https://auth.example/token")
        let hub = FakeConnectorHub(ConnectorList(master: .init(enabled: true, source: "default"), connectors: [calendar]))
        let store = FakeTokenStore()
        store.save("fake-google-client-secret", ConnectorTokens.account("googlecalendar", "client_secret"))
        let transport = FakeTransport()
        let browser = FakeBrowser()
        transport.answer("/token", 200, ["access_token": "ya29.fake", "refresh_token": "1//fake", "expires_in": 3599])
        await hub.setIdentify("10987654321")
        let accounts = ConnectorAccounts(hub: hub, store: store, providers: ["google": provider], transport: transport, browser: browser)
        accounts.signIn(calendar)
        let end = Date().addingTimeInterval(10)
        while accounts.isBusy(calendar), Date() < end { try? await Task.sleep(for: .milliseconds(5)) }
        #expect(accounts.phase(calendar) == .idle)
        let opened = try #require(browser.opened.first)
        #expect(opened.absoluteString.hasPrefix("https://accounts.google.com/o/oauth2/v2/auth?"))
        let scope = URLComponents(url: opened, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "scope" }?.value
        #expect(scope == "https://www.googleapis.com/auth/calendar.events openid")
        let form = try #require(transport.sent.first?.form)
        #expect(form["client_secret"] == "fake-google-client-secret")
        #expect(form["code_verifier"]?.count == 64)
        #expect(store.token("googlecalendar.10987654321.refresh_token") == "1//fake")
    }
}
