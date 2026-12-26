import Foundation

// When this copy of the app stops opening, and what the phone says before it does. Foundation
// only, so `bun run test:native` compiles this file with its tests (Modules/Talk/tests/expiry).
// AppExpiry.swift reads the file and schedules the alerts; docs/apps/NOTIFICATIONS.md says why.

enum ExpiryProfile {
    private struct Profile: Decodable { let ExpirationDate: Date }

    /// `ExpirationDate` from an embedded.mobileprovision: a signed (CMS) file with a plist inside,
    /// in the clear. nil for anything else.
    static func expirationDate(in data: Data) -> Date? {
        guard let start = data.range(of: Data("<?xml".utf8)),
              let end = data.range(of: Data("</plist>".utf8), in: start.lowerBound..<data.endIndex),
              let profile = try? PropertyListDecoder().decode(Profile.self, from: data.subdata(in: start.lowerBound..<end.upperBound))
        else { return nil }
        return profile.ExpirationDate
    }
}

struct ExpiryAlert: Equatable {
    let id: String
    let at: Date
    let text: String
}

enum ExpiryPlan {
    static let prefix = "expiry."
    static let ids = [prefix + "day", prefix + "hours"]

    /// A day before and 3 hours before, leaving out what has passed. Each says today or tomorrow
    /// as of when it shows.
    static func alerts(expiry: Date, now: Date, calendar: Calendar = .current) -> [ExpiryAlert] {
        zip(ids, [24.0, 3.0]).compactMap { id, hours in
            let at = expiry.addingTimeInterval(-hours * 3600)
            guard at > now else { return nil }
            let day = calendar.isDate(at, inSameDayAs: expiry) ? "today" : "tomorrow"
            let time = calendar.dateComponents([.hour, .minute], from: expiry)
            let clock = String(format: "%02d:%02d", time.hour ?? 0, time.minute ?? 0)
            return ExpiryAlert(id: id, at: at, text: "Nefarith stops opening \(day) at \(clock). Install it again from your Mac.")
        }
    }
}
