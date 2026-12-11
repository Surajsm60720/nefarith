import Foundation

/// Which reminders the iPhone keeps as its own local notifications, worked out from the hub's
/// list (`GET /api/reminders`) and what's already scheduled. Pure, so it's tested; the phone's
/// `ReminderAlerts` applies it with UNUserNotificationCenter.
///
/// Rules:
/// - Every reminder still waiting (`pending`) and due in the future gets a notification at its
///   time, the soonest `limit` of them (iOS keeps at most 64 per app).
/// - It rings (sound, banner) when this phone plays her voice, as far as the phone last heard
///   (`ring`); otherwise it lands quietly in Notification Center, since the Mac says it.
/// - A notification already scheduled for the same going-off, words and ring stays as it is
///   (and for the hub's same time: a Snooze tapped on the phone rings at its own time, carrying the
///   hub's `hubDueAt` until the hub has it too).
/// - One with a Done or Snooze still on its way to the hub (`holding`) is left alone.
/// - Ones delivered earlier are cleared once their going-off is over: done, cancelled, or given
///   another time (a snooze); one that went off and still waits stays.
public enum ReminderSchedule {
    public static let limit = 60
    public static let prefix = "reminder."

    public struct Item: Equatable, Sendable {
        public var id: Int
        public var text: String
        /// ISO, exactly as the hub sent it; sent back with Done and Snooze.
        public var dueAt: String
        public var status: String
        public var agentId: String?
        public var threadId: String?

        public init(id: Int, text: String, dueAt: String, status: String, agentId: String? = nil, threadId: String? = nil) {
            self.id = id
            self.text = text
            self.dueAt = dueAt
            self.status = status
            self.agentId = agentId
            self.threadId = threadId
        }

        public var due: Date? { ReminderSchedule.date(dueAt) }
        public var identifier: String { ReminderSchedule.identifier(id) }

        /// From one entry of `GET /api/reminders`.
        public init?(json: [String: Any]) {
            guard let id = json["id"] as? Int, let dueAt = json["dueAt"] as? String, let status = json["status"] as? String else { return nil }
            self.init(id: id, text: json["text"] as? String ?? "", dueAt: dueAt, status: status,
                      agentId: json["agentId"] as? String, threadId: json["threadId"] as? String)
        }
    }

    /// A notification already scheduled or delivered, as read back from its userInfo.
    public struct Scheduled: Equatable, Sendable {
        public var identifier: String
        public var id: Int
        /// When it rings.
        public var dueAt: String
        public var text: String
        public var ring: Bool
        /// The reminder's time on the hub when this was scheduled: the same as `dueAt`, except for
        /// a Snooze tapped here (it rings at its own time before the hub knows). Done and Snooze send it.
        public var hubDueAt: String

        public init(identifier: String, id: Int, dueAt: String, text: String, ring: Bool, hubDueAt: String? = nil) {
            self.identifier = identifier
            self.id = id
            self.dueAt = dueAt
            self.text = text
            self.ring = ring
            self.hubDueAt = hubDueAt ?? dueAt
        }

        public init?(identifier: String, userInfo: [AnyHashable: Any]) {
            guard identifier.hasPrefix(ReminderSchedule.prefix), let id = userInfo["id"] as? Int, let dueAt = userInfo["dueAt"] as? String else { return nil }
            self.init(identifier: identifier, id: id, dueAt: dueAt, text: userInfo["text"] as? String ?? "", ring: userInfo["ring"] as? Bool ?? true,
                      hubDueAt: userInfo["hubDueAt"] as? String)
        }
    }

    /// One going-off of a reminder, `id@ms`: said out loud or rung here, so it isn't said again.
    public static func goingOff(_ id: Int, _ dueAt: String) -> String {
        "\(id)@\(date(dueAt).map { Int(($0.timeIntervalSince1970 * 1000).rounded()) }.map(String.init) ?? dueAt)"
    }

    public struct Plan: Equatable, Sendable {
        /// Schedule these (replacing any with the same identifier).
        public var add: [Item] = []
        /// Pending requests to drop.
        public var remove: [String] = []
        /// Delivered ones to clear from Notification Center.
        public var clearDelivered: [String] = []
        /// What the phone will ring for, reported to the hub (`PUT /api/speaker/alerts`).
        public var covered: [Item] = []
    }

    public static func identifier(_ id: Int) -> String { "\(prefix)\(id)" }

    public static func date(_ iso: String) -> Date? {
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return fractional.date(from: iso) ?? ISO8601DateFormatter().date(from: iso)
    }

    static func sameTime(_ a: String, _ b: String) -> Bool {
        guard let x = date(a), let y = date(b) else { return a == b }
        return abs(x.timeIntervalSince(y)) < 0.001
    }

