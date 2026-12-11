import AppKit
import TalkCore
import AudioToolbox
import TalkCore
import CoreAudio
import UserNotifications

/// When a reminder goes off, who tells the owner and how. Pure, so it's tested.
///
/// The owner's rule: alerts are said out loud, in her words, not shown as toasts. With the stage
/// in sight the page says it (and shows Done and Snooze under her line). Out of sight, the app
/// says it through the pill and posts a quiet notification with Done and Snooze, which is the
/// record and the only signal when voices are off or the Mac is muted.
///
/// Screen locked or asleep: the notification goes now (it waits on the Lock Screen) and she says
/// it when the owner is back, if it's still waiting and went off in the last 15 minutes. Talking
/// to an empty room helps nobody, and an unlock is when someone is there to hear it; much later
/// than that, the notification has done the job.
enum ReminderDelivery {
    enum Route: Equatable {
        /// Already handled, or an old one sent again on reconnect: the page shows it when it opens.
        case ignore
        /// The stage is in sight: the page says it and shows it.
        case page
        /// A quiet notification only (voices off, or the Mac is muted).
        case notify
        /// She says it now, and the notification is the record.
        case speakAndNotify
        /// The notification now; she says it once the owner is back.
        case notifyAndSpeakOnReturn
    }

    struct Situation: Equatable {
        var replay = false
        /// Seconds since it went off.
        var firedAgo: TimeInterval = 0
        var handled = false
        var stageVisible = false
        var screenAway = false
        /// Speak replies is on.
        var voiceOn = true
        /// The Mac's output is muted or at zero.
        var outputSilent = false
        /// The owner was last using another device (the iPhone): it says it, the Mac only shows it.
        var elsewhere = false
    }

    /// A reminder re-sent on connect counts as new only this soon after it went off (the hub
    /// restarted and fired it before the app was listening).
    static let freshReplay: TimeInterval = 120
    /// How long after it went off she still says it when the owner comes back.
    static let sayOnReturnWithin: TimeInterval = 15 * 60
    /// Snooze from the notification.
    static let snoozeMinutes = 10

    static func route(_ s: Situation) -> Route {
        if s.handled { return .ignore }
        if s.replay && s.firedAgo > freshReplay { return .ignore }
        if s.stageVisible && !s.screenAway { return .page }
        if !s.voiceOn || s.elsewhere { return .notify }
        if s.screenAway { return .notifyAndSpeakOnReturn }
        if s.outputSilent { return .notify }
        return .speakAndNotify
    }

    /// How long after handing a reminder to the page the app looks again: a window closed just
    /// as it went off leaves it to the app.
    static let pageRecheck: Duration = .seconds(1)

    /// Handed to the page a moment ago: still the page's if the stage is in sight. Otherwise the
    /// app takes it, but doesn't speak over the page if it has already started.
    static func recheck(_ s: Situation, stageVisibleNow: Bool, pageSpeaking: Bool) -> Route {
        var now = s
        now.stageVisible = stageVisibleNow
        now.handled = false
        let route = route(now)
        if route == .speakAndNotify && pageSpeaking { return .notify }
        return route
    }

    /// Back at the Mac: say a held reminder only if nobody has dealt with it and it's recent.
    static func sayOnReturn(firedAgo: TimeInterval, stillWaiting: Bool, voiceOn: Bool, outputSilent: Bool) -> Bool {
        stillWaiting && voiceOn && !outputSilent && firedAgo <= sayOnReturnWithin
    }
}

/// Carries out `ReminderDelivery` for reminders from the hub's push channel: her line through
/// native talk (the pill shows her words), a quiet notification with Done and Snooze, and the
/// page told to stay quiet about what the app has said.
@MainActor
final class ReminderAlerts: NSObject, UNUserNotificationCenterDelegate {
    private let model: AppModel
    private let talk: NativeTalk
    /// The stage window is on screen and the page loaded: it will say the reminder itself.
    var stageVisible: () -> Bool = { false }
    /// The app is saying or showing this one itself: the page must stay quiet about it.
    var markSaid: (String) -> Void = { _ in }
    /// Opens a screen (the page's Reminders panel, from a click on the notification).
    var openView: (String) -> Void = { _ in }

    private var handled: [String] = []
    /// Went off while the screen was locked; said when the owner is back.
    private var heldForReturn: [FiredReminder] = []
    private var speaking: Task<Void, Never>?

