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
    TalkTestHook.start()
    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }
}
