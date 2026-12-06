import Foundation

// Where this Mac is, for Weather: the rules only. The hub asks on the Mac app's event stream
// (`mac_request`, family `location`, op `current`; apps/hub/mac-requests.ts) and this app
// answers on `POST /api/mac/replies`. Reading the request, the access states and the reply live
// here, with no CoreLocation, so all of it is unit-tested. The CoreLocation side is
// MacLocation.swift. A request never shows the macOS prompt: only "Use My Location" on Weather's
// page does.

/// One request from the hub for where the Mac is.
struct LocationRequest: Sendable, Equatable {
    var id: String

    /// `{id, family: "location", op: "current"}`; nil for anything else.
    nonisolated init?(json: [String: Any]) {
        guard let id = json["id"] as? String, UUID(uuidString: id) != nil,
              json["family"] as? String == "location",
              json["op"] as? String == "current" else { return nil }
        self.id = id
    }
}

/// Location access as this app sees it (CoreLocation's authorization, in plain cases).
enum LocationAccess: String, Sendable {
    case notAsked, allowed, denied, restricted, servicesOff

    var granted: Bool { self == .allowed }

    /// What Weather's page says.
    var line: String {
        switch self {
        case .allowed: "Allowed. She uses where this Mac is."
        case .notAsked: "Not set up. She uses your first saved place."
        case .denied: "Location is off for Nefarith. She uses your first saved place."
        case .restricted: "Location is blocked on this Mac. She uses your first saved place."
        case .servicesOff: "Location Services are off on this Mac. She uses your first saved place."
        }
    }
}

/// The reply bodies, in the hub's shape (`{id, ok, data?, status?, error?}`).
enum LocationReply {
    /// Two decimals, about a kilometre: enough for a forecast, no closer than that leaves the Mac.
    nonisolated static func rounded(_ value: Double) -> Double { (value * 100).rounded() / 100 }

    nonisolated static func fix(_ id: String, latitude: Double, longitude: Double, accuracy: Double, age: TimeInterval) -> [String: Any] {
        ["id": id, "ok": true, "data": [
            "latitude": rounded(latitude),
            "longitude": rounded(longitude),
            "accuracyMeters": max(0, accuracy.rounded()),
            "ageSeconds": max(0, age.rounded()),
        ] as [String: Any]]
    }

    nonisolated static func needsAccess(_ id: String, _ access: LocationAccess) -> [String: Any] {
        ["id": id, "ok": false, "status": "needs_access", "error": String(access.line.prefix(400))]
    }

    nonisolated static func failed(_ id: String, _ message: String) -> [String: Any] {
        ["id": id, "ok": false, "status": "failed", "error": String(message.prefix(400))]
    }

    /// A fix is reused while it's this fresh and this close (metres): one ask, many forecasts.
    nonisolated static let reuseFor: TimeInterval = 10 * 60
    nonisolated static let goodEnough: Double = 5_000

    nonisolated static func usable(age: TimeInterval, accuracy: Double) -> Bool {
        age >= 0 && age <= reuseFor && accuracy >= 0 && accuracy <= goodEnough
    }
}

/// Weather's saved places, as one config value: "Home = Pune, India; Mumbai" (the hub's
/// `parsePlaces` reads the same text).
struct WeatherPlace: Equatable, Sendable, Identifiable {
    var label: String
    var town: String
    var id: String { label.lowercased() }

    /// The most places kept, as on the hub.
    nonisolated static let maxCount = 10

    nonisolated static func parse(_ raw: String) -> [WeatherPlace] {
        var out: [WeatherPlace] = []
        for entry in raw.split(whereSeparator: { $0 == ";" || $0 == "\n" }) {
            let text = entry.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !text.isEmpty else { continue }
            let parts = text.split(separator: "=", maxSplits: 1, omittingEmptySubsequences: false).map { $0.trimmingCharacters(in: .whitespaces) }
            let town = parts.count == 2 ? parts[1] : parts[0]
            let label = parts.count == 2 ? parts[0] : (town.split(separator: ",").first.map { $0.trimmingCharacters(in: .whitespaces) } ?? town)
            guard !town.isEmpty, !label.isEmpty, !out.contains(where: { $0.id == label.lowercased() }) else { continue }
            out.append(WeatherPlace(label: String(label.prefix(40)), town: String(town.prefix(100))))
            if out.count >= maxCount { break }
        }
        return out
    }

    nonisolated static func format(_ places: [WeatherPlace]) -> String {
        places.map { place in
            let first = place.town.split(separator: ",").first.map { $0.trimmingCharacters(in: .whitespaces) } ?? place.town
            return place.label == first ? place.town : "\(place.label) = \(place.town)"
        }.joined(separator: "; ")
    }

    /// A new place from the two fields: the label defaults to the town's first part. Nil when
    /// there's no town, or a "=" or ";" would break the list.
    nonisolated static func make(label: String, town: String) -> WeatherPlace? {
        let town = town.trimmingCharacters(in: .whitespacesAndNewlines)
        var label = label.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !town.isEmpty, !(town + label).contains(where: { "=;\n".contains($0) }) else { return nil }
        if label.isEmpty { label = town.split(separator: ",").first.map { $0.trimmingCharacters(in: .whitespaces) } ?? town }
        return WeatherPlace(label: String(label.prefix(40)), town: String(town.prefix(100)))
    }
}
