/// The extension never runs the intents (they run in the app); this only satisfies the type.
enum TalkIntentBridge {
  static func toggle() async throws {}
  static func stop() async {}
}
