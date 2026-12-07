import AppIntents
import Talk

/// The app's side of the intents: the Talk module does the work.
enum TalkIntentBridge {
  /// False when the app has to come to the front to start the microphone.
  @MainActor static func toggle(inForeground: Bool = false) throws -> Bool {
    try TalkLauncher.toggleFromIntent(inForeground: inForeground)
  }

  @MainActor static func stop() {
    TalkLauncher.stop()
  }
}

/// Shown in Shortcuts, Spotlight and the Action button's Shortcut list, with no setup.
struct NefarithShortcuts: AppShortcutsProvider {
  static var appShortcuts: [AppShortcut] {
    AppShortcut(
      intent: TalkToNefarithIntent(),
      phrases: ["Talk to \(.applicationName)", "Hey \(.applicationName)"],
      shortTitle: "Talk",
      systemImageName: "waveform"
    )
  }
}
