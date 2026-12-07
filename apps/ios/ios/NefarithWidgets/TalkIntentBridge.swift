/// The extension never runs the intents (they run in the app); this only satisfies the type.
enum TalkIntentBridge {
  static func toggle(inForeground: Bool = false) async throws -> Bool { true }
  static func stop() async {}
}
