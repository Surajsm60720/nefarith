import SwiftUI

/// Global shortcuts and voice commands. Used by setup and Settings → Shortcuts.
struct ShortcutsPanel: View {
    @Environment(AppModel.self) private var model
    var showVoiceCommands = true

    var body: some View {
        @Bindable var prefs = model.prefs
        VStack(alignment: .leading, spacing: Theme.Space.l) {
            SettingsCard(title: "Talk", footer: refusedText) {
                CardRow {
                    Toggle(isOn: $prefs.talkShortcutEnabled) {
                        VStack(alignment: .leading, spacing: 1) {
                            Text("Talk to whoever's on stage")
                            Text("Press again to stop.").font(.caption).foregroundStyle(.secondary)
                        }
                    }
                    .toggleStyle(.checkbox)
                    .onChange(of: prefs.talkShortcutEnabled) { reregister() }
                } trailing: {
                    ShortcutRecorder(shortcut: Binding(
                        get: { prefs.talkShortcut },
                        set: { prefs.talkShortcut = $0 ?? .defaultTalk }), allowsClear: false, onCommit: reregister)
                        .disabled(!prefs.talkShortcutEnabled)
                }
                CardRow(divider: false) {
                    Toggle(isOn: $prefs.keepListening) {
                        VStack(alignment: .leading, spacing: 1) {
                            Text("Keep listening after she answers")
                            Text("Stops when you go quiet for a few seconds, or press Esc.").font(.caption).foregroundStyle(.secondary)
                        }
                    }
                    .toggleStyle(.checkbox)
                } trailing: { EmptyView() }
            }

            WakePhraseCard()

            SettingsCard(title: "Call someone in", footer: "Opens Nefarith with her on stage and starts listening.") {
                ForEach(Array(Companion.allCases.enumerated()), id: \.element) { i, c in
                    CardRow(divider: i < Companion.allCases.count - 1) {
                        HStack(spacing: Theme.Space.s) {
                            CompanionEmblem(companion: c, size: 24)
                            Text(c.shortName)
                        }
                    } trailing: {
                        ShortcutRecorder(shortcut: Binding(
                            get: { prefs.companionShortcuts[c] },
                            set: { prefs.companionShortcuts[c] = $0 }), placeholder: "Add Shortcut", onCommit: reregister)
                    }
                }
            }

            if showVoiceCommands { VoiceCommandsCard() }
        }
    }

    private var refusedText: String? {
        guard !model.refusedShortcuts.isEmpty else { return nil }
        let list = model.refusedShortcuts.map(\.displayString).joined(separator: ", ")
        return "Another app is already using \(list). Pick a different shortcut."
    }

    private func reregister() {
        (NSApp.delegate as? AppDelegate)?.registerShortcuts()
    }
}

/// "Hey Yuri" with the window closed: opt in, and the Speech Recognition permission it needs.
struct WakePhraseCard: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        SettingsCard(title: "Wake phrases", footer: footer) {
            CardRow(divider: false) {
                Toggle(isOn: Binding(get: { prefs.listenForWakePhrases }, set: { turn($0) })) {
                    VStack(alignment: .leading, spacing: 1) {
                        Text("Listen for “Hey …”")
                        Text("The mic stays on while this is on, so macOS shows the mic indicator. It pauses while the screen is locked or asleep. What it hears is turned into words on this Mac and not kept.")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                .toggleStyle(.checkbox)
            } trailing: {
                if prefs.listenForWakePhrases, let fix = blocker {
                    Button(fix.button) { fix.action() }
                }
            }
            if prefs.listenForWakePhrases {
                CardRow(divider: false) {
                    Toggle(isOn: Binding(get: { prefs.wakeOnlyOnPower }, set: { prefs.wakeOnlyOnPower = $0 })) {
                        VStack(alignment: .leading, spacing: 1) {
                            Text("Only when plugged in")
                            Text(model.prefs.wakeOnlyOnPower && model.onBattery
                                 ? "Paused now: you're on battery."
                                 : "Saves battery: the open mic keeps the Mac's audio busy.")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                    }
                    .toggleStyle(.checkbox)
                } trailing: { EmptyView() }
            }
        }
    }

    private var footer: String {
        if prefs.listenForWakePhrases, let fix = blocker { return fix.why }
        return "Say “Hey Nef”, “Hey Yuri”, “Hey Ellie”, “Hey Amy” or “Hey Sunny”, or your own phrase below, and keep talking."
    }

    private var prefs: Preferences { model.prefs }

    /// What stops it listening, and how to fix it.
    private var blocker: (why: String, button: String, action: () -> Void)? {
        switch (model.speechPermission, model.permissions.state(.microphone)) {
        case (.denied, _):
            return ("Speech Recognition is off for Nefarith in System Settings.", "Open System Settings",
                    { NSWorkspace.shared.open(SpeechPermission.settingsURL) })
        case (.notAsked, _), (.asked, _):
            return ("Needs Speech Recognition to hear the phrase.", "Allow", { Task { await askSpeech() } })
        case (_, .denied):
            return ("The microphone is off for Nefarith in System Settings.", "Open System Settings",
                    { model.permissions.open(.microphone) })
        case (_, .notAsked), (_, .asked):
            return ("Needs the microphone.", "Allow", { Task { await model.permissions.request(.microphone) } })
        default:
            return nil
        }
    }

    /// Turning it on asks for what it needs, there and then.
    private func turn(_ on: Bool) {
        prefs.listenForWakePhrases = on
        guard on else { return }
        Task {
            if model.permissions.state(.microphone) == .notAsked { await model.permissions.request(.microphone) }
            if model.speechPermission == .notAsked { await askSpeech() }
        }
    }

    private func askSpeech() async {
        _ = await SpeechPermission.request()
        model.refreshSpeechPermission()
    }
}

/// What you can say to bring someone in, and your own phrase for each.
struct VoiceCommandsCard: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        SettingsCard(
            title: "Voice commands",
            footer: "Saying a name always works. Your own phrases are saved as memories, so each companion knows hers."
        ) {
            CardRow {
                VStack(alignment: .leading, spacing: 4) {
                    Text("Built in")
                    Text("“Hey Amy”  ·  “Can I talk to Yuri?”  ·  “Ellie, look at this”  ·  「ユリ、ちょっと見て」  ·  “Everyone, thoughts?”")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                        .textSelection(.enabled)
                }
            } trailing: { EmptyView() }
            ForEach(Array(Companion.allCases.enumerated()), id: \.element) { i, c in
                CardRow(divider: i < Companion.allCases.count - 1) {
                    HStack(spacing: Theme.Space.s) {
                        CompanionEmblem(companion: c, size: 24)
                        Text(c.shortName)
                    }
                } trailing: {
                    TextField("Your phrase for \(c.shortName)", text: Binding(
                        get: { model.profile.wakePhrases[c] ?? "" },
                        set: { model.profile.wakePhrases[c] = $0.isEmpty ? nil : $0 }),
                        prompt: Text(example(c)))
                        .textFieldStyle(.roundedBorder)
                        .labelsHidden()
                        .frame(width: 220)
                }
            }
        }
    }

    private func example(_ c: Companion) -> String {
        switch c {
        case .nef: "e.g. “Nef, you there?”"
        case .yuri: "e.g. “Sis, got a minute?”"
        case .capella: "e.g. “Ellie, finish this”"
        case .amethyst: "e.g. “Amy, quick question”"
        case .sonora: "e.g. “Sunny, draft this”"
        }
    }
}
