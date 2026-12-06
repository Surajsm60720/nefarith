import SwiftUI

// MARK: - Welcome

struct WelcomeStep: View {
    var body: some View {
        StepPage(
            title: "Welcome home",
            subtitle: "Five companions who live on your Mac. Talk or type to them, and they remember what matters to you."
        ) {
            CastRow()
                .padding(.vertical, Theme.Space.s)
            VStack(alignment: .leading, spacing: Theme.Space.m) {
                Fact(symbol: "lock.fill", title: "Private by default", text: "Keys and conversations stay on this Mac. Chat goes only to the model provider you pick.")
                Fact(symbol: "waveform", title: "Voices on your Mac", text: "Speech runs locally. The first download takes a few minutes.")
                Fact(symbol: "slider.horizontal.3", title: "Nothing is final", text: "Every choice here can be changed later in Settings.")
            }
            Text("Takes about five minutes.")
                .font(.callout)
                .foregroundStyle(.secondary)
        }
    }
}

/// The five of them, each listening in her own way, a little out of step.
private struct CastRow: View {
    var body: some View {
        TimelineView(.animation(minimumInterval: 1.0 / 30)) { context in
            let t = context.date.timeIntervalSinceReferenceDate
            HStack(spacing: Theme.Space.m) {
                ForEach(Array(Companion.allCases.enumerated()), id: \.element) { i, c in
                    VStack(spacing: 6) {
                        CompanionEmblem(companion: c, phase: .listening, level: 0.25 + 0.25 * sin(t * 0.9 + Double(i) * 1.3), size: 64)
                        Text(c.shortName)
                            .font(.system(.caption, design: .rounded).weight(.medium))
                            .foregroundStyle(.secondary)
                    }
                    .help(c.tagline)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel("\(c.shortName). \(c.tagline)")
                }
            }
        }
    }
}

private struct Fact: View {
    let symbol: String
    let title: String
    let text: String

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: Theme.Space.m) {
            Image(systemName: symbol)
                .foregroundStyle(.tint)
                .frame(width: 22)
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.headline)
                Text(text).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
        }
        .accessibilityElement(children: .combine)
    }
}

// MARK: - About you

struct AboutYouStep: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        StepPage(
            title: "What should they call you?",
            subtitle: "Both are optional. They're saved as memories, so the companions know them, and you can change them any time in Memory."
        ) {
            ProfileFields()
            SettingsCard(title: "Who greets you first") {
                CompanionPicker(selection: Bindable(model.prefs).activeCompanion)
            }
        }
    }
}

/// Name and birthday, shared by setup and Settings → General.
struct ProfileFields: View {
    @Environment(AppModel.self) private var model
    @State private var hasBirthday = false
    @State private var birthday = Calendar.current.date(from: DateComponents(year: 2000, month: 1, day: 1)) ?? .now

    var body: some View {
        @Bindable var profile = model.profile
        VStack(alignment: .leading, spacing: Theme.Space.m) {
        FloatingField(label: "Your name", text: $profile.name, prompt: "What they should call you", symbol: "person.fill", contentType: .givenName)
        SettingsCard {
            CardRow(divider: false) {
                Toggle("Birthday", isOn: $hasBirthday)
                    .toggleStyle(.checkbox)
            } trailing: {
                DatePicker("Birthday", selection: $birthday, displayedComponents: .date)
                    .labelsHidden()
                    .datePickerStyle(.field)
                    .disabled(!hasBirthday)
            }
        }
        }
        .onAppear {
            if let saved = model.profile.birthday { hasBirthday = true; birthday = saved }
        }
        .onChange(of: hasBirthday) { model.profile.birthday = hasBirthday ? birthday : nil }
        .onChange(of: birthday) { if hasBirthday { model.profile.birthday = birthday } }
    }
}

/// Five companions as selectable cards. A mark moves only while the pointer is on her or
/// for a moment after she's picked, so an open Settings window costs nothing at rest.
struct CompanionPicker: View {
    @Binding var selection: Companion
    @State private var hovered: Companion?
    @State private var greeting: Companion?

