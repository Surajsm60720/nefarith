import SwiftUI

/// Global shortcuts and voice commands. Used by setup and Settings → Shortcuts.
struct ShortcutsPanel: View {
    @Environment(AppModel.self) private var model
    var showVoiceCommands = true

    var body: some View {
        @Bindable var prefs = model.prefs
        // Keys on the left; what you say on the right.
        SettingsColumns {
            SettingsCard(title: "Talk", footer: refusedText) {
                CardRow(divider: false) {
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
            }

            WakePhraseCard()
                .settingsColumn(.trailing)

            SettingsCard(title: "Call someone in", footer: "Opens Nefarith with her on stage and starts listening.") {
                ForEach(Array(Companion.allCases.enumerated()), id: \.element) { i, c in
                    CardRow(divider: i < Companion.allCases.count - 1) {
                        HStack(spacing: Theme.Space.s) {
                            CompanionEmblem(companion: c, size: 24)
                            Text(c.fullName)
                        }
                    } trailing: {
                        ShortcutRecorder(shortcut: Binding(
                            get: { prefs.companionShortcuts[c] },
                            set: { prefs.companionShortcuts[c] = $0 }), placeholder: "Add Shortcut", onCommit: reregister)
                    }
                }
            }

            if showVoiceCommands {
                ShortNamesCard().settingsColumn(.trailing)
                VoiceCommandsCard().settingsColumn(.trailing)
            }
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
        let names = Companion.allCases.map { "“Hey \(model.profile.callName($0))”" }
        return "Say \(names.dropLast().joined(separator: ", ")) or \(names.last!), or your own phrase below, and keep talking."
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
                    Text("“Hey \(model.profile.callName(.amethyst))”  ·  “Can I talk to Yuri?”  ·  “\(model.profile.callName(.capella)), look at this”  ·  「ユリ、ちょっと見て」  ·  “Everyone, thoughts?”")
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
                        Text(c.fullName)
                    }
                } trailing: {
                    TextField("Your phrase for \(c.fullName)", text: Binding(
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
        let name = model.profile.callName(c)
        return switch c {
        case .nef: "e.g. “\(name), you there?”"
        case .yuri: "e.g. “Sis, got a minute?”"
        case .capella: "e.g. “\(name), finish this”"
        case .amethyst: "e.g. “\(name), quick question”"
        case .sonora: "e.g. “\(name), draft this”"
        }
    }
}

/// What the owner calls each companion for short. The app shows her full name; this name is
/// for talking: saying or typing it calls her in, and she answers to it. Every companion's name
/// is a `name.<id>` memory, her default until the owner picks another.
struct ShortNamesCard: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        SettingsCard(title: "What you call them", footer: "Say or type it to call her in. Her full name still works.") {
            ForEach(Array(Companion.allCases.enumerated()), id: \.element) { i, c in
                CardRow(divider: i < Companion.allCases.count - 1) {
                    HStack(spacing: Theme.Space.s) {
                        CompanionEmblem(companion: c, size: 24)
                        Text(c.fullName)
                    }
                } trailing: {
                    VStack(alignment: .trailing, spacing: 2) {
                        HStack(spacing: Theme.Space.xs) {
                            TextField("What you call \(c.fullName)", text: Binding(
                                get: { model.profile.shortNames[c] ?? "" },
                                set: { model.profile.shortNames[c] = String($0.prefix(OwnerProfile.shortNameLimit)) }),
                                prompt: Text(c.shortName))
                                .textFieldStyle(.roundedBorder)
                                .labelsHidden()
                                .frame(width: 160)
                            Button {
                                model.profile.shortNames[c] = c.shortName
                            } label: {
                                Image(systemName: "arrow.uturn.backward")
                            }
                            .buttonStyle(.borderless)
                            .help("Back to “\(c.shortName)”")
                            .accessibilityLabel("Call \(c.fullName) “\(c.shortName)” again")
                            .opacity(isDefault(c) ? 0 : 1)
                            .disabled(isDefault(c))
                        }
                        if let why = problem(c) {
                            Text(why)
                                .font(.caption)
                                .foregroundStyle(.red)
                                .frame(width: 186, alignment: .trailing)
                                .fixedSize(horizontal: false, vertical: true)
                                .accessibilityLabel("\(c.fullName): \(why)")
                        }
                    }
                }
            }
        }
        // Names set by asking her, or edited in Memory, show up here.
        .task {
            guard let list = await HubClient.activePreferences() else { return }
            model.profile.adoptHubShortNames(OwnerProfile.shortNames(in: list))
        }
    }

    private func isDefault(_ c: Companion) -> Bool {
        let typed = OwnerProfile.tidy(model.profile.shortNames[c] ?? "")
        return typed.isEmpty || OwnerProfile.fold(typed) == OwnerProfile.fold(c.shortName)
    }

    private func problem(_ c: Companion) -> String? {
        let names = model.profile.shortNames.mapValues(OwnerProfile.tidy).filter { $0.key != c && !$0.value.isEmpty }
        return OwnerProfile.problem(for: c, model.profile.shortNames[c] ?? "", names: names)
    }
}
