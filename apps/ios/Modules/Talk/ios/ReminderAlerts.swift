public import Foundation
import TalkCore
import UIKit
import UserNotifications

/// Reminders ring on the phone: every reminder still waiting on the hub becomes a local
/// notification here (UNUserNotificationCenter), so it goes off on time even with the app closed
/// or the Mac out of reach. No push server: the list is brought up to date when the app opens or
/// comes to the front, and whenever the hub's event stream says reminders changed (the screens
/// call `sync()`). Done and Snooze 10 min act on the hub, or wait until it can be reached.
///
/// One speaker at a time (ARCHITECTURE.md): when this phone is the device the owner used last,
/// they ring (sound and banner); otherwise they land quietly in Notification Center, since the
/// Mac says them. With the app open on the phone that has her voice, nothing pops up: she says
/// it out loud instead (the hub's `reminder` event, `TalkEngine.sayReminder`).
public enum ReminderAlerts {
    static let category = "reminder"
    static let doneAction = "done"
    static let snoozeAction = "snooze"
    static let snoozeMinutes = 10

    private static let ringKey = "nef.voiceHere"
    private static let queueKey = "nef.reminderActions.v2"
    private static let handledKey = "nef.remindersHandled"

    /// Set once from the AppDelegate, before launch finishes, so a Done tapped with the app closed reaches us.
    @MainActor public static func install() {
        let center = UNUserNotificationCenter.current()
        center.delegate = Delegate.shared
        let done = UNNotificationAction(identifier: doneAction, title: "Done")
        let snooze = UNNotificationAction(identifier: snoozeAction, title: "Snooze \(snoozeMinutes) min")
        center.setNotificationCategories([UNNotificationCategory(identifier: category, actions: [done, snooze], intentIdentifiers: [])])
        let app = NotificationCenter.default
        app.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated {
                TalkEngine.shared.post("app", ["state": "active"])
                sync()
            }
        }
        app.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated { TalkEngine.shared.post("app", ["state": "background"]) }
        }
    }

    // MARK: Route (set by the screens from the hub's `speaker` event)

    /// This phone plays her voice, as far as it last heard. Kept across launches: notifications
    /// scheduled while the app is closed use it.
    @MainActor static var ring: Bool {
        get { UserDefaults.standard.object(forKey: ringKey) as? Bool ?? true }
        set { UserDefaults.standard.set(newValue, forKey: ringKey) }
    }

    /// The app is open, connected, has her voice and speaks replies: it says reminders itself.
    @MainActor static var saysInApp = false

    @MainActor private static var live = false
    @MainActor private static var speak = false

    /// `here` as TalkEngine settled it (an event older than this phone's own claim doesn't count),
    /// so the engine and the notifications always agree on who has her voice.
    @MainActor static func setRoute(here: Bool, live: Bool, speak: Bool) {
        self.live = live
        self.speak = speak
        let changed = ring != here
        ring = here
        saysInApp = here && live && speak
        // Ring or quiet: what's scheduled follows.
        if changed { sync() }
    }

    /// This phone just claimed her voice (talk pressed, a message sent).
    @MainActor static func claimed() {
        setRoute(here: true, live: live, speak: speak)
    }

    // MARK: Said or rung once

    /// Going-offs (`id@ms`) said out loud or rung here, so a replay on reconnect isn't said again.
    @MainActor private static var handled: [String] {
        get { UserDefaults.standard.stringArray(forKey: handledKey) ?? [] }
        set { UserDefaults.standard.set(Array(newValue.suffix(100)), forKey: handledKey) }
    }

    @MainActor static func markHandled(_ id: Int, dueAt: String) {
        let key = ReminderSchedule.goingOff(id, dueAt)
        if !handled.contains(key) { handled.append(key) }
    }

    /// Already said or rung here. A replay (sent again on reconnect) also counts one whose
    /// notification was delivered while the app was closed.
    @MainActor static func alreadyHandled(_ id: Int, dueAt: String, replay: Bool) async -> Bool {
        if handled.contains(ReminderSchedule.goingOff(id, dueAt)) { return true }
        guard replay else { return false }
        let delivered = await UNUserNotificationCenter.current().deliveredNotifications()
        return delivered.contains { note in
            guard let shown = ReminderSchedule.Scheduled(identifier: note.request.identifier, userInfo: note.request.content.userInfo) else { return false }
            return shown.id == id && ReminderSchedule.goingOff(id, shown.dueAt) == ReminderSchedule.goingOff(id, dueAt)
        }
    }

    /// Said out loud here: the hub marks it seen, so the Mac doesn't bring it up again either.
    @MainActor static func said(_ id: Int, dueAt: String) {
        markHandled(id, dueAt: dueAt)
        guard let hub = HubStore.load() else { return }
        Task.detached {
            guard let request = try? await HubHTTP.request(hub, "/api/reminders/\(id)/seen", method: "POST") else { return }
            _ = try? await HubHTTP.data(request)
        }
    }

    // MARK: Keeping the schedule in step with the hub

    @MainActor private static var syncing: Task<Void, Never>?
    @MainActor private static var again = false

    /// Brings the phone's notifications up to date with the hub. Calls while one runs fold into one more.
    @MainActor public static func sync() {
        if syncing != nil {
            again = true
            return
        }
        syncing = Task { @MainActor in
            repeat {
                again = false
                await syncOnce()
            } while again
            syncing = nil
        }
    }

    @MainActor private static func syncOnce() async {
        guard let hub = HubStore.load() else {
            // Unpaired: nothing of the old hub's should ring.
            await clearAll()
            return
        }
        await flushQueue(hub)
        guard let request = try? await HubHTTP.request(hub, "/api/reminders"),
              let (data, response) = try? await HubHTTP.data(request) else {
            TalkDiagnostics.log("reminders: couldn't reach the hub")
            return
        }
        let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        if response.statusCode == 423 {
            // Locked: the list's words are private. What's scheduled already keeps its times, without its words.
            LockMirror.on = true
            LockMirror.unlocked = false
            await redactScheduled()
            return
        }
        if response.statusCode == 401, json?["reason"] as? String == "unpaired" {
            // The Mac unlinked this phone: none of its reminders should ring here any more.
            TalkDiagnostics.log("reminders: unlinked, clearing")
            await clearAll()
            return
        }
        guard response.statusCode == 200, let json else {
            TalkDiagnostics.log("reminders: couldn't read the hub's list (\(response.statusCode))")
            return
        }
        let lists = ((json["pending"] as? [[String: Any]]) ?? []) + ((json["recent"] as? [[String: Any]]) ?? [])
        // While the lock is on, nothing with words goes on the lock screen (even unlocked here: the
        // phone's own lock screen is for anyone holding it). Scheduled without them.
        let hide = LockMirror.on
        let reminders = lists.compactMap(ReminderSchedule.Item.init(json:)).map { item in
            var item = item
            if hide { item.text = "" }
            return item
        }
        let center = UNUserNotificationCenter.current()
        if reminders.contains(where: { $0.status == "pending" }), await !allowed(center) {
            TalkDiagnostics.log("reminders: notifications not allowed")
            return
        }
        let pending = await center.pendingNotificationRequests().compactMap { ReminderSchedule.Scheduled(identifier: $0.identifier, userInfo: $0.content.userInfo) }
        let delivered = await center.deliveredNotifications().compactMap { ReminderSchedule.Scheduled(identifier: $0.request.identifier, userInfo: $0.request.content.userInfo) }
        let ring = self.ring
        let holding = Set(loadQueue().map(\.id))
        let plan = ReminderSchedule.plan(reminders: reminders, pending: pending, delivered: delivered, ring: ring, now: Date(), holding: holding)
        if !plan.remove.isEmpty { center.removePendingNotificationRequests(withIdentifiers: plan.remove) }
        if !plan.clearDelivered.isEmpty { center.removeDeliveredNotifications(withIdentifiers: plan.clearDelivered) }
        for item in plan.add {
            guard let due = item.due else { continue }
            let trigger = UNTimeIntervalNotificationTrigger(timeInterval: max(1, due.timeIntervalSinceNow), repeats: false)
            do {
                try await center.add(UNNotificationRequest(identifier: item.identifier, content: content(item, ring: ring), trigger: trigger))
            } catch {
                TalkDiagnostics.log("reminders: couldn't schedule \(item.id): \(error.localizedDescription)")
            }
        }
        if hide { await redactScheduled() }
        let scheduled = await center.pendingNotificationRequests().filter { $0.identifier.hasPrefix(ReminderSchedule.prefix) }
        TalkDiagnostics.log("reminders: \(plan.add.count) scheduled, \(plan.remove.count) dropped, \(plan.clearDelivered.count) cleared; \(scheduled.count) waiting on the phone (ring=\(ring))")
        // Tell the hub what this phone rings for itself, so the Mac doesn't say those too. Only
        // ones that ring count; quiet ones are listed so the hub sees the whole schedule.
        let report = scheduled.compactMap { ReminderSchedule.Scheduled(identifier: $0.identifier, userInfo: $0.content.userInfo) }
            .map { ["id": $0.id, "dueAt": $0.dueAt, "ring": $0.ring] as [String: Any] }
        if let body = try? JSONSerialization.data(withJSONObject: ["reminders": report]),
           let put = try? await HubHTTP.request(hub, "/api/speaker/alerts", method: "PUT", body: body, contentType: "application/json") {
            _ = try? await HubHTTP.data(put)
        }
    }

    /// Asked the first time there's a reminder to put on the phone, with the app in front; never at launch.
    @MainActor private static func allowed(_ center: UNUserNotificationCenter) async -> Bool {
        let settings = await center.notificationSettings()
        switch settings.authorizationStatus {
        case .authorized, .provisional, .ephemeral: return true
        case .notDetermined:
            guard UIApplication.shared.applicationState == .active else { return false }
            // Simulator checks (`-NefProvisionalAlerts YES`): quiet permission without the prompt.
            let quietly = UserDefaults.standard.bool(forKey: "NefProvisionalAlerts")
            return (try? await center.requestAuthorization(options: quietly ? [.alert, .sound, .provisional] : [.alert, .sound])) ?? false
        default: return false
        }
    }

    private static let names = ["nef": "Nefarith", "yuri": "Yuri", "capella": "Capella", "amethyst": "Amethyst", "sonora": "Sonora"]

    /// What a notification says while the lock is on: that there's a reminder, not what it is (the
    /// hub's own words for a locked device).
    static let lockedLine = "You have a reminder."

    /// `hubDueAt`: the reminder's time on the hub, when this rings at another (a Snooze tapped here).
    @MainActor private static func content(_ item: ReminderSchedule.Item, ring: Bool, hubDueAt: String? = nil) -> UNMutableNotificationContent {
        let content = UNMutableNotificationContent()
        let hide = LockMirror.on || item.text.isEmpty
        content.title = hide ? "Reminder" : item.agentId.flatMap { names[$0] } ?? "Reminder"
        content.body = hide ? lockedLine : item.text
        content.categoryIdentifier = category
        content.threadIdentifier = "reminders"
        content.userInfo = ["id": item.id, "dueAt": item.dueAt, "hubDueAt": hubDueAt ?? item.dueAt, "text": hide ? "" : item.text, "ring": ring, "agentId": item.agentId ?? ""]
        if ring {
            content.sound = .default
            content.interruptionLevel = .active
        } else {
            // The Mac has her voice: kept in Notification Center, no sound, no banner.
            content.interruptionLevel = .passive
        }
        return content
    }

    /// The lock is on: every reminder notification waiting on the phone is put back at the same
    /// time without its words, and delivered ones that show words are cleared (they rang already;
    /// the list in the app has them once unlocked).
    @MainActor static func redactScheduled() async {
        let center = UNUserNotificationCenter.current()
        for request in await center.pendingNotificationRequests() where request.identifier.hasPrefix(ReminderSchedule.prefix) {
            let info = request.content.userInfo
            guard !((info["text"] as? String) ?? "").isEmpty || request.content.body != lockedLine,
                  let id = info["id"] as? Int, let dueAt = info["dueAt"] as? String,
                  let next = (request.trigger as? UNTimeIntervalNotificationTrigger)?.nextTriggerDate() ?? (request.trigger as? UNCalendarNotificationTrigger)?.nextTriggerDate() else { continue }
            let item = ReminderSchedule.Item(id: id, text: "", dueAt: dueAt, status: "pending", agentId: (info["agentId"] as? String).flatMap { $0.isEmpty ? nil : $0 })
            let trigger = UNTimeIntervalNotificationTrigger(timeInterval: max(1, next.timeIntervalSinceNow), repeats: false)
            let ring = info["ring"] as? Bool ?? self.ring
            try? await center.add(UNNotificationRequest(identifier: request.identifier, content: content(item, ring: ring, hubDueAt: info["hubDueAt"] as? String), trigger: trigger))
        }
        let shown = await center.deliveredNotifications().filter {
            $0.request.identifier.hasPrefix(ReminderSchedule.prefix) && $0.request.content.body != lockedLine
        }
        if !shown.isEmpty { center.removeDeliveredNotifications(withIdentifiers: shown.map(\.request.identifier)) }
    }

    /// The screens saw the lock change (`talk.setLockState`): what's scheduled follows at once.
    @MainActor static func lockChanged() {
        if LockMirror.on { Task { @MainActor in await redactScheduled() } }
        sync()
    }

    @MainActor private static func clearAll() async {
        let center = UNUserNotificationCenter.current()
        let pending = await center.pendingNotificationRequests().map(\.identifier).filter { $0.hasPrefix(ReminderSchedule.prefix) }
        center.removePendingNotificationRequests(withIdentifiers: pending)
        let delivered = await center.deliveredNotifications().map(\.request.identifier).filter { $0.hasPrefix(ReminderSchedule.prefix) }
        center.removeDeliveredNotifications(withIdentifiers: delivered)
    }

    // MARK: Done and Snooze

    /// A Done or Snooze tap. Kept first (so it survives the app being killed mid-send), then sent;
    /// dropped once the hub took it or refused it for good. Snooze rings here at its time whatever
    /// the hub does. In the background only the taps are sent, no full sync.
    @MainActor static func act(_ action: PendingReminderAction, text: String, agentId: String?) async {
        enqueue(action)
        let center = UNUserNotificationCenter.current()
        center.removeDeliveredNotifications(withIdentifiers: [ReminderSchedule.identifier(action.id)])
        if action.kind == .snooze, let until = action.until, let due = ReminderSchedule.date(until) {
            let snoozed = ReminderSchedule.Item(id: action.id, text: text, dueAt: until, status: "pending", agentId: agentId)
            let trigger = UNTimeIntervalNotificationTrigger(timeInterval: max(1, due.timeIntervalSinceNow), repeats: false)
            try? await center.add(UNNotificationRequest(identifier: snoozed.identifier, content: content(snoozed, ring: ring, hubDueAt: action.dueAt), trigger: trigger))
        } else {
            center.removePendingNotificationRequests(withIdentifiers: [ReminderSchedule.identifier(action.id)])
        }
        guard let hub = HubStore.load() else { return }
        await flushQueue(hub)
        if UIApplication.shared.applicationState == .active { sync() }
    }

    /// Sends one and says how the hub took it.
    @MainActor private static func send(_ action: PendingReminderAction, _ hub: StoredHub) async -> ReminderActionQueue.Outcome {
        let body = try? JSONSerialization.data(withJSONObject: action.body)
        guard let request = try? await HubHTTP.request(hub, action.path, method: "POST", body: body, contentType: "application/json") else { return .failed }
        let answer = try? await HubHTTP.data(request)
        let status = answer?.1.statusCode ?? 0
        let skipped = answer.flatMap { (try? JSONSerialization.jsonObject(with: $0.0)) as? [String: Any] }?["skipped"] as? Bool ?? false
        TalkDiagnostics.log("reminders: \(action.kind.rawValue) \(action.id) → \(status)\(skipped ? " (skipped)" : "")")
        return ReminderActionQueue.outcome(status: status, skipped: skipped)
    }

    @MainActor private static func enqueue(_ action: PendingReminderAction) {
        saveQueue(ReminderActionQueue.adding(action, to: loadQueue()))
    }

    @MainActor private static var flushing: Task<Void, Never>?

    /// Sends what's waiting, in order, one flush at a time. Stops at the first that can't get through.
    @MainActor private static func flushQueue(_ hub: StoredHub) async {
        while let running = flushing { await running.value }
        let task = Task { @MainActor in
            var queue = ReminderActionQueue.fresh(loadQueue(), now: Date())
            saveQueue(queue)
            while let next = queue.first {
                let outcome = await send(next, hub)
                // Re-read: a tap made while this one was on its way is kept too.
                queue = ReminderActionQueue.settled(next, outcome, in: loadQueue())
                saveQueue(queue)
                if outcome == .failed { break }
            }
        }
        flushing = task
        await task.value
        flushing = nil
    }

    @MainActor private static func loadQueue() -> [PendingReminderAction] {
        guard let data = UserDefaults.standard.data(forKey: queueKey) else { return [] }
        return (try? JSONDecoder().decode([PendingReminderAction].self, from: data)) ?? []
    }

    @MainActor private static func saveQueue(_ queue: [PendingReminderAction]) {
        UserDefaults.standard.set(try? JSONEncoder().encode(queue), forKey: queueKey)
    }

    // MARK: Delegate

    private final class Delegate: NSObject, UNUserNotificationCenterDelegate, @unchecked Sendable {
        static let shared = Delegate()

        /// The app is in front. On the phone that has her voice she says it instead of a banner
        /// (if the hub can't be reached, the banner shows after all); elsewhere it goes to the list quietly.
        func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
            guard notification.request.content.categoryIdentifier == ReminderAlerts.category else { return [.banner, .list, .sound] }
            let info = notification.request.content.userInfo
            return await MainActor.run {
                if ReminderAlerts.saysInApp { return [] }
                guard ReminderAlerts.ring else { return [.list] }
                // Rung here with the app open: she doesn't also say it when the hub's event comes.
                if let id = info["id"] as? Int, let dueAt = info["dueAt"] as? String { ReminderAlerts.markHandled(id, dueAt: dueAt) }
                return [.banner, .list, .sound]
            }
        }

        func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
            let content = response.notification.request.content
            guard content.categoryIdentifier == ReminderAlerts.category,
                  let shown = ReminderSchedule.Scheduled(identifier: response.notification.request.identifier, userInfo: content.userInfo) else { return }
            let kind: PendingReminderAction.Kind
            switch response.actionIdentifier {
            case ReminderAlerts.doneAction: kind = .done
            case ReminderAlerts.snoozeAction: kind = .snooze
            default: return
            }
            let now = Date()
            // The hub's time for it (a Snooze tapped here before rings at its own), and for Snooze the
            // time it rings again, sent as a time so a tap that reaches the hub late doesn't push it further.
            let until = kind == .snooze ? ISO8601DateFormatter().string(from: now.addingTimeInterval(Double(ReminderAlerts.snoozeMinutes) * 60)) : nil
            let action = PendingReminderAction(id: shown.id, kind: kind, dueAt: shown.hubDueAt, until: until, at: now)
            let agentId = (content.userInfo["agentId"] as? String).flatMap { $0.isEmpty ? nil : $0 }
            // Its words as the hub gave them ("" while the lock hid them), never the locked line.
            await ReminderAlerts.act(action, text: content.userInfo["text"] as? String ?? content.body, agentId: agentId)
        }
    }
}