    var body: some View {
        HStack(spacing: Theme.Space.s) {
            ForEach(Companion.allCases) { c in
                Button {
                    withAnimation(Theme.snap) { selection = c }
                    greeting = c
                } label: {
                    VStack(spacing: 6) {
                        CompanionEmblem(companion: c, phase: hovered == c || greeting == c ? .listening : .idle, level: 0.35, size: 40)
                        Text(c.shortName).font(.callout.weight(selection == c ? .semibold : .regular))
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, Theme.Space.s)
                    .background {
                        RoundedRectangle(cornerRadius: Theme.Radius.control)
                            .fill(selection == c ? Color.accentColor.opacity(0.12) : .clear)
                    }
                    .overlay {
                        RoundedRectangle(cornerRadius: Theme.Radius.control)
                            .strokeBorder(selection == c ? Color.accentColor : .clear, lineWidth: 1.5)
                    }
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .onHover { hovered = $0 ? c : (hovered == c ? nil : hovered) }
                .help(c.tagline)
                .accessibilityLabel(c.shortName)
                .accessibilityHint(c.tagline)
                .accessibilityAddTraits(selection == c ? .isSelected : [])
            }
        }
        .padding(.vertical, 4)
        .task(id: greeting) {
            guard greeting != nil else { return }
            try? await Task.sleep(for: .seconds(2.5))
            if !Task.isCancelled { greeting = nil }
        }
    }
}

// MARK: - Machine

struct MachineStep: View {
    @Environment(AppModel.self) private var model
    @State private var fixError: String?

    var body: some View {
        StepPage(
            title: "Checking your Mac",
            subtitle: "Nefarith runs a small server and local voices. Here's what it found."
        ) {
            SettingsCard {
                ForEach(Array(model.machine.items.enumerated()), id: \.element.id) { i, item in
                    CheckRowView(item: item, last: i == model.machine.items.count - 1, fixing: model.machine.fixing == item.id) {
                        Task { fixError = await model.machine.apply(item, repo: model.repo) }
                    }
                }
            }
            if let fixError {
                Text(fixError)
                    .font(.caption.monospaced())
                    .foregroundStyle(.red)
                    .textSelection(.enabled)
                    .lineLimit(6)
            }
            HStack {
                Button("Check Again") { Task { await model.machine.run(repo: model.repo) } }
                    .disabled(model.machine.running)
                if let repo = model.repo {
                    Text(repo.path(percentEncoded: false))
                        .font(.caption)
                        .foregroundStyle(.tertiary)
                        .lineLimit(1)
                        .truncationMode(.middle)
                }
            }
        }
        .task { await model.machine.run(repo: model.repo) }
    }
}

struct CheckRowView: View {
    let item: CheckItem
    let last: Bool
    let fixing: Bool
    let onFix: () -> Void

    var body: some View {
        CardRow(divider: !last) {
            VStack(alignment: .leading, spacing: 2) {
                Text(item.title)
                Text(item.detail).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
        } trailing: {
            HStack(spacing: Theme.Space.s) {
                if let fix = item.fix {
                    switch fix {
                    case .command(let label, let exe, let args):
                        Button(fixing ? "Working…" : label, action: onFix)
                            .disabled(fixing)
                            .help("Runs \(([exe] + args).joined(separator: " ")) in the Nefarith folder")
                    case .link(let label, let url):
                        Link(label, destination: url)
                    case .hint(let text):
                        Text(text).font(.caption).foregroundStyle(.secondary).textSelection(.enabled)
                    }
                }
                statusIcon
            }
        }
    }

    @ViewBuilder
    private var statusIcon: some View {
        switch item.status {
        case .checking: ProgressView().controlSize(.small)
        case .ok: Image(systemName: "checkmark.circle.fill").foregroundStyle(.green)
        case .warning: Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
        case .failed: Image(systemName: "xmark.circle.fill").foregroundStyle(.red)
        }
    }
}

// MARK: - Voices

struct VoicesStep: View {
    var body: some View {
        StepPage(
            title: "Give them voices",
            subtitle: "Voices and speech recognition run on your Mac. Pick a set; you can keep going while it downloads."
        ) {
            VoicesPanel()
        }
    }
}

// MARK: - Brain

struct BrainStep: View {
    var body: some View {
        StepPage(
            title: "Choose a chat model",
            subtitle: "The model is how the companions think. Your key stays in your Mac's keychain."
        ) {
            BrainPanel()
        }
    }
}

// MARK: - Speaking

struct SpeechStep: View {
    var body: some View {
        StepPage(
            title: "Talking and listening",
            subtitle: "Whether they read replies out loud, and whether you'll talk to them or mostly type."
        ) {
            SpeechPanel()
        }
    }
}

// MARK: - Language

struct LanguageStep: View {
    var body: some View {
        StepPage(
            title: "Language",
            subtitle: "They speak English and Japanese. Pick what they reply in."
        ) {
            LanguagePanel()
        }
    }
}

// MARK: - Permissions

struct PermissionsStep: View {
    var body: some View {
        StepPage(
            title: "Permissions",
            subtitle: "Only the microphone is needed to talk. Allow the rest now or when a feature first asks; each can be turned off later."
        ) {
            PermissionsPanel()
        }
    }
}

// MARK: - Shortcuts

struct ShortcutsStep: View {
    var body: some View {
        StepPage(
            title: "Call them from anywhere",
            subtitle: "A shortcut opens Nefarith and starts listening, whatever app you're in."
        ) {
            ShortcutsPanel()
        }
    }
}

// MARK: - Privacy

struct PrivacyStep: View {
    @Environment(AppModel.self) private var model
    @State private var launchAtLogin = LaunchAtLogin.isEnabled
    @State private var loginError: String?

