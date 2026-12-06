import Foundation

// Apple Calendar for the hub: the rules only. The hub asks on the Mac app's event stream
// (`mac_request`, family `calendar`; apps/hub/mac-requests.ts) and this app answers on
// `POST /api/mac/replies`. Reading the request, checking its params, naming events, matching
// calendars and building the reply live here, with no EventKit, so all of it is unit-tested. The
// EventKit side is AppleCalendar.swift.

/// What the hub can ask for.
enum CalendarOp: String, Sendable, CaseIterable {
    case status, agenda, search, free, get, add, edit, delete
}

/// Why a request didn't work, with the status the hub knows (`MAC_REPLY_STATUSES`).
struct CalendarFailure: Error, Equatable, Sendable {
    enum Status: String, Sendable { case needsAccess = "needs_access", notFound = "not_found", ambiguous, invalid, failed }
    var status: Status
    var message: String

    static let needsAccess = CalendarFailure(status: .needsAccess, message: "Calendar access isn't allowed on this Mac yet.")
    static func invalid(_ message: String) -> CalendarFailure { .init(status: .invalid, message: message) }
    static func notFound(_ message: String) -> CalendarFailure { .init(status: .notFound, message: message) }
}

/// One request from the hub.
struct CalendarRequest: Sendable, Equatable {
    var id: String
    var op: CalendarOp
    /// The params as JSON text: [String: Any] isn't Sendable.
    var paramsJSON: Data

    /// `{id, family: "calendar", op, params}`; nil for anything else (another family, no id).
    nonisolated init?(json: [String: Any]) {
        guard let id = json["id"] as? String, UUID(uuidString: id) != nil,
              json["family"] as? String == "calendar",
              let op = (json["op"] as? String).flatMap(CalendarOp.init(rawValue:)) else { return nil }
        self.id = id
        self.op = op
        let params = json["params"] as? [String: Any] ?? [:]
        paramsJSON = (try? JSONSerialization.data(withJSONObject: params)) ?? Data("{}".utf8)
    }

    nonisolated var params: [String: Any] {
        (try? JSONSerialization.jsonObject(with: paramsJSON)) as? [String: Any] ?? [:]
    }
}

/// Reading the times and names the hub sends.
enum CalendarParams {
    /// The hub sends instants as ISO 8601 in UTC ("2026-12-09T04:30:00.000Z").
    nonisolated static func date(_ value: Any?) -> Date? {
        guard let text = value as? String, !text.isEmpty else { return nil }
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return fractional.date(from: text) ?? ISO8601DateFormatter().date(from: text)
    }

    /// "2026-12-09" as that day's midnight on this Mac's clock.
    nonisolated static func day(_ value: Any?, calendar: Calendar = .current) -> Date? {
        guard let text = value as? String else { return nil }
        let parts = text.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3, text.count == 10 else { return nil }
        var components = DateComponents()
        components.year = parts[0]; components.month = parts[1]; components.day = parts[2]
        guard let date = calendar.date(from: components), calendar.component(.day, from: date) == parts[2] else { return nil }
        return calendar.startOfDay(for: date)
    }

    nonisolated static func text(_ value: Any?, max: Int) -> String? {
        guard let raw = value as? String else { return nil }
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : String(trimmed.prefix(max))
    }

    /// A range to read: `from` before `to`, at most 400 days.
    nonisolated static func range(_ params: [String: Any]) throws(CalendarFailure) -> (from: Date, to: Date) {
        guard let from = date(params["from"]), let to = date(params["to"]) else { throw .invalid("The range needs a start and an end.") }
        guard to > from else { throw .invalid("The range ends before it starts.") }
        guard to.timeIntervalSince(from) <= 400 * 86_400 else { throw .invalid("Ask about 400 days or fewer at a time.") }
        return (from, to)
    }
}

/// A new event, checked.
struct EventDraft: Equatable, Sendable {
    var title: String
    var start: Date
    var end: Date
    var allDay: Bool
    var calendar: String?
    var location: String?
    var notes: String?

    nonisolated static func parse(_ params: [String: Any], calendar: Calendar = .current) throws(CalendarFailure) -> EventDraft {
        guard let title = CalendarParams.text(params["title"], max: 200) else { throw .invalid("The event needs a title.") }
        let allDay = params["allDay"] as? Bool ?? false
        let span = try EventSpan.parse(params, allDay: allDay, calendar: calendar)
        return EventDraft(
            title: title, start: span.start, end: span.end, allDay: allDay,
            calendar: CalendarParams.text(params["calendar"], max: 100),
            location: CalendarParams.text(params["location"], max: 300),
            notes: CalendarParams.text(params["notes"], max: 2000))
    }
}

