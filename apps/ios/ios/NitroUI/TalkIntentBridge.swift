import AppIntents
import Talk

/// The app's side of the intents: the Talk module does the work.
enum TalkIntentBridge {
  /// False when the app has to come to the front to start the microphone.
  @MainActor static func toggle(inForeground: Bool = false) async throws -> Bool {
    try await TalkLauncher.toggleFromIntent(inForeground: inForeground)
  }

  /// Ends the conversation and its Live Activity; returns once the activity has ended.
  @MainActor static func stop() async {
    await TalkLauncher.stopFromIntent()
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
