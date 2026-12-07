import AppIntents
import Talk

/// The app's side of the intents: the Talk module does the work.
enum TalkIntentBridge {
  @MainActor static func toggle() throws {
    try TalkLauncher.toggleFromIntent()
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