    /// `reminders`: the hub's pending and recent lists together. `pending` / `delivered`: what
    /// iOS holds now.
    /// `holding`: reminders with a Done or Snooze tapped here still on its way to the hub.
    public static func plan(reminders: [Item], pending: [Scheduled], delivered: [Scheduled], ring: Bool, now: Date,
                            holding: Set<Int> = [], limit: Int = limit) -> Plan {
        var plan = Plan()
        let wanted = reminders
            .filter { $0.status == "pending" && ($0.due.map { $0 > now } ?? false) && !holding.contains($0.id) }
            .sorted { ($0.due ?? .distantFuture) < ($1.due ?? .distantFuture) }
            .prefix(limit)
        let wantedIds = Set(wanted.map(\.identifier))
        let byIdentifier = Dictionary(pending.map { ($0.identifier, $0) }, uniquingKeysWith: { a, _ in a })
        for item in wanted {
            if let have = byIdentifier[item.identifier], sameTime(have.dueAt, item.dueAt), sameTime(have.hubDueAt, item.dueAt),
               have.text == item.text, have.ring == ring { continue }
            plan.add.append(item)
        }
        plan.remove = pending.filter { !wantedIds.contains($0.identifier) && !holding.contains($0.id) }.map(\.identifier).sorted()
        plan.covered = Array(wanted)
        // Delivered: keep only a going-off that still waits (same time, not done or cancelled).
        let byId = Dictionary(reminders.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        // (Pending at the same time: the phone rang a moment before the hub fired it.)
        plan.clearDelivered = delivered.filter { shown in
            if holding.contains(shown.id) { return false }
            guard let current = byId[shown.id], current.status == "fired" || current.status == "pending" else { return true }
            return !sameTime(current.dueAt, shown.dueAt)
        }.map(\.identifier)
        return plan
    }
}

/// Done and Snooze taps from a notification. Each is kept first, then sent, and dropped once the
/// hub took it or refused it for good, so one tapped offline (or with the app killed mid-send) isn't lost.
public struct PendingReminderAction: Codable, Equatable, Sendable {
    public enum Kind: String, Codable, Sendable { case done, snooze }
    /// This tap (two taps on one reminder are both kept).
    public var uid: String
    public var id: Int
    public var kind: Kind
    /// The reminder's time on the hub as the notification knew it (the hub refuses it once that changed).
    public var dueAt: String
    /// Snooze: the time it rings again, already scheduled here. The hub skips one that has passed.
    public var until: String?
    /// When it was tapped; one older than a day is dropped.
    public var at: Date

    public init(id: Int, kind: Kind, dueAt: String, until: String? = nil, at: Date, uid: String = UUID().uuidString) {
        self.uid = uid
        self.id = id
        self.kind = kind
        self.dueAt = dueAt
        self.until = until
        self.at = at
    }

    /// The hub route and body.
    public var path: String { "/api/reminders/\(id)/\(kind.rawValue)" }
    public var body: [String: Any] {
        var body: [String: Any] = ["dueAt": dueAt]
        if kind == .snooze, let until { body["until"] = until }
        return body
    }

    /// After a hub answer: keep it for later only when the hub couldn't be reached or failed, or
    /// the lock is on (423: sent again once unlocked, within the day a tap is kept).
    /// A refusal (stale, not found) means the reminder moved on: drop it.
    public static func keep(afterStatus status: Int) -> Bool {
        status == 0 || status == 423 || status >= 500
    }
}

/// The taps waiting for the hub, in the order they were made.
public enum ReminderActionQueue {
    public enum Outcome: Sendable { case applied, skipped, refused, failed }

    /// From the hub's answer to one (`skipped` in a 200 body: a Snooze whose time had passed).
    public static func outcome(status: Int, skipped: Bool) -> Outcome {
        if PendingReminderAction.keep(afterStatus: status) { return .failed }
        if (200..<300).contains(status) { return skipped ? .skipped : .applied }
        return .refused
    }

    /// Kept in order; the same tap twice (same reminder, kind and time) counts once.
    public static func adding(_ action: PendingReminderAction, to queue: [PendingReminderAction]) -> [PendingReminderAction] {
        if queue.contains(where: { $0.id == action.id && $0.kind == action.kind && ReminderSchedule.sameTime($0.dueAt, action.dueAt) && $0.until == action.until }) {
            return queue
        }
        return queue + [action]
    }

    /// After the hub answered one. A Snooze it carried out moved the reminder: later taps on the
    /// same one (a Done on the snoozed notification) now name the new time.
    public static func settled(_ action: PendingReminderAction, _ outcome: Outcome, in queue: [PendingReminderAction]) -> [PendingReminderAction] {
        guard outcome != .failed else { return queue }
        var rest = queue.filter { $0.uid != action.uid }
        if outcome == .applied, action.kind == .snooze, let until = action.until {
            for index in rest.indices where rest[index].id == action.id && ReminderSchedule.sameTime(rest[index].dueAt, action.dueAt) {
                rest[index].dueAt = until
            }
        }
        return rest
    }

    /// Taps older than a day are dropped.
    public static func fresh(_ queue: [PendingReminderAction], now: Date) -> [PendingReminderAction] {
        queue.filter { now.timeIntervalSince($0.at) < 86_400 }
    }
}
