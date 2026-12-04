import Observation
import SwiftUI

enum SettingsSection: String, CaseIterable, Identifiable, Hashable {
    case general, chat, voice, shortcuts, permissions, appearance, services, setup

    var id: String { rawValue }

    var title: String {
        switch self {
        case .general: "General"
        case .chat: "Chat Model"
        case .voice: "Voice"
        case .shortcuts: "Shortcuts"
        case .permissions: "Permissions"
        case .appearance: "Appearance"
        case .services: "Hub & Voices"
        case .setup: "Setup & Help"
        }
    }

    var symbol: String {
        switch self {
        case .general: "gearshape.fill"
        case .chat: "bubble.left.and.text.bubble.right.fill"
        case .voice: "waveform"
        case .shortcuts: "command"
        case .permissions: "hand.raised.fill"
        case .appearance: "paintbrush.fill"
        case .services: "server.rack"
        case .setup: "questionmark.circle.fill"
        }
    }

    /// One line under the pane's title on what lives there.
    var subtitle: String {
        switch self {
        case .general: "Who you are, who greets you, and how Nefarith starts."
        case .chat: "The model the companions think with."
        case .voice: "How they sound, and how they hear you."
        case .shortcuts: "Keys that work from any app."
        case .permissions: "What Nefarith may use on this Mac."
        case .appearance: "Light or dark, and how they show what they're doing."
        case .services: "The hub and voices running on this Mac."
        case .setup: "The guide, the setup tour, and a check of your Mac."
        }
    }

    var tint: Color {
        switch self {
        case .general: .gray
        case .chat: .indigo
        case .voice: .pink
        case .shortcuts: .blue
        case .permissions: .orange
        case .appearance: .teal
        case .services: .green
        case .setup: .purple
        }
    }
}

@MainActor
@Observable
final class SettingsNavigation {
    var selection: SettingsSection = .general
}

/// Settings, laid out like System Settings: sections down the left, the pane on the right.
struct SettingsView: View {
    @Environment(AppModel.self) private var model
    @Environment(SettingsNavigation.self) private var nav
    let actions: AppDelegate

    var body: some View {
        @Bindable var nav = nav
        NavigationSplitView {
            List(selection: $nav.selection) {
                ForEach(SettingsSection.allCases) { section in
                    NavigationLink(value: section) {
                        Label {
                            Text(section.title)
                        } icon: {
                            SectionTile(section: section, size: 20)
                        }
                    }
                }
            }
            .scrollContentBackground(.hidden)
            .safeAreaInset(edge: .top, spacing: Theme.Space.s) { SidebarBrand() }
            .navigationSplitViewColumnWidth(min: 190, ideal: 210, max: 240)
        } detail: {
            ScrollView {
                VStack(alignment: .leading, spacing: Theme.Space.xl) {
                    PaneHeader(section: nav.selection)
                    pane(nav.selection)
                }
                .frame(maxWidth: 560, alignment: .leading)
                .padding(.horizontal, Theme.Space.xl)
                .padding(.top, Theme.Space.l)
                .padding(.bottom, Theme.Space.xxl)
                .frame(maxWidth: .infinity)
            }
            .navigationTitle(nav.selection.title)
            .toolbar(removing: .title)
            .toolbarBackgroundVisibility(.hidden, for: .windowToolbar)
        }
        // One sky behind the sidebar and the pane, so the window reads as one piece.
        .background { NightBackdrop(companion: model.onStage).ignoresSafeArea() }
        .task(id: model.profile.synced) {
            // Owner edits to name, birthday or phrases reach the hub's memories shortly after typing stops.
            guard !model.profile.synced, model.services.hub.isUp else { return }
            try? await Task.sleep(for: .seconds(1.5))
            await model.profile.sync()
        }
    }

    @ViewBuilder
    private func pane(_ section: SettingsSection) -> some View {
        switch section {
        case .general: GeneralPane(actions: actions)
        case .chat: BrainPanel()
        case .voice: VoicePane(actions: actions)
        case .shortcuts: ShortcutsPanel()
        case .permissions: PermissionsPanel(showSwitches: true)
        case .appearance: AppearancePane()
        case .services: ServicesPane(actions: actions)
        case .setup: SetupHelpPane(actions: actions)
        }
    }
}

