import NitroUIApp
import NitroUIDev
import NitroUIRuntime
import Talk
import UIKit

@main
final class AppDelegate: NitroUIAppDelegate {
  override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
  ) -> Bool {
    nitroUIRegisterAppModules()
    registerDevLoader()
    // Reminder notifications: Done and Snooze tapped with the app closed land here.
    ReminderAlerts.install()
    // On a free Apple account the app stops opening after 7 days: say so before it does.
    AppExpiry.install()
    TalkTestHook.start()
    // Live Activities left from before the app was last closed end now.
    TalkLauncher.appLaunched()
    TabBarFit.install()
    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }
}
