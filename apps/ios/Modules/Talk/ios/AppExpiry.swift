import Foundation
import UIKit
import UserNotifications

/// A copy signed with a free Apple account stops opening 7 days after signing. The phone says so
/// itself, about a day and about 3 hours before (the hub can't know). Brought up to date each time
/// the app comes to the front; the ids are fixed, so a newer copy's alerts replace the old one's.
/// Reminder syncing only touches its own prefix (`ReminderSchedule.prefix`), never these.
public enum AppExpiry {
    /// nil on the simulator and in App Store builds, which carry no profile: nothing to say.
    static let date: Date? = {
        #if targetEnvironment(simulator)
        // Simulator checks: `-NefExpiryIn 90000` makes this copy run out that many seconds after launch.
        let seconds = UserDefaults.standard.double(forKey: "NefExpiryIn")
        return seconds > 0 ? Date().addingTimeInterval(seconds) : nil
        #else
        guard let url = Bundle.main.url(forResource: "embedded", withExtension: "mobileprovision"),
              let data = try? Data(contentsOf: url) else { return nil }
        return ExpiryProfile.expirationDate(in: data)
        #endif
    }()

    @MainActor public static func install() {
        NotificationCenter.default.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated { refresh(ask: false) }
        }
    }

    /// `ask`: the owner just turned notifications on, so iOS may ask for permission if it never has.
    /// Otherwise only a permission reminders already got is used.
    @MainActor static func refresh(ask: Bool) {
        Task { @MainActor in
            let center = UNUserNotificationCenter.current()
            let stamp = date?.timeIntervalSince1970 ?? 0
            let old = await center.deliveredNotifications().map(\.request)
                .filter { $0.identifier.hasPrefix(ExpiryPlan.prefix) && $0.content.userInfo["expiry"] as? Double != stamp }
            center.removeDeliveredNotifications(withIdentifiers: old.map(\.identifier))
            center.removePendingNotificationRequests(withIdentifiers: ExpiryPlan.ids)
            guard let date, await allowed(center, ask: ask) else { return }
            let alerts = ExpiryPlan.alerts(expiry: date, now: Date())
            for alert in alerts {
                let content = UNMutableNotificationContent()
                content.body = alert.text
                content.sound = .default
                content.threadIdentifier = "expiry"
                content.userInfo = ["expiry": stamp]
                let trigger = UNTimeIntervalNotificationTrigger(timeInterval: max(1, alert.at.timeIntervalSinceNow), repeats: false)
                try? await center.add(UNNotificationRequest(identifier: alert.id, content: content, trigger: trigger))
            }
            let waiting = await center.pendingNotificationRequests().map(\.identifier).filter { $0.hasPrefix(ExpiryPlan.prefix) }
            TalkDiagnostics.log("expiry: this copy opens until \(date), \(waiting.count) alerts waiting")
        }
    }

    @MainActor private static func allowed(_ center: UNUserNotificationCenter, ask: Bool) async -> Bool {
        switch await center.notificationSettings().authorizationStatus {
        case .authorized, .provisional, .ephemeral: return true
        case .notDetermined: return ask ? ((try? await center.requestAuthorization(options: [.alert, .sound])) ?? false) : false
        default: return false
        }
    }
}