/// The coloured square behind a section's symbol, as System Settings draws them.
private struct SectionTile: View {
    let section: SettingsSection
    var size: CGFloat = 20

    var body: some View {
        Image(systemName: section.symbol)
            .font(.system(size: size * 0.55, weight: .semibold))
            .foregroundStyle(.white)
            .frame(width: size, height: size)
            .background(section.tint.gradient, in: .rect(cornerRadius: size * 0.26, style: .continuous))
            .overlay {
                RoundedRectangle(cornerRadius: size * 0.26, style: .continuous)
                    .strokeBorder(LinearGradient(colors: [.white.opacity(0.35), .white.opacity(0)], startPoint: .top, endPoint: .center), lineWidth: 0.5)
            }
    }
}

/// The pane's title with its tile and one line on what's there, over the night sky.
private struct PaneHeader: View {
    let section: SettingsSection

    var body: some View {
        HStack(spacing: Theme.Space.m) {
            SectionTile(section: section, size: 40)
                .shadow(color: section.tint.opacity(0.35), radius: 8, y: 3)
            VStack(alignment: .leading, spacing: 2) {
                Text(section.title)
                    .font(.system(size: 24, weight: .bold, design: .rounded))
                    .accessibilityAddTraits(.isHeader)
                Text(section.subtitle)
                    .font(.callout)
                    .foregroundStyle(.secondary)
            }
        }
        .padding(.horizontal, Theme.Space.xs)
        .id(section)
        .transition(.opacity)
    }
}

/// The brand at the top of the sidebar: the bubble on a night tile, and who's here.
private struct SidebarBrand: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        HStack(spacing: 10) {
            ZStack {
                RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .fill(LinearGradient(colors: [Theme.nightRaised, Theme.night], startPoint: .top, endPoint: .bottom))
                RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .strokeBorder(model.onStage.glow.opacity(0.35), lineWidth: 0.75)
                BrandMark().padding(6)
            }
            .frame(width: 34, height: 34)
            VStack(alignment: .leading, spacing: 0) {
                Text("Nefarith").font(.system(.headline, design: .rounded))
                Text("\(model.onStage.shortName) is here").font(.caption).foregroundStyle(.secondary)
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, Theme.Space.m)
        .padding(.top, Theme.Space.xs)
        .accessibilityElement(children: .combine)
    }
}

// MARK: - General

private struct GeneralPane: View {
    @Environment(AppModel.self) private var model
    @Environment(SettingsNavigation.self) private var nav
    let actions: AppDelegate
    @State private var launchAtLogin = LaunchAtLogin.isEnabled
    @State private var loginError: String?

    var body: some View {
        @Bindable var prefs = model.prefs
        VStack(alignment: .leading, spacing: Theme.Space.l) {
            AtAGlance()

            VStack(alignment: .leading, spacing: Theme.Space.s) {
                SectionHeader("About you")
                ProfileFields()
                Text("Saved as memories so the companions know. Edit or delete them in the Memory panel.")
                    .font(.caption).foregroundStyle(.secondary).padding(.horizontal, Theme.Space.xs)
            }

            SettingsCard(title: "Who greets you first") {
                CompanionPicker(selection: $prefs.activeCompanion)
            }

            SettingsCard(title: "Startup", footer: loginError) {
                CardRow {
                    Text("Open at login")
                } trailing: {
                    Toggle("Open at login", isOn: $launchAtLogin).labelsHidden().toggleStyle(.flow)
                }
                CardRow {
                    VStack(alignment: .leading, spacing: 1) {
                        Text("Show in Dock")
                        Text("When off, Nefarith lives in the menu bar.").font(.caption).foregroundStyle(.secondary)
                    }
                } trailing: {
                    Toggle("Show in Dock", isOn: $prefs.showInDock).labelsHidden().toggleStyle(.flow)
                }
                CardRow(divider: false) {
                    VStack(alignment: .leading, spacing: 1) {
                        Text("Start the hub and voices with Nefarith")
                        Text("Turn off if you run them yourself with npm run dev.").font(.caption).foregroundStyle(.secondary)
                    }
                } trailing: {
                    Toggle("Start services", isOn: $prefs.superviseServices).labelsHidden().toggleStyle(.flow)
                }
            }

            SettingsCard(title: "Nefarith folder") {
                CardRow(divider: false) {
                    Text(model.repo?.path(percentEncoded: false) ?? "Not found")
                        .font(.callout)
                        .foregroundStyle(model.repo == nil ? .red : .secondary)
                        .lineLimit(1)
                        .truncationMode(.middle)
                        .textSelection(.enabled)
                } trailing: {
                    Button("Choose…", action: chooseFolder)
                }
            }
        }
        .onChange(of: launchAtLogin) { loginError = LaunchAtLogin.set(launchAtLogin) }
    }

