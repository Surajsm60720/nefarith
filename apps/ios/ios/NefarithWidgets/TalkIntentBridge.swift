/// The extension never runs the intents: both are LiveActivityIntents, which iOS runs in the
/// app's process. This only satisfies the type. If a log ever shows a press that did nothing,
/// check that the intent still conforms to LiveActivityIntent.
enum TalkIntentBridge {
  static func toggle(inForeground: Bool = false) async throws -> Bool { true }
  static func stop() async {}
}