    static let category = "reminder"
    static let doneAction = "done"
    static let snoozeAction = "snooze"

    /// Notifications need a real app bundle (not `swift run`, not tests).
    nonisolated static var notificationsAvailable: Bool { Bundle.main.bundleURL.pathExtension == "app" }

    init(model: AppModel, talk: NativeTalk) {
        self.model = model
        self.talk = talk
        super.init()
    }

    /// Takes the notification actions; asks for nothing.
    func start() {
        observeScreen()
        guard Self.notificationsAvailable else { return }
        let center = UNUserNotificationCenter.current()
        center.delegate = self
        let done = UNNotificationAction(identifier: Self.doneAction, title: "Done")
        let snooze = UNNotificationAction(identifier: Self.snoozeAction, title: "Snooze \(ReminderDelivery.snoozeMinutes) min")
        center.setNotificationCategories([UNNotificationCategory(identifier: Self.category, actions: [done, snooze], intentIdentifiers: [])])
    }

    func handle(_ reminder: FiredReminder) {
        let fired = reminder.firedDate ?? .now
        let situation = ReminderDelivery.Situation(
            replay: reminder.replay,
            firedAgo: Date.now.timeIntervalSince(fired),
            handled: handled.contains(reminder.key),
            stageVisible: stageVisible(),
            screenAway: model.screenAway,
            voiceOn: model.prefs.speakReplies != false,
            outputSilent: SystemOutput.isSilent(),
            elsewhere: !reminder.speakHere)
        let route = ReminderDelivery.route(situation)
        NativeTalk.log("reminder \(reminder.key): \(route)\(reminder.replay ? " (re-sent)" : "")")
        guard route != .ignore else { return }
        remember(reminder.key)
        if route == .page {
            Task { @MainActor [weak self] in
                try? await Task.sleep(for: ReminderDelivery.pageRecheck)
                self?.recheck(reminder, situation)
            }
        } else {
            deliver(reminder, route)
        }
        sweepNotifications()
    }

    private func recheck(_ reminder: FiredReminder, _ situation: ReminderDelivery.Situation) {
        let visible = stageVisible()
        let route = ReminderDelivery.recheck(
            situation, stageVisibleNow: visible, pageSpeaking: model.presence == .speaking && !model.nativeTalking)
        guard route != .page, route != .ignore else { return }
        NativeTalk.log("reminder \(reminder.key): the stage went out of sight, \(route)")
        deliver(reminder, route)
    }

    private func deliver(_ reminder: FiredReminder, _ route: ReminderDelivery.Route) {
        markSaid(reminder.key)
        Task { await notify(reminder) }
        switch route {
        case .speakAndNotify: say(reminder)
        case .notifyAndSpeakOnReturn: heldForReturn.append(reminder)
        default: break
        }
    }

    private func remember(_ key: String) {
        handled.append(key)
        if handled.count > 50 { handled.removeFirst(handled.count - 50) }
    }

    // MARK: Saying it

    /// One at a time, and never over a talk in progress: waits up to two minutes for quiet.
    private func say(_ reminder: FiredReminder) {
        let previous = speaking
        speaking = Task { @MainActor [weak self] in
            await previous?.value
            guard let self else { return }
            for _ in 0..<240 {
                if !self.talk.isActive && self.model.presence == .idle { break }
                try? await Task.sleep(for: .milliseconds(500))
            }
            guard !self.talk.isActive, self.model.presence == .idle else {
                NativeTalk.log("reminder \(reminder.key): still busy, left to the notification")
                return
            }
            // Locked: the hub sent no words and won't render her line for this chat (423), so only
            // the generic line shows; nothing is read from the reminder's message.
            guard !reminder.locked else {
                self.talk.showLockedReminder(line: reminder.line, companion: reminder.companion)
                NativeTalk.log("reminder \(reminder.key): locked, shown without words")
                return
            }
            let said = await self.talk.sayReminder(line: reminder.line, companion: reminder.companion, thread: reminder.threadId, message: reminder.messageId)
            NativeTalk.log("reminder \(reminder.key): \(said ? "said" : "not said")")
        }
    }

    private func observeScreen() {
        withObservationTracking {
            _ = model.screenAway
        } onChange: { [weak self] in
            Task { @MainActor in
                self?.screenChanged()
                self?.observeScreen()
            }
        }
    }