    private func chooseFolder() {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.prompt = "Choose"
        panel.message = "Choose the Nefarith folder (the one with package.json and apps/)."
        guard panel.runModal() == .OK, let url = panel.url else { return }
        if Repo.isCheckout(url) {
            model.prefs.repoPath = url.path(percentEncoded: false)
        } else {
            loginError = "That folder isn't a Nefarith checkout."
        }
    }
}

/// The settings people come for, with their current state, one click from their pane.
private struct AtAGlance: View {
    @Environment(AppModel.self) private var model
    @Environment(SettingsNavigation.self) private var nav

    var body: some View {
        Grid(horizontalSpacing: Theme.Space.s, verticalSpacing: Theme.Space.s) {
            GridRow {
                tile(.chat, "Chat", chatState)
                tile(.voice, "Voice", voiceState)
            }
            GridRow {
                tile(.shortcuts, "Talk shortcut", model.prefs.talkShortcutEnabled ? model.prefs.talkShortcut.displayString : "Off")
                tile(.appearance, "Appearance", model.prefs.appearance.title)
            }
        }
    }

    private func tile(_ section: SettingsSection, _ title: String, _ value: String) -> some View {
        Button {
            nav.selection = section
        } label: {
            HStack(spacing: Theme.Space.m) {
                SectionTile(section: section, size: 28)
                VStack(alignment: .leading, spacing: 1) {
                    Text(title).font(.callout.weight(.medium))
                    Text(value).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                }
                Spacer(minLength: 0)
                Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(.tertiary)
            }
            .padding(Theme.Space.m)
            .cardSurface()
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(title): \(value)")
        .accessibilityHint("Opens \(section.title)")
    }

    private var chatState: String {
        let p = model.llm.active
        switch model.llm.result(p) {
        case .ok: return "\(p.title) · Connected"
        case .failed: return "\(p.title) · Needs attention"
        default:
            if !p.takesKey { return "\(p.title) · On this Mac" }
            if model.llm.keyStored[p] == true { return "\(p.title) · Key saved" }
            if p == .anthropic, model.llm.keyStored[.anthropic] != true, model.llm.inheritedAnthropic != .none { return "\(p.title) · Key from \(model.llm.inheritedAnthropic == .shell ? "shell" : ".env")" }
            return "\(p.title) · No key"
        }
    }

    private var voiceState: String {
        let pack = model.prefs.voicePack.title
        switch model.services.voice {
        case .running, .attached: return "\(pack) · Running"
        case .starting: return "\(pack) · Starting"
        case .failed: return "\(pack) · Off"
        case .stopped: return "\(pack) · Stopped"
        }
    }
}

// MARK: - Voice

private struct VoicePane: View {
    @Environment(AppModel.self) private var model
    let actions: AppDelegate