    var body: some View {
        @Bindable var prefs = model.prefs
        StepPage(
            title: "Your data stays here",
            subtitle: "Conversations and memories are kept in a database on this Mac. Nothing is uploaded except the messages sent to your chat model."
        ) {
            SettingsCard(title: "Where it lives") {
                CardRow {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Conversations and memories")
                        Text(dataPath).font(.caption).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle)
                    }
                } trailing: {
                    Button("Show in Finder") { reveal() }
                }
                CardRow(divider: false) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("API keys")
                        Text("In your login keychain, under “Nefarith”.").font(.caption).foregroundStyle(.secondary)
                    }
                } trailing: { EmptyView() }
            }
            SettingsCard(title: "How it runs", footer: loginError) {
                CardRow {
                    Text("Open at login")
                } trailing: {
                    Toggle("Open at login", isOn: $launchAtLogin).labelsHidden().toggleStyle(.flow)
                }
                CardRow(divider: false) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Show in Dock")
                        Text("When off, Nefarith lives in the menu bar.").font(.caption).foregroundStyle(.secondary)
                    }
                } trailing: {
                    Toggle("Show in Dock", isOn: $prefs.showInDock).labelsHidden().toggleStyle(.flow)
                }
            }
        }
        .onChange(of: launchAtLogin) { loginError = LaunchAtLogin.set(launchAtLogin) }
    }

    private var dataPath: String {
        model.repo?.appending(path: "data/nefarith.sqlite").path(percentEncoded: false) ?? "data/nefarith.sqlite"
    }

    private func reveal() {
        guard let repo = model.repo else { return }
        let db = repo.appending(path: "data/nefarith.sqlite")
        if FileManager.default.fileExists(atPath: db.path) {
            NSWorkspace.shared.activateFileViewerSelecting([db])
        } else {
            NSWorkspace.shared.open(repo.appending(path: "data"))
        }
    }
}

// MARK: - Connectors

/// The hub's connectors with a switch each. Everything starts off; tokens are added later in
/// Settings › Connectors. With the hub not running yet, a calm note instead.
struct ConnectorsStep: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        StepPage(
            title: "Connectors",
            subtitle: "Services they can read from, like your anime list or GitHub. Everything starts off. Turn on what you want; add tokens later in Settings › Connectors."
        ) {
            ConnectorSwitches(connectors: model.connectors)
        }
        .task(id: model.services.hub.isUp) { await model.connectors.refresh() }
    }
}

/// One row per connector: name, blurb, status and its switch.
struct ConnectorSwitches: View {
    let connectors: ConnectorsModel

    var body: some View {
        switch connectors.load {
        case .loaded:
            if let list = connectors.list, !list.connectors.isEmpty {
                let master = connectors.master
                SettingsCard(footer: master?.on == false ? "Connectors are turned off. Turn them on in Settings › Connectors." : connectors.problem) {
                    ForEach(Array(list.connectors.enumerated()), id: \.element.id) { i, connector in
                        CardRow(divider: i < list.connectors.count - 1) {
                            VStack(alignment: .leading, spacing: 1) {
                                Text(connector.name)
                                Text(connector.blurb).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                                if connectors.isEnabled(connector), connector.status != "ready" {
                                    ConnectorStatus(connector: connector).font(.caption)
                                }
                            }
                        } trailing: {
                            Toggle(
                                connector.name,
                                isOn: Binding(get: { connectors.isEnabled(connector) }, set: { on in Task { await connectors.setEnabled(connector, on) } })
                            )
                            .labelsHidden()
                            .toggleStyle(.flow)
                            .disabled(master?.on == false)
                        }
                    }
                }
            } else {
                placeholder("Nothing to connect yet", "Connectors the hub adds show up in the window's Connectors tab.")
            }
        case .unreachable:
            placeholder("They'll be here once Nefarith is running", "Turn them on later in the window's Connectors tab.")
        case .idle, .loading:
            ProgressView().controlSize(.small).frame(maxWidth: .infinity)
        }
    }

