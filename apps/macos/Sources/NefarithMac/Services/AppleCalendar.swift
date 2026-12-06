import EventKit
import Foundation
import Observation

/// Apple Calendar through EventKit: every calendar in the Calendar app (iCloud, Exchange, Google
/// and others added in Internet Accounts). Answers the hub's `calendar` requests (CalendarBridge
/// rules) and asks for access only when the owner presses "Allow Calendar Access" on the
/// connector's page (`requestFullAccessToEvents`, macOS 14+; Info.plist has
/// `NSCalendarsFullAccessUsageDescription`). The app isn't sandboxed, so no calendars
/// entitlement is needed.
@MainActor
@Observable
final class AppleCalendar {
    private(set) var access: CalendarAccess = AppleCalendar.currentAccess()
    private(set) var asking = false
    /// Made on first use: tests and the screenshot renders never open the event store.
    @ObservationIgnored private var opened: EKEventStore?
    private var store: EKEventStore {
        if let opened { return opened }
        let made = EKEventStore()
        opened = made
        return made
    }
    @ObservationIgnored private var watcher: NSObjectProtocol?

    init() {
        // Access changed in System Settings, or calendars changed: read the status again.
        watcher = NotificationCenter.default.addObserver(forName: .EKEventStoreChanged, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.refreshAccess() }
        }
    }

    nonisolated static func currentAccess() -> CalendarAccess {
        switch EKEventStore.authorizationStatus(for: .event) {
        case .fullAccess: .full
        case .writeOnly: .writeOnly
        case .denied: .denied
        case .restricted: .restricted
        case .notDetermined: .notAsked
        @unknown default: .denied
        }
    }

    func refreshAccess() {
        let now = Self.currentAccess()
        if now != access { access = now }
    }

    /// Shows macOS's own prompt (the owner answers it). Once asked, macOS doesn't ask again:
    /// a "no" is changed in System Settings › Privacy & Security › Calendars.
    func requestAccess() async {
        guard !asking else { return }
        asking = true
        defer { asking = false }
        do {
            _ = try await store.requestFullAccessToEvents()
        } catch {
            NativeTalk.log("calendar: access request failed")
        }
        // A fresh store sees the new permission.
        opened = nil
        refreshAccess()
    }

    /// System Settings › Privacy & Security › Calendars, for a "no" given before.
    static let privacySettings = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Calendars")

    // MARK: Requests from the hub

    /// Runs one request and posts the reply. Never throws: a failure is the reply.
    func handle(_ request: CalendarRequest) async {
        let reply: [String: Any]
        do {
            reply = CalendarReply.ok(request.id, try run(request.op, request.params))
        } catch let failure as CalendarFailure {
            reply = CalendarReply.failed(request.id, failure)
        } catch {
            reply = CalendarReply.failed(request.id, CalendarFailure(status: .failed, message: "Calendar couldn't do that: \(error.localizedDescription)"))
        }
        guard let body = try? JSONSerialization.data(withJSONObject: reply) else { return }
        await Self.post(body)
    }

    private func run(_ op: CalendarOp, _ params: [String: Any]) throws -> [String: Any] {
        refreshAccess()
        if op == .status {
            return ["access": access.wire, "calendars": access.granted ? store.calendars(for: .event).count : 0]
        }
        guard access.granted else { throw CalendarFailure.needsAccess }
        switch op {
        case .status:
            return [:]
        case .agenda, .free:
            let range = try CalendarParams.range(params)
            return CalendarReply.events(items(from: range.from, to: range.to))
        case .search:
            let range = try CalendarParams.range(params)
            guard let query = CalendarParams.text(params["query"], max: 100) else { throw CalendarFailure.invalid("Search for what?") }
            return CalendarReply.events(items(from: range.from, to: range.to).filter { $0.matches(query) })
        case .add:
            return try add(EventDraft.parse(params))
        case .edit:
            return try edit(EventChange.parse(params))
        case .delete:
            guard let id = (params["id"] as? String).flatMap(EventID.init(raw:)) else { throw CalendarFailure.invalid("Which event? Its id didn't come through.") }
            return try delete(id, name: CalendarParams.text(params["name"], max: 200), series: params["series"] as? Bool ?? false)
        }
    }

    private func items(from: Date, to: Date) -> [CalendarItem] {
        let predicate = store.predicateForEvents(withStart: from, end: to, calendars: nil)
        return store.events(matching: predicate).map(Self.item)
    }

    private func add(_ draft: EventDraft) throws -> [String: Any] {
        let calendar: EKCalendar
        if let wanted = draft.calendar {
            let choice = try CalendarChoice.pick(wanted, from: choices())
            guard let found = store.calendar(withIdentifier: choice.identifier) else { throw CalendarFailure.notFound("That calendar is gone.") }
            calendar = found
        } else {
            guard let fallback = store.defaultCalendarForNewEvents, fallback.allowsContentModifications else {
                throw CalendarFailure.notFound("There's no default calendar to add to. Say which calendar.")
            }
            calendar = fallback
        }
        let event = EKEvent(eventStore: store)
        event.calendar = calendar
        event.title = draft.title
        event.isAllDay = draft.allDay
        event.startDate = draft.start
        event.endDate = draft.end
        event.location = draft.location
        event.notes = draft.notes
        try store.save(event, span: .thisEvent, commit: true)
        return ["event": Self.item(event).json()]
    }

    private func edit(_ change: EventChange) throws -> [String: Any] {
        let found = try find(change.id)
        try CalendarNames.check(change.name, actual: found.title ?? "")
        // Every repeat: a new title, place or notes go on the series from its first occurrence;
        // a new time goes on this occurrence and the ones after it.
        let event = change.series && !change.changesTime ? series(of: found) : found
        guard event.calendar?.allowsContentModifications ?? false else { throw CalendarFailure.invalid("“\(event.calendar?.title ?? "That calendar")” is read-only, so it can't be changed.") }
        if let title = change.title { event.title = title }
        if let location = change.location { event.location = location.isEmpty ? nil : location }
        if let notes = change.notes { event.notes = notes.isEmpty ? nil : notes }
        if let allDay = change.allDay { event.isAllDay = allDay }
        if let start = change.start {
            event.startDate = start
            event.endDate = change.end ?? start.addingTimeInterval(3600)
        } else if let after = change.endDate, event.isAllDay {
            event.endDate = max(event.startDate, Calendar.current.date(byAdding: .day, value: -1, to: after) ?? after)
        } else if let end = change.end {
            guard end > event.startDate else { throw CalendarFailure.invalid("It would end before it starts.") }
            event.endDate = end
        }
        let every = change.series && event.hasRecurrenceRules
        try store.save(event, span: every ? .futureEvents : .thisEvent, commit: true)
        return ["event": Self.item(event).json(), "every": every]
    }

    private func delete(_ id: EventID, name: String?, series all: Bool) throws -> [String: Any] {
        let found = try find(id)
        try CalendarNames.check(name, actual: found.title ?? "")
        let event = all ? series(of: found) : found
        let series = all
        guard event.calendar?.allowsContentModifications ?? false else { throw CalendarFailure.invalid("“\(event.calendar?.title ?? "That calendar")” is read-only, so nothing can be deleted there.") }
        let gone = Self.item(event).json()
        let every = series && event.hasRecurrenceRules
        try store.remove(event, span: every ? .futureEvents : .thisEvent, commit: true)
        return ["event": gone, "every": every]
    }

    /// The occurrence the id names: repeats share an identifier, so the start picks the day.
    private func find(_ id: EventID) throws -> EKEvent {
        if let at = id.occurrence {
            let predicate = store.predicateForEvents(withStart: at.addingTimeInterval(-86_400), end: at.addingTimeInterval(86_400), calendars: nil)
            let same = store.events(matching: predicate).filter { $0.eventIdentifier == id.identifier }
            if let exact = same.min(by: { abs($0.startDate.timeIntervalSince(at)) < abs($1.startDate.timeIntervalSince(at)) }) { return exact }
        }
        if let event = store.event(withIdentifier: id.identifier) { return event }
        throw CalendarFailure.notFound("That event wasn't found. Look it up again with agenda or search.")
    }

    /// A repeating event's first occurrence (EventKit's `event(withIdentifier:)` gives that one).
    private func series(of event: EKEvent) -> EKEvent {
        guard event.hasRecurrenceRules, let id = event.eventIdentifier, let first = store.event(withIdentifier: id) else { return event }
        return first
    }

    private func choices() -> [CalendarChoice] {
        store.calendars(for: .event).map {
            CalendarChoice(identifier: $0.calendarIdentifier, title: $0.title, source: $0.source?.title ?? "", writable: $0.allowsContentModifications)
        }
    }

    nonisolated private static func item(_ event: EKEvent) -> CalendarItem {
        let declined = event.attendees?.contains { $0.isCurrentUser && $0.participantStatus == .declined } ?? false
        return CalendarItem(
            identifier: event.eventIdentifier ?? event.calendarItemIdentifier,
            title: event.title ?? "",
            start: event.startDate,
            end: event.endDate ?? event.startDate,
            allDay: event.isAllDay,
            calendar: event.calendar?.title ?? "",
            source: event.calendar?.source?.title ?? "",
            location: event.location,
            notes: event.notes,
            recurring: event.hasRecurrenceRules,
            free: event.availability == .free || declined)
    }

    /// `POST /api/mac/replies` as the Mac app (no Origin). The hub drops late replies.
    nonisolated private static func post(_ body: Data) async {
        var request = URLRequest(url: Services.hubURL.appending(path: "api/mac/replies"), timeoutInterval: 4)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("macos", forHTTPHeaderField: "x-nef-client")
        request.httpBody = body
        _ = try? await URLSession.shared.data(for: request)
    }
}