    var body: some View {
        @Bindable var prefs = model.prefs
        VStack(alignment: .leading, spacing: Theme.Space.l) {
            VoicesPanel()
            SettingsCard(title: "Speech recognition", footer: "Speech is turned into text on this Mac by Qwen3-ASR. Audio isn't kept.") {
                CardRow(divider: false) {
                    VStack(alignment: .leading, spacing: 1) {
                        Text("Status")
                        Text(sttDetail).font(.caption).foregroundStyle(.secondary)
                    }
                } trailing: {
                    Button("Restart Voices") { Task { await model.services.restartVoice(repo: model.repo) } }
                        .disabled(model.services.voice == .attached)
                        .help(model.services.voice == .attached ? "Started in Terminal; restart it there." : "")
                }
            }
        }
        .onChange(of: prefs.voicePack) {
            // The pack decides which engine the hub speaks with (a shared setting, applied
            // without restarting the hub) and whether the voice server loads Qwen.
            Task {
                try? await SharedSettings.update(["speech": prefs.voicePack.speechSlot])
                await model.services.restartVoice(repo: model.repo)
            }
        }
    }

    private var sttDetail: String {
        guard let h = model.services.voiceHealth else { return "Voices aren't running." }
        switch h.stt {
        case "ready": return "Ready"
        case "off": return "Off"
        case let s? where s.hasPrefix("failed"): return "Couldn't load. See the voice log."
        default: return "Loading…"
        }
    }
}

// MARK: - Appearance

private struct AppearancePane: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        @Bindable var prefs = model.prefs
        VStack(alignment: .leading, spacing: Theme.Space.l) {
            SettingsCard(title: "Windows") {
                CardRow(divider: false) {
                    Text("Appearance")
                } trailing: {
                    GlassSegments(options: AppearanceMode.allCases, selection: $prefs.appearance, label: \.title, systemImage: { mode in
                        switch mode {
                        case .system: "circle.lefthalf.filled"
                        case .light: "sun.max"
                        case .dark: "moon"
                        }
                    })
                    .frame(width: 300)
                    .accessibilityLabel("Appearance")
                }
            }

            SettingsCard(title: "While she's with you", footer: "Animations stop when Reduce Motion is on in System Settings → Accessibility.") {
                CardRow {
                    VStack(alignment: .leading, spacing: 1) {
                        Text("Show her state in the menu bar")
                        Text("A wave, lights or bars beside the icon while she listens, thinks or talks.").font(.caption).foregroundStyle(.secondary)
                    }
                } trailing: {
                    Toggle("Show her state in the menu bar", isOn: $prefs.animateMenuBar).labelsHidden().toggleStyle(.flow)
                }
                CardRow(divider: false) {
                    VStack(alignment: .leading, spacing: 1) {
                        Text("Show the listening pill")
                        Text("A small badge under the menu bar while you're in another app.").font(.caption).foregroundStyle(.secondary)
                    }
                } trailing: {
                    Toggle("Show the listening pill", isOn: $prefs.showListeningHUD).labelsHidden().toggleStyle(.flow)
                }
            }

            SettingsCard(title: "How they show what they're doing") {
                ListeningGallery()
            }
        }
    }
}

/// The presence mark in each companion's colour, live, with a switch to preview each state.
private struct ListeningGallery: View {
    @State private var phase: PresencePhase = .listening

    var body: some View {
        VStack(spacing: Theme.Space.m) {
            GlassSegments(options: [PresencePhase.listening, .thinking, .speaking], selection: $phase, label: { phase in
                switch phase {
                case .listening: "Listening"
                case .thinking: "Thinking"
                default: "Talking"
                }
            })
            .frame(maxWidth: 360)
            .accessibilityLabel("State")
            TimelineView(.animation(minimumInterval: 1.0 / 30)) { context in
                let t = context.date.timeIntervalSinceReferenceDate
                HStack(spacing: Theme.Space.m) {
                    ForEach(Array(Companion.allCases.enumerated()), id: \.element) { i, c in
                        VStack(spacing: 6) {
                            CompanionEmblem(companion: c, phase: phase, level: 0.3 + 0.3 * abs(sin(t * 1.7 + Double(i))), size: 56)
                            Text(c.shortName).font(.callout.weight(.medium))
                        }
                        .frame(maxWidth: .infinity)
                    }
                }
            }
        }
        .padding(.vertical, Theme.Space.s)
    }
}