    private func placeholder(_ title: String, _ text: String) -> some View {
        SettingsCard {
            CardRow(divider: false) {
                HStack(alignment: .firstTextBaseline, spacing: Theme.Space.m) {
                    Image(systemName: "cable.connector").foregroundStyle(.secondary).frame(width: 22)
                    VStack(alignment: .leading, spacing: 1) {
                        Text(title)
                        Text(text).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    }
                }
            } trailing: { EmptyView() }
        }
    }
}

// MARK: - Ready

struct ReadyStep: View {
    @Environment(AppModel.self) private var model
    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        let companion = model.prefs.activeCompanion
        ScrollView {
            OutcomeStamp(
                outcome: outcome,
                successFill: Theme.night,
                failureFill: .orange,
                ink: colorScheme == .dark ? companion.glow : companion.accent,
                size: 112
            ) {
                ListeningAnimation(companion: companion, phase: .listening, level: 0.4)
            } copy: {
                VStack(spacing: 6) {
                    Text(title)
                        .font(.largeTitle.weight(.semibold))
                    Text(subtitle)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .frame(maxWidth: 420)
            } below: {
                VStack(spacing: Theme.Space.m) {
                    statusCard
                    if case .failed = model.services.hub {
                        HStack {
                            Button("Show Logs") { NSWorkspace.shared.open(ManagedProcess.logsDirectory) }
                            Button("Try Again") { Task { await model.services.startAll(repo: model.repo) } }
                                .buttonStyle(.glassProminent)
                        }
                    }
                }
                .frame(maxWidth: 420)
            }
            .padding(.horizontal, Theme.Space.xxl)
            .padding(.top, 56)
            .padding(.bottom, Theme.Space.l)
        }
        .scrollBounceBehavior(.basedOnSize)
        .task {
            if !model.services.hub.isUp { await model.services.startAll(repo: model.repo) }
        }
        .task(id: model.services.hub.isUp) {
            if model.services.hub.isUp { await model.profile.sync() }
        }
    }

    private var outcome: StampOutcome {
        if model.services.hub.isUp { return .success }
        if case .failed = model.services.hub { return .failure }
        return .waiting
    }

    private var title: String {
        switch outcome {
        case .success: "\(model.prefs.activeCompanion.shortName) is ready"
        case .failure: "The hub didn't start"
        case .waiting: "Starting up"
        }
    }

    private var subtitle: String {
        switch outcome {
        case .success: "Everything's running. Voices still loading finish in the background."
        case .failure: "Chat needs the hub. The log says what went wrong."
        case .waiting: "Starting the server and voices. Chat works as soon as the hub is running."
        }
    }

    private var statusCard: some View {
        SettingsCard {
            CardRow {
                Text("Hub")
            } trailing: {
                StatusLabel(model.services.hub)
            }
            CardRow {
                Text("Voices")
            } trailing: {
                StatusLabel(model.services.voice, upText: voiceText)
            }
            CardRow(divider: false) {
                Text("Your details")
            } trailing: {
                if model.profile.name.isEmpty && model.profile.birthday == nil && model.profile.wakePhrases.isEmpty {
                    StatusLabel(text: "Skipped", tone: .neutral)
                } else if model.profile.synced {
                    StatusLabel(text: "Saved as memories", tone: .ok)
                } else if let error = model.profile.syncError {
                    StatusLabel(text: error, tone: .failed)
                } else {
                    StatusLabel(text: "Waiting for the hub", tone: .busy)
                }
            }
        }
    }

    private var voiceText: String {
        guard let h = model.services.voiceHealth else { return "Running" }
        if h.qwenReady && h.sttReady { return "Ready" }
        if h.sttReady { return "Ready (expressive voices loading)" }
        return "Loading models…"
    }
}
