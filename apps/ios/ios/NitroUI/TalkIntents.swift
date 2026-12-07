import AppIntents

/// "Talk to Nefarith": what the Action button, Control Center, Siri and Shortcuts run.
/// Compiled into the app and, through a link in ios/NefarithWidgets, the widget extension (the
/// Control needs the type). It runs in the app's process, which records and plays audio in the
/// background. Each target supplies its own `TalkIntentBridge`.
// Also a LiveActivityIntent: that is what makes iOS run `perform` in the app's process. With
// AudioRecordingIntent alone, a Control (the Action button) runs it in the widget extension,
// which can't record, so nothing happened.
struct TalkToNefarithIntent: AudioRecordingIntent, LiveActivityIntent {
    static let title: LocalizedStringResource = "Talk to Nefarith"
    static let description = IntentDescription("Start talking to whoever is on stage. Press again to send; she answers out loud.")
    static let supportedModes: IntentModes = .background

    func perform() async throws -> some IntentResult {
        try await TalkIntentBridge.toggle()
        return .result()
    }
}

/// The Stop button on the Live Activity.
struct StopTalkingIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Stop Talking"
    static let isDiscoverable = false

    func perform() async throws -> some IntentResult {
        await TalkIntentBridge.stop()
        return .result()
    }
}