// MARK: - Services

private struct ServicesPane: View {
    @Environment(AppModel.self) private var model
    let actions: AppDelegate

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Space.l) {
            SettingsCard(title: "Running on this Mac", footer: attachedNote) {
                CardRow {
                    VStack(alignment: .leading, spacing: 1) {
                        Text("Hub")
                        Text("Chat, memory and the stage. 127.0.0.1:8787").font(.caption).foregroundStyle(.secondary)
                    }
                } trailing: {
                    HStack {
                        StatusLabel(model.services.hub)
                        Button("Restart") { actions.restartHub() }
                            .disabled(model.services.hub == .attached || model.services.hub == .starting)
                    }
                }
                CardRow(divider: false) {
                    VStack(alignment: .leading, spacing: 1) {
                        Text("Voices")
                        Text("Speech and recognition. 127.0.0.1:8792").font(.caption).foregroundStyle(.secondary)
                    }
                } trailing: {
                    HStack {
                        StatusLabel(model.services.voice)
                        Button("Restart") { Task { await model.services.restartVoice(repo: model.repo) } }
                            .disabled(model.services.voice == .attached || model.services.voice == .starting)
                    }
                }
            }
            SettingsCard(title: "Troubleshooting") {
                CardRow {
                    Text("Logs")
                } trailing: {
                    Button("Show in Finder") { NSWorkspace.shared.open(ManagedProcess.logsDirectory) }
                }
                CardRow(divider: false) {
                    VStack(alignment: .leading, spacing: 1) {
                        Text("Rebuild the stage")
                        Text("After updating Nefarith, so the window shows the latest page.").font(.caption).foregroundStyle(.secondary)
                    }
                } trailing: {
                    Button("Rebuild") { rebuild() }
                }
            }
        }
    }

    private var attachedNote: String? {
        if model.services.hub == .attached || model.services.voice == .attached {
            return "Started in Terminal: Nefarith is using it as is. Keys saved here reach the hub only when Nefarith starts it."
        }
        return nil
    }

    private func rebuild() {
        let repo = model.repo
        Task {
            guard let repo, let npm = await Shell.which("npm") else { return }
            _ = await Shell.run(npm, ["run", "build"], cwd: repo, environment: await Shell.loginEnvironment(), timeout: 300)
            actions.restartHub()
        }
    }
}

// MARK: - Setup & help

private struct SetupHelpPane: View {
    @Environment(AppModel.self) private var model
    let actions: AppDelegate
    @State private var confirmSetup = false

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Space.l) {
            SettingsCard {
                CardRow {
                    VStack(alignment: .leading, spacing: 1) {
                        Text("Quick guide")
                        Text("A short tour of where things are.").font(.caption).foregroundStyle(.secondary)
                    }
                } trailing: {
                    Button("Show Guide") { actions.showGuide() }
                }
                CardRow(divider: false) {
                    VStack(alignment: .leading, spacing: 1) {
                        Text("Setup tour")
                        Text("Walk through setup again. Your keys, voices and memories stay.").font(.caption).foregroundStyle(.secondary)
                    }
                } trailing: {
                    Button("Run Setup Again…") { confirmSetup = true }
                        .confirmationDialog("Run setup again?", isPresented: $confirmSetup) {
                            Button("Run Setup") { actions.rerunSetup() }
                        } message: {
                            Text("The stage closes while you go through setup. Nothing you've saved is removed.")
                        }
                }
            }
            SettingsCard(title: "Your Mac") {
                ForEach(Array(model.machine.items.enumerated()), id: \.element.id) { i, item in
                    CheckRowView(item: item, last: i == model.machine.items.count - 1, fixing: model.machine.fixing == item.id) {
                        Task { _ = await model.machine.apply(item, repo: model.repo) }
                    }
                }
            }
            Button("Check Again") { Task { await model.machine.run(repo: model.repo) } }
                .disabled(model.machine.running)
        }
        .task { if model.machine.items.isEmpty { await model.machine.run(repo: model.repo) } }
    }
}