/// Start and end as EventKit wants them. All-day: the first day's midnight, and the last day's
/// (EventKit's own all-day events end on their last day, not the day after).
struct EventSpan: Equatable, Sendable {
    var start: Date
    var end: Date

    nonisolated static func parse(_ params: [String: Any], allDay: Bool, calendar: Calendar = .current) throws(CalendarFailure) -> EventSpan {
        if allDay {
            guard let first = CalendarParams.day(params["startDate"], calendar: calendar) ?? CalendarParams.date(params["start"]).map(calendar.startOfDay(for:)) else {
                throw .invalid("An all-day event needs its day.")
            }
            // The hub's endDate is the day after the last one.
            var last = first
            if let after = CalendarParams.day(params["endDate"], calendar: calendar), let day = calendar.date(byAdding: .day, value: -1, to: after) { last = max(first, day) }
            return EventSpan(start: first, end: last)
        }
        guard let start = CalendarParams.date(params["start"]) else { throw .invalid("The event needs a start time.") }
        let end = CalendarParams.date(params["end"]) ?? start.addingTimeInterval(3600)
        guard end > start else { throw .invalid("It ends before it starts.") }
        return EventSpan(start: start, end: end)
    }
}

/// What an edit changes, checked. Nil fields stay as they are.
struct EventChange: Equatable, Sendable {
    var id: EventID
    /// Its title as she found it: the change stops if it's another event now.
    var name: String?
    var series: Bool
    var title: String?
    var location: String?
    var notes: String?
    var allDay: Bool?
    var start: Date?
    var end: Date?
    /// The day after an all-day event's new last day.
    var endDate: Date?

    nonisolated var changesTime: Bool { start != nil || end != nil || allDay != nil || endDate != nil }

    nonisolated static func parse(_ params: [String: Any], calendar: Calendar = .current) throws(CalendarFailure) -> EventChange {
        guard let id = (params["id"] as? String).flatMap(EventID.init(raw:)) else { throw .invalid("Which event? Its id didn't come through.") }
        let allDay = params["allDay"] as? Bool
        var change = EventChange(
            id: id, name: CalendarParams.text(params["name"], max: 200), series: params["series"] as? Bool ?? false,
            title: CalendarParams.text(params["title"], max: 200),
            location: (params["location"] as? String).map { String($0.trimmingCharacters(in: .whitespacesAndNewlines).prefix(300)) },
            notes: (params["notes"] as? String).map { String($0.trimmingCharacters(in: .whitespacesAndNewlines).prefix(2000)) },
            allDay: allDay)
        if params["start"] != nil || params["startDate"] != nil {
            let span = try EventSpan.parse(params, allDay: allDay ?? false, calendar: calendar)
            change.start = span.start
            change.end = span.end
        } else {
            change.end = CalendarParams.date(params["end"])
            change.endDate = CalendarParams.day(params["endDate"], calendar: calendar)
        }
        let changesSomething = change.title != nil || change.location != nil || change.notes != nil || change.changesTime
        guard changesSomething else { throw .invalid("Say what to change.") }
        return change
    }
}

/// An event's id for the hub: its EventKit identifier and which occurrence (start, in seconds),
/// "<identifier>|<seconds>". Repeats share an identifier; the start picks the one.
struct EventID: Equatable, Sendable {
    var identifier: String
    var occurrence: Date?

    nonisolated init(identifier: String, occurrence: Date?) {
        self.identifier = identifier
        self.occurrence = occurrence
    }

    nonisolated init?(raw: String) {
        let text = raw.trimmingCharacters(in: .whitespaces)
        guard !text.isEmpty, text.count <= 400 else { return nil }
        if let bar = text.lastIndex(of: "|"), let seconds = Double(text[text.index(after: bar)...]) {
            identifier = String(text[..<bar])
            occurrence = Date(timeIntervalSince1970: seconds)
        } else {
            identifier = text
            occurrence = nil
        }
        guard !identifier.isEmpty else { return nil }
    }

    nonisolated var raw: String {
        guard let occurrence else { return identifier }
        return "\(identifier)|\(Int(occurrence.timeIntervalSince1970.rounded()))"
    }
}

