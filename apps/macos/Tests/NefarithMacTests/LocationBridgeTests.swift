import Foundation
import Testing
@testable import NefarithMac

// Weather's location request rules and saved places (LocationBridge.swift): no CoreLocation, no
// prompt.

@Suite struct LocationBridgeTests {
    private let id = "6f1c2e7a-0b9e-4d5e-9a3b-2f4c1d0e8a77"

    @Test func readsOnlyLocationRequestsWithAnID() throws {
        let request = try #require(LocationRequest(json: ["id": id, "family": "location", "op": "current", "params": [:]]))
        #expect(request.id == id)
        #expect(LocationRequest(json: ["id": id, "family": "calendar", "op": "current"]) == nil)
        #expect(LocationRequest(json: ["id": id, "family": "location", "op": "track"]) == nil)
        #expect(LocationRequest(json: ["id": "nope", "family": "location", "op": "current"]) == nil)
        // A calendar request is never taken for a location one, and the other way round.
        #expect(CalendarRequest(json: ["id": id, "family": "location", "op": "current"]) == nil)
    }

    @Test func sendsTheFixRoundedToAboutAKilometre() throws {
        let reply = LocationReply.fix(id, latitude: 18.5196123, longitude: 73.8553456, accuracy: 64.6, age: 12.4)
        #expect(reply["id"] as? String == id)
        #expect(reply["ok"] as? Bool == true)
        let data = try #require(reply["data"] as? [String: Any])
        #expect(data["latitude"] as? Double == 18.52)
        #expect(data["longitude"] as? Double == 73.86)
        #expect(data["accuracyMeters"] as? Double == 65)
        #expect(data["ageSeconds"] as? Double == 12)
        #expect(LocationReply.rounded(-33.86785) == -33.87)
        // It encodes as the hub's reply body.
        let body = try JSONSerialization.data(withJSONObject: reply)
        let back = try #require(try JSONSerialization.jsonObject(with: body) as? [String: Any])
        #expect(Set(back.keys) == ["id", "ok", "data"])
    }

    @Test func saysNeedsAccessWithoutPromptingAndFailsPlainly() {
        let needs = LocationReply.needsAccess(id, .notAsked)
        #expect(needs["ok"] as? Bool == false)
        #expect(needs["status"] as? String == "needs_access")
        #expect(needs["error"] as? String == "Not set up. She uses your first saved place.")
        #expect(LocationReply.needsAccess(id, .servicesOff)["error"] as? String == "Location Services are off on this Mac. She uses your first saved place.")
        let failed = LocationReply.failed(id, String(repeating: "x", count: 500))
        #expect(failed["status"] as? String == "failed")
        #expect((failed["error"] as? String)?.count == 400)
        #expect(LocationAccess.allowed.granted)
        #expect(!LocationAccess.denied.granted && !LocationAccess.notAsked.granted && !LocationAccess.restricted.granted && !LocationAccess.servicesOff.granted)
    }

    @Test func reusesARecentCloseFixOnly() {
        #expect(LocationReply.usable(age: 60, accuracy: 100))
        #expect(!LocationReply.usable(age: 11 * 60, accuracy: 100))
        #expect(!LocationReply.usable(age: 60, accuracy: 20_000))
        #expect(!LocationReply.usable(age: 60, accuracy: -1))
    }

    @Test func readsAndWritesSavedPlacesLikeTheHub() {
        let places = WeatherPlace.parse("Home = Pune, India; Mumbai\nOffice = Hinjewadi, Pune ;; home = dup")
        #expect(places == [
            WeatherPlace(label: "Home", town: "Pune, India"),
            WeatherPlace(label: "Mumbai", town: "Mumbai"),
            WeatherPlace(label: "Office", town: "Hinjewadi, Pune"),
        ])
        #expect(WeatherPlace.format(places) == "Home = Pune, India; Mumbai; Office = Hinjewadi, Pune")
        #expect(WeatherPlace.parse("").isEmpty)
        let many = (1...12).map { "Town\($0)" }.joined(separator: ";")
        #expect(WeatherPlace.parse(many).count == WeatherPlace.maxCount)
    }

    @Test func makesAPlaceFromTheTwoFields() {
        #expect(WeatherPlace.make(label: " Home ", town: " Pune, India ") == WeatherPlace(label: "Home", town: "Pune, India"))
        #expect(WeatherPlace.make(label: "", town: "Kochi, India") == WeatherPlace(label: "Kochi", town: "Kochi, India"))
        #expect(WeatherPlace.make(label: "Home", town: "  ") == nil)
        #expect(WeatherPlace.make(label: "A=B", town: "Pune") == nil)
        #expect(WeatherPlace.make(label: "Home", town: "Pune; Mumbai") == nil)
    }

    @Test func groupsWeatherUnderDay() {
        #expect(ConnectorCategory("day") == .day)
        #expect(ConnectorCategory.day.title == "Day")
    }
}