    private func screenChanged() {
        guard !model.screenAway, !heldForReturn.isEmpty else { return }
        let held = heldForReturn
        heldForReturn.removeAll()
        Task { @MainActor [weak self] in
            // A moment for the desktop to come back before she speaks.
            try? await Task.sleep(for: .seconds(2))
            guard let self else { return }
            // Locked again already, or the hub can't say what still waits: keep them for next time.
            guard !self.model.screenAway, let waiting = await Self.stillWaiting(), !self.model.screenAway else {
                self.heldForReturn = held + self.heldForReturn
                return
            }
            for reminder in held {
                let ago = Date.now.timeIntervalSince(reminder.firedDate ?? .now)
                let still = waiting.contains(reminder.key)
                if ReminderDelivery.sayOnReturn(firedAgo: ago, stillWaiting: still, voiceOn: self.model.prefs.speakReplies != false, outputSilent: SystemOutput.isSilent()) {
                    NativeTalk.log("reminder \(reminder.key): saying it now you're back")
                    self.say(reminder)
                } else {
                    NativeTalk.log("reminder \(reminder.key): not said on return (\(still ? "too old or quiet" : "dealt with"))")
                }
            }
        }
    }

    /// Reminders that went off and nobody has marked done or snoozed, as `id@firedAt`.
    nonisolated private static func stillWaiting() async -> Set<String>? {
        let request = URLRequest.hub("api/reminders", timeout: 5)
        // Locked (423): unknown, like an unreachable hub.
        guard let (data, response) = try? await URLSession.shared.data(for: request),
              (response as? HTTPURLResponse)?.statusCode == 200,
              let body = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
        let recent = body["recent"] as? [[String: Any]] ?? []
        return Set(recent.compactMap { item in
            guard item["status"] as? String == "fired", let id = item["id"] as? Int, let fired = item["firedAt"] as? String else { return nil }
            return "\(id)@\(fired)"
        })
    }

    // MARK: Notification

    /// Notifications whose reminder was handled somewhere else (Done or Snooze on the page, a new
    /// time): taken out of Notification Center. Run when a reminder goes off, when the app comes
    /// forward or steps back, and after a change from native UI.
    func sweepNotifications() {
        guard Self.notificationsAvailable else { return }
        Task { @MainActor in
            let center = UNUserNotificationCenter.current()
            let delivered = await center.deliveredNotifications()
                .filter { $0.request.content.categoryIdentifier == Self.category }
                .map(\.request.identifier)
            guard !delivered.isEmpty, let waiting = await Self.stillWaiting() else { return }
            let gone = Self.handledElsewhere(delivered: delivered, waiting: waiting)
            guard !gone.isEmpty else { return }
            center.removeDeliveredNotifications(withIdentifiers: gone)
            NativeTalk.log("reminder: cleared \(gone.count) handled notification\(gone.count == 1 ? "" : "s")")
        }
    }

    /// Delivered notification ids (`reminder-<id>@<firedAt>`) whose going-off no longer waits.
    nonisolated static func handledElsewhere(delivered: [String], waiting: Set<String>) -> [String] {
        delivered.filter { id in
            guard id.hasPrefix("reminder-") else { return false }
            return !waiting.contains(String(id.dropFirst("reminder-".count)))
        }
    }