/// Finding the event an id names, without EventKit (AppleCalendar passes its lookups in).
enum EventLookup {
    /// How far either side of the occurrence's start to look for it.
    nonisolated static let slack: TimeInterval = 86_400

    /// With an occurrence: the one with this identifier nearest that start, within a day either
    /// side, or `notFound`. Never the series' first occurrence, which `byIdentifier` would give
    /// for a repeat (and then an edit or delete would land on the wrong day). Without one: the
    /// event by its identifier.
    nonisolated static func resolve<Event>(
        _ id: EventID,
        near: (_ from: Date, _ to: Date) -> [Event],
        byIdentifier: () -> Event?,
        identifier: (Event) -> String?,
        start: (Event) -> Date
    ) throws(CalendarFailure) -> Event {
        if let at = id.occurrence {
            let same = near(at.addingTimeInterval(-slack), at.addingTimeInterval(slack)).filter { identifier($0) == id.identifier }
            if let exact = same.min(by: { abs(start($0).timeIntervalSince(at)) < abs(start($1).timeIntervalSince(at)) }) { return exact }
        } else if let event = byIdentifier() {
            return event
        }
        throw .notFound("That event wasn't found. Look it up again with agenda or search.")
    }
}

/// Reading a long range a month at a time, so one request never asks EventKit for months of
/// events at once, and stopping once there are as many as the reply sends.
enum CalendarWindows {
    nonisolated static let days = 31

    /// `from`…`to` cut into back-to-back windows of at most `days` days.
    nonisolated static func split(from: Date, to: Date, days: Int = days) -> [(from: Date, to: Date)] {
        var out: [(from: Date, to: Date)] = []
        var start = from
        let step = TimeInterval(max(1, days)) * 86_400
        while start < to {
            let end = min(to, start.addingTimeInterval(step))
            out.append((start, end))
            start = end
        }
        return out
    }

    /// Fetches window by window in time order, keeps what `keep` takes (each event once: one that
    /// spans a boundary comes back in both windows), and stops once `cap` are kept. The earliest
    /// `cap` events are the ones the reply would send anyway.
    nonisolated static func collect(
        from: Date, to: Date, days: Int = days, cap: Int = CalendarReply.cap,
        fetch: (_ from: Date, _ to: Date) throws -> [CalendarItem],
        keep: (CalendarItem) -> Bool = { _ in true }
    ) rethrows -> [CalendarItem] {
        var seen = Set<String>()
        var out: [CalendarItem] = []
        for window in split(from: from, to: to, days: days) {
            for item in try fetch(window.from, window.to).sorted(by: { $0.start < $1.start }) where keep(item) {
                guard seen.insert(item.id.raw).inserted else { continue }
                out.append(item)
            }
            if out.count >= cap { break }
        }
        return out
    }
}

/// One event as plain values: what EventKit gave, ready to send.
struct CalendarItem: Equatable, Sendable {
    var identifier: String
    var title: String
    var start: Date
    var end: Date
    var allDay: Bool
    var calendar: String
    /// The account: "iCloud", "Exchange", a Google address.
    var source: String
    var location: String?
    var notes: String?
    var recurring: Bool
    /// Marked free, or declined: not busy.
    var free: Bool

    nonisolated var id: EventID { EventID(identifier: identifier, occurrence: start) }

    /// The reply's shape (`MacEvent` in apps/hub/connectors/builtin/applecalendar.ts). `full` (the `get` op):
    /// the notes too (always the key, "" when none) and the whole place, so the hub can put a deleted event
    /// back as it was ("undo").
    nonisolated func json(calendar cal: Calendar = .current, full: Bool = false) -> [String: Any] {
        var out: [String: Any] = [
            "id": id.raw, "title": String(title.prefix(200)),
            "start": Self.iso(start), "end": Self.iso(end),
            "calendar": String(calendar.prefix(100)), "source": String(source.prefix(100)),
        ]
        if allDay {
            out["allDay"] = true
            let first = cal.startOfDay(for: start)
            // EventKit ends an all-day event on its last day (often 23:59:59); the hub wants the day after.
            let lastDay = cal.startOfDay(for: end > first ? end.addingTimeInterval(-1) : first)
            let after = cal.date(byAdding: .day, value: 1, to: max(first, lastDay)) ?? first
            out["startDate"] = Self.day(first, cal)
            out["endDate"] = Self.day(after, cal)
            out["end"] = Self.iso(after)
        }
        if let location, !location.isEmpty { out["location"] = String(location.prefix(full ? 300 : 150)) }
        if full { out["notes"] = String((notes ?? "").prefix(2000)) }
        if recurring { out["recurring"] = true }
        if free { out["free"] = true }
        return out
    }

