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
    // Background first: the press stays in the Dynamic Island, locked or in another app. Only a
    // refusal the app can get past in front (the log says which) opens it; a busy mic (a call,
    // Siri) shows "Mic busy" in the Dynamic Island instead. docs/apps/IOS.md › Action button.
    static let supportedModes: IntentModes = [.background, .foreground(.dynamic)]

    func perform() async throws -> some IntentResult {
        if try await TalkIntentBridge.toggle() { return .result() }
        do {
            try await continueInForeground(nil, alwaysConfirm: false)
        } catch {
            // Can't come forward either: end the activity rather than leave it listening to nothing.
            await TalkIntentBridge.stop()
            throw error
        }
        _ = try await TalkIntentBridge.toggle(inForeground: true)
        return .result()
    }
}

/// The Stop button on the Live Activity. A LiveActivityIntent compiled into the app (and linked
/// into the widget extension for the button's type), so iOS runs it in the app's process, which
/// holds the mic; the extension's bridge is a stub. It ends the conversation and the activity
/// before returning.
struct StopTalkingIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Stop Talking"
    static let isDiscoverable = false

    func perform() async throws -> some IntentResult {
        await TalkIntentBridge.stop()
        return .result()
    }
}