    /// A quiet notification: who said it and her words, with Done and Snooze. Permission is asked
    /// the first time one is needed (never at launch), or from Settings › Permissions.
    private func notify(_ reminder: FiredReminder) async {
        guard Self.notificationsAvailable, model.prefs.isEnabled(.notifications) else { return }
        let center = UNUserNotificationCenter.current()
        var status = await center.notificationSettings().authorizationStatus
        if status == .notDetermined {
            NativeTalk.log("reminder \(reminder.key): asking to show notifications")
            await model.permissions.request(.notifications)
            status = await center.notificationSettings().authorizationStatus
        }
        guard status == .authorized || status == .provisional else {
            NativeTalk.log("reminder \(reminder.key): notifications not allowed")
            return
        }
        let content = UNMutableNotificationContent()
        content.title = reminder.companion.fullName
        content.body = reminder.line
        content.categoryIdentifier = Self.category
        content.threadIdentifier = "reminders"
        content.interruptionLevel = .active
        content.sound = nil
        content.userInfo = ["id": reminder.id, "firedAt": reminder.firedAt]
        let request = UNNotificationRequest(identifier: "reminder-\(reminder.key)", content: content, trigger: nil)
        do {
            try await center.add(request)
            NativeTalk.log("reminder \(reminder.key): notification posted")
        } catch {
            NativeTalk.log("reminder \(reminder.key): notification failed: \(error.localizedDescription)")
        }
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        [.banner, .list]
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        let action = response.actionIdentifier
        let info = response.notification.request.content.userInfo
        guard let id = info["id"] as? Int else { return }
        // Only the going-off this notification showed: the hub refuses it once that has changed.
        var body: [String: Any] = [:]
        if let firedAt = info["firedAt"] as? String { body["firedAt"] = firedAt }
        switch action {
        case Self.doneAction:
            await Self.post("api/reminders/\(id)/done", body: body)
        case Self.snoozeAction:
            body["minutes"] = ReminderDelivery.snoozeMinutes
            await Self.post("api/reminders/\(id)/snooze", body: body)
        case UNNotificationDefaultActionIdentifier:
            await MainActor.run { self.openView("reminders") }
            return
        default:
            return
        }
        await MainActor.run {
            self.heldForReturn.removeAll { $0.id == id }
            NotificationCenter.default.post(name: .nefarithHubDataChanged, object: nil)
        }
    }

    /// A tap on Done or Snooze may be what launched the app: the hub is still starting, so it
    /// tries again for about 30 s (1, 2, 4, 8, 15 s apart).
    nonisolated private static func post(_ path: String, body: [String: Any]) async {
        var request = URLRequest.hub(path, timeout: 5)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try? JSONSerialization.data(withJSONObject: body)
        var status = 0
        for wait in [0, 1, 2, 4, 8, 15] {
            if wait > 0 { try? await Task.sleep(for: .seconds(wait)) }
            status = ((try? await URLSession.shared.data(for: request))?.1 as? HTTPURLResponse)?.statusCode ?? 0
            if !retries(status) { break }
        }
        if status == 423 { HubClient.sawLocked() }
        NativeTalk.log("reminder: \(path) → \(status)")
    }

    /// No answer, or the hub not ready yet: worth another try. A refusal (409, 404) is final.
    nonisolated static func retries(_ status: Int) -> Bool {
        status == 0 || status == 502 || status == 503 || status == 504
    }

    /// The file type `ReplyPlayer.scheduleFile` should decode a whole clip as.
    nonisolated static func fileExtension(forAudioType type: String) -> String {
        let t = type.lowercased()
        if t.contains("wav") || t.contains("wave") { return "wav" }
        if t.contains("aac") || t.contains("mp4") || t.contains("m4a") { return "m4a" }
        if t.contains("ogg") || t.contains("opus") { return "ogg" }
        return "mp3"
    }
}

/// Whether the Mac's sound is off: the default output muted or at zero.
enum SystemOutput {
    static func isSilent() -> Bool {
        var device = AudioObjectID(kAudioObjectUnknown)
        var size = UInt32(MemoryLayout<AudioObjectID>.size)
        var address = AudioObjectPropertyAddress(
            mSelector: kAudioHardwarePropertyDefaultOutputDevice,
            mScope: kAudioObjectPropertyScopeGlobal,
            mElement: kAudioObjectPropertyElementMain)
        guard AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &size, &device) == noErr,
              device != kAudioObjectUnknown else { return false }
        address = AudioObjectPropertyAddress(mSelector: kAudioDevicePropertyMute, mScope: kAudioDevicePropertyScopeOutput, mElement: kAudioObjectPropertyElementMain)
        var muted: UInt32 = 0
        size = UInt32(MemoryLayout<UInt32>.size)
        if AudioObjectHasProperty(device, &address), AudioObjectGetPropertyData(device, &address, 0, nil, &size, &muted) == noErr, muted != 0 {
            return true
        }
        address.mSelector = kAudioHardwareServiceDeviceProperty_VirtualMainVolume
        var volume: Float32 = 1
        size = UInt32(MemoryLayout<Float32>.size)
        if AudioObjectHasProperty(device, &address), AudioObjectGetPropertyData(device, &address, 0, nil, &size, &volume) == noErr, volume < 0.01 {
            return true
        }
        return false
    }
}