    nonisolated func matches(_ query: String) -> Bool {
        let words = query.lowercased().split(whereSeparator: \.isWhitespace)
        let haystack = [title, location ?? "", notes ?? ""].joined(separator: " ").lowercased()
        return !words.isEmpty && words.allSatisfy { haystack.contains($0) }
    }

    nonisolated static func iso(_ date: Date) -> String {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime]
        f.timeZone = TimeZone(identifier: "UTC")
        return f.string(from: date)
    }

    nonisolated static func day(_ date: Date, _ cal: Calendar) -> String {
        let c = cal.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0)
    }
}

/// A calendar as plain values, to choose where an event goes.
struct CalendarChoice: Equatable, Sendable {
    var identifier: String
    var title: String
    var source: String
    var writable: Bool

    /// "Work", or "Work (iCloud)" to say which account.
    nonisolated static func pick(_ wanted: String, from calendars: [CalendarChoice]) throws(CalendarFailure) -> CalendarChoice {
        let key = norm(wanted)
        let writable = calendars.filter(\.writable)
        var found = writable.filter { norm($0.title) == key || norm("\($0.title) (\($0.source))") == key || $0.identifier == wanted }
        if found.isEmpty, let open = wanted.lastIndex(of: "("), wanted.hasSuffix(")") {
            // "Work (iCloud)" written with other spacing.
            let title = norm(String(wanted[..<open]))
            let source = norm(String(wanted[wanted.index(after: open)..<wanted.index(before: wanted.endIndex)]))
            found = writable.filter { norm($0.title) == title && norm($0.source) == source }
        }
        if found.count == 1 { return found[0] }
        if found.isEmpty {
            let names = Array(Set(writable.map(\.title))).sorted().joined(separator: ", ")
            throw .notFound("There's no calendar called “\(wanted)” that can be added to. Calendars: \(names.isEmpty ? "none" : names).")
        }
        let sources = found.map(\.source).joined(separator: ", ")
        throw CalendarFailure(status: .ambiguous, message: "More than one calendar is called “\(wanted)” (\(sources)). Ask which one, like “\(found[0].title) (\(found[0].source))”.")
    }

    nonisolated static func norm(_ text: String) -> String {
        text.lowercased().split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }
}

enum CalendarNames {
    /// She named the event and it's another one now: stop before changing anything.
    nonisolated static func check(_ expected: String?, actual: String) throws(CalendarFailure) {
        guard let expected, !expected.isEmpty else { return }
        if CalendarChoice.norm(expected) != CalendarChoice.norm(actual) {
            throw .invalid("That event is called “\(actual.isEmpty ? "(no title)" : actual)”, not “\(expected)”. Nothing changed; look it up again.")
        }
    }
}

/// The body for `POST /api/mac/replies`.
enum CalendarReply {
    nonisolated static func ok(_ id: String, _ data: [String: Any]) -> [String: Any] { ["id": id, "ok": true, "data": data] }

    nonisolated static func failed(_ id: String, _ failure: CalendarFailure) -> [String: Any] {
        ["id": id, "ok": false, "status": failure.status.rawValue, "error": String(failure.message.prefix(400))]
    }

    /// The most events a read sends back.
    nonisolated static let cap = 200

    /// The events a read sends back: in time order, at most `cap`.
    nonisolated static func events(_ items: [CalendarItem], calendar: Calendar = .current) -> [String: Any] {
        ["events": items.sorted { $0.start < $1.start }.prefix(cap).map { $0.json(calendar: calendar) }]
    }
}

/// Calendar access as this app sees it (EventKit's authorization status, in plain cases).
enum CalendarAccess: String, Sendable {
    case notAsked, full, writeOnly, denied, restricted

    var granted: Bool { self == .full }

    /// What the connector's page says.
    var line: String {
        switch self {
        case .full: "Allowed"
        case .notAsked: "Needs Calendar access"
        case .writeOnly: "Needs full Calendar access"
        case .denied: "Calendar access is off"
        case .restricted: "Calendar access is blocked on this Mac"
        }
    }

    /// For the hub's `status` op.
    var wire: String {
        switch self {
        case .full: "full"
        case .writeOnly: "write_only"
        case .denied, .restricted: "denied"
        case .notAsked: "none"
        }
    }
}
