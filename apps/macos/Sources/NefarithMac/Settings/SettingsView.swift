import Observation
import SwiftUI

enum SettingsSection: String, CaseIterable, Identifiable, Hashable {
    case general, chat, voice, shortcuts, permissions, connectors, phones, appearance, services, setup

    var id: String { rawValue }

    var title: String {
        switch self {
        case .general: "General"
        case .chat: "Chat Model"
        case .voice: "Voice"
        case .shortcuts: "Shortcuts"
        case .permissions: "Permissions"
        case .connectors: "Connections"
        case .phones: "iPhone"
        case .appearance: "Appearance"
        case .services: "Hub & Voices"
        case .setup: "Setup & Help"
        }
    }

    /// A plain SF Symbol, drawn monochrome: no coloured tiles. Where the iPhone app has the same
    /// row it's the iPhone's symbol (speaker.wave.2 for Voice, iphone); the rest are the Mac's own.
    var symbol: String {
        switch self {
        case .general: "gearshape"
        case .chat: "bubble.left.and.text.bubble.right.fill"
        case .voice: "speaker.wave.2"
        case .shortcuts: "command"
        case .permissions: "hand.raised.fill"
        case .connectors: "powerplug"
        case .phones: "iphone"
        case .appearance: "circle.lefthalf.filled"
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
        case .shortcuts: "Keys, phrases, and the names you call them."
        case .permissions: "What Nefarith may use on this Mac."
        case .connectors: "Services they can use, and the accounts you sign in with."
        case .phones: "Talk to them from your iPhone."
        case .appearance: "Light or dark, and how they show what they're doing."
        case .services: "The hub and voices running on this Mac."
        case .setup: "The guide, the setup tour, and a check of your Mac."
        }
    }
}

@MainActor
@Observable
final class SettingsNavigation {
    var selection: SettingsSection = .general
    /// Pages opened inside Connections (the Connectors list, a connector), and the ones gone back from.
    var history = PageHistory<ConnectionsRoute>()
    /// A two-finger swipe back or forward, while the fingers are on the trackpad and it settles.
    var swipe: PageSwipe?

    /// The pages open inside Connections; empty at its first page.
    var connections: [ConnectionsRoute] { history.path }

    /// Opens a section at its first page.
    func show(_ section: SettingsSection) {
        selection = section
        history = PageHistory()
        swipe = nil
    }

    func canGo(_ move: PageMove) -> Bool { connectionsPath(after: move) != nil }

    /// The pages a move would show inside Connections, or nil when there's nowhere to go.
    func connectionsPath(after move: PageMove) -> [ConnectionsRoute]? {
        selection == .connectors ? history.path(after: move) : nil
    }

    /// Back or forward from a button, a key, a mouse button or a three-finger swipe. Ignored while
    /// a two-finger swipe is moving the page, which settles the move itself.
    func go(_ move: PageMove) {
        guard selection == .connectors, swipe == nil else { return }
        history.go(move)
    }

    /// A swipe settled. The page is already where the move puts it, so the switch isn't animated again.
    func finishSwipe(_ move: PageMove, completed: Bool) {
        var transaction = Transaction()
        transaction.disablesAnimations = true
        withTransaction(transaction) {
            swipe = nil
            if completed { go(move) }
        }
    }
}

/// Settings, laid out like System Settings: sections down the left, the pane on the right.
struct SettingsView: View {
    @Environment(AppModel.self) private var model
    @Environment(SettingsNavigation.self) private var nav
    let actions: AppDelegate
    @State private var scroll = ScrollPosition(edge: .top)

    var body: some View {
        @Bindable var nav = nav
        NavigationSplitView {
            SettingsSidebar()
                .safeAreaInset(edge: .top, spacing: Theme.Space.m) { SidebarBrand() }
            .navigationSplitViewColumnWidth(min: 200, ideal: 220, max: 260)
        } detail: {
            SwipeStage {
                ScrollView {
                    PaneColumn {
                        // A page inside Connections brings its own back button and title.
                        if nav.selection != .connectors || nav.connections.isEmpty {
                            PaneHeader(section: nav.selection)
                        }
                        pane(nav.selection)
                    }
                }
                // A page opened inside Connections starts at its top.
                .scrollPosition($scroll)
                .onChange(of: nav.connections) { scroll.scrollTo(edge: .top) }
            } page: { route in
                // The page a swipe uncovers, as it will look at its top.
                PaneColumn {
                    if route == nil { PaneHeader(section: .connectors) }
                    ConnectionsPage(route: route, connectors: model.connectors, open: { _ in }, back: {}, preview: true)
                }
            }
            .navigationTitle(nav.selection.title)
            .toolbar(removing: .title)
            .toolbarBackgroundVisibility(.hidden, for: .windowToolbar)
        }
        // One sky behind the sidebar and the pane, so the window reads as one piece.
        .background { NightBackdrop(companion: model.onStage).ignoresSafeArea() }
        // Prominent buttons and sliders in her teal, not the system accent.
        .tint(Theme.herControl)
        .task(id: model.profile.revision) {
            // Owner edits to name, birthday, phrases or names reach the hub's memories 1.5 s after
            // typing stops: each keystroke restarts the wait. The send itself isn't cut short by a
            // later keystroke; `sync` goes again if something changed while it ran.
            guard !model.profile.synced, model.services.hub.isUp else { return }
            do { try await Task.sleep(for: .seconds(1.5)) } catch { return }
            Task { await model.profile.sync() }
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
        case .connectors: ConnectorsPane()
        case .phones: PhonesPane()
        case .appearance: AppearancePane()
        case .services: ServicesPane(actions: actions)
        case .setup: SetupHelpPane(actions: actions)
        }
    }
}

/// A pane's content, centred: one column up to 620 points, or two once the window has room
/// (`SettingsColumns`), up to about 1180 so a full-screen window still reads as columns, not a
/// stretched line. Tells the pane which it got (`settingsWide`).
private struct PaneColumn<Content: View>: View {
    @ViewBuilder let content: Content
    @State private var width: CGFloat = 0

    var body: some View {
        let inner = max(0, width - Theme.Space.xl * 2)
        let wide = SettingsColumns.isWide(min(inner, SettingsColumns.maxWide))
        VStack(alignment: .leading, spacing: Theme.Space.xl) { content }
            .environment(\.settingsWide, wide)
            .frame(maxWidth: wide ? SettingsColumns.maxWide : SettingsColumns.maxNarrow, alignment: .leading)
            .padding(.horizontal, Theme.Space.xl)
            .padding(.top, Theme.Space.l)
            .padding(.bottom, Theme.Space.xxl)
            .frame(maxWidth: .infinity)
            .onGeometryChange(for: CGFloat.self, of: { $0.size.width }) { width = $0 }
    }
}

/// The sections down the left. Drawn rather than a `List`, so the selection can be a quiet
/// glass highlight in her colour instead of the system-blue pill. Keeps the list's keyboard
/// behaviour: Tab focuses it, the arrows, Home and End move the selection, and typing a
/// letter jumps to the first section that starts with it. VoiceOver reads each row as a
/// button and the current one as selected.
struct SettingsSidebar: View {
    @Environment(AppModel.self) private var model
    @Environment(SettingsNavigation.self) private var nav
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @FocusState private var focused: Bool
    @Namespace private var highlight

    var body: some View {
        ScrollView {
            VStack(spacing: 2) {
                ForEach(SettingsSection.allCases) { section in
                    SidebarRow(
                        section: section,
                        selected: nav.selection == section,
                        emphasized: focused,
                        highlight: highlight
                    ) {
                        select(section)
                        focused = true
                    }
                }
            }
            .padding(.horizontal, 10)
            .padding(.bottom, Theme.Space.s)
        }
        .scrollIndicators(.never)
        .focusable()
        .focused($focused)
        .focusEffectDisabled()
        .defaultFocus($focused, true)
        .onKeyPress(.upArrow) { step(-1) }
        .onKeyPress(.downArrow) { step(1) }
        .onKeyPress(.home) { jump(to: SettingsSection.allCases.first) }
        .onKeyPress(.end) { jump(to: SettingsSection.allCases.last) }
        .onKeyPress(characters: .letters) { press in
            // ⌘S and friends belong to the menus, never to the jump.
            guard press.modifiers.subtracting(.shift).isEmpty else { return .ignored }
            let letter = press.characters.lowercased()
            let matches = SettingsSection.allCases.filter { $0.title.lowercased().hasPrefix(letter) }
            guard !matches.isEmpty else { return .ignored }
            // Typing the same letter again moves on to the next section that starts with it.
            let next = matches.firstIndex(of: nav.selection).map { matches[($0 + 1) % matches.count] } ?? matches[0]
            return jump(to: next)
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Settings sections")
    }

    private func select(_ section: SettingsSection) {
        // Clicking the section you're in goes back to its first page, as in System Settings.
        guard section != nav.selection else {
            nav.show(section)
            return
        }
        withAnimation(reduceMotion ? nil : .spring(duration: 0.3, bounce: 0.12)) { nav.show(section) }
    }

    private func step(_ delta: Int) -> KeyPress.Result {
        let all = SettingsSection.allCases
        guard let i = all.firstIndex(of: nav.selection) else { return .ignored }
        return jump(to: all[min(max(i + delta, 0), all.count - 1)])
    }

    private func jump(to section: SettingsSection?) -> KeyPress.Result {
        guard let section else { return .ignored }
        select(section)
        return .handled
    }
}

/// One section in the sidebar: its symbol, plain and monochrome, and its title; a hover wash; and
/// when selected a pane of glass in her teal that slides from row to row, with the symbol lit in
/// it. Brighter while the sidebar has keyboard focus, like a list's selection in the key window.
private struct SidebarRow: View {
    let section: SettingsSection
    let selected: Bool
    let emphasized: Bool
    let highlight: Namespace.ID
    let action: () -> Void

    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.colorSchemeContrast) private var contrast
    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            HStack(spacing: 10) {
                Image(systemName: section.symbol)
                    .font(.system(size: 14, weight: .regular))
                    .foregroundStyle(selected ? AnyShapeStyle(Theme.her(colorScheme)) : AnyShapeStyle(.secondary))
                    .frame(width: 20)
                    .accessibilityHidden(true)
                Text(section.title)
                    .font(.system(size: 13, weight: selected ? .medium : .regular))
                    .foregroundStyle(.primary)
                    .lineLimit(1)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 8)
            .frame(height: 32)
            .background {
                if selected {
                    selection.matchedGeometryEffect(id: "selection", in: highlight)
                } else if hovering {
                    RoundedRectangle(cornerRadius: 8, style: .continuous)
                        .fill(Color.primary.opacity(colorScheme == .dark ? 0.07 : 0.05))
                }
            }
            .contentShape(.rect(cornerRadius: 8))
        }
        .buttonStyle(SidebarPress())
        .focusable(false)
        .onHover { hovering = $0 }
        .animation(.easeOut(duration: 0.12), value: hovering)
        // The custom button style drops the label the content would give; name it outright.
        .accessibilityLabel(section.title)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    private var selection: some View {
        let dark = colorScheme == .dark
        let high = contrast == .increased
        let tint = Theme.her(colorScheme)
        let shape = RoundedRectangle(cornerRadius: 8, style: .continuous)
        let fill = high ? 0.26 : (dark ? (emphasized ? 0.2 : 0.14) : (emphasized ? 0.15 : 0.1))
        return ZStack {
            shape.fill(tint.opacity(fill))
            shape.strokeBorder(
                high ? AnyShapeStyle(tint) : AnyShapeStyle(tint.opacity(dark ? (emphasized ? 0.45 : 0.28) : (emphasized ? 0.3 : 0.18))),
                lineWidth: high ? 1 : 0.5)
        }
    }
}

/// A row sinks a hair under the pointer, the way a sidebar row answers a click.
private struct SidebarPress: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .opacity(configuration.isPressed ? 0.75 : 1)
            .animation(.easeOut(duration: 0.08), value: configuration.isPressed)
    }
}

/// The pane's title with its symbol in her teal and one line on what's there, over the night sky.
private struct PaneHeader: View {
    let section: SettingsSection

    var body: some View {
        PaneTitle(symbol: section.symbol, title: section.title, subtitle: section.subtitle)
            .id(section)
            .transition(.opacity)
    }
}

/// A page's title: a plain symbol in her teal, the title, and one line under it. Panes and the pages
/// inside Connections use it.
struct PaneTitle: View {
    let symbol: String
    let title: String
    let subtitle: String
    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        HStack(alignment: .center, spacing: Theme.Space.m) {
            Image(systemName: symbol)
                .font(.system(size: 26, weight: .regular))
                .foregroundStyle(Theme.her(colorScheme))
                .frame(width: 36)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(.system(size: 22, weight: .bold))
                    .accessibilityAddTraits(.isHeader)
                Text(subtitle)
                    .font(.callout)
                    .foregroundStyle(.secondary)
            }
        }
        .padding(.horizontal, Theme.Space.xs)
    }
}

/// Who's here, at the top of the sidebar: her mark on a night disc lit from above in her colour,
/// "Nefarith is here", and whether the hub and voices are running.
struct SidebarBrand: View {
    @Environment(AppModel.self) private var model
    @Environment(\.colorSchemeContrast) private var contrast

    var body: some View {
        let her = model.onStage
        HStack(spacing: 10) {
            ZStack {
                Circle().fill(LinearGradient(colors: [Theme.nightRaised, Theme.night], startPoint: .top, endPoint: .bottom))
                // Her light rising behind the bubble.
                Circle().fill(RadialGradient(colors: [her.glow.opacity(0.4), her.glow.opacity(0)], center: .top, startRadius: 0, endRadius: 24))
                BrandMark().padding(8)
                Circle().strokeBorder(
                    LinearGradient(colors: [her.glow.opacity(contrast == .increased ? 0.9 : 0.5), .white.opacity(0.06)], startPoint: .top, endPoint: .bottom),
                    lineWidth: 0.75)
            }
            .frame(width: 34, height: 34)
            .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 1) {
                Text("\(her.fullName) is here")
                    .font(.system(size: 13, weight: .semibold))
                    .lineLimit(1)
                Text(servicesLine)
                    .font(.system(size: 11.5))
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 18)
        .padding(.top, Theme.Space.xs)
        .padding(.bottom, Theme.Space.xs)
        .animation(.easeInOut(duration: 0.4), value: her)
        .accessibilityElement(children: .combine)
    }

    /// The hub and voices in a few words, as the menu bar popover says them.
    private var servicesLine: String {
        let hub = model.services.hub, voice = model.services.voice
        if hub == .starting || voice == .starting { return "Starting…" }
        switch (hub.isUp, voice.isUp) {
        case (true, true): return "Hub and voices running"
        case (true, false): return "Hub running, voices off"
        case (false, true): return "Voices running, hub off"
        case (false, false): return "Hub and voices off"
        }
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
        SettingsColumns {
            AtAGlance()
                .settingsColumn(.span)

            VStack(alignment: .leading, spacing: Theme.Space.s) {
                SectionHeader("About you")
                ProfileFields()
                Text("Saved as memories so the companions know. Edit or delete them in the Memory panel.")
                    .font(.caption).foregroundStyle(.secondary).padding(.horizontal, Theme.Space.xs)
            }

            SettingsCard(title: "Who greets you first") {
                CompanionPicker(selection: $prefs.activeCompanion)
            }

            LanguagePanel()
                .settingsColumn(.trailing)

            SettingsCard(title: "Startup", footer: loginError) {
                CardRow {
                    BadgeLabel(symbol: "power", title: "Open at login")
                } trailing: {
                    Toggle("Open at login", isOn: $launchAtLogin).labelsHidden().toggleStyle(.flow)
                }
                CardRow {
                    BadgeLabel(symbol: "dock.rectangle", title: "Show in Dock", detail: "When off, Nefarith lives in the menu bar.")
                } trailing: {
                    Toggle("Show in Dock", isOn: $prefs.showInDock).labelsHidden().toggleStyle(.flow)
                }
                CardRow(divider: false) {
                    BadgeLabel(symbol: "server.rack", title: "Start the hub and voices with Nefarith", detail: "Turn off if you run them yourself with npm run dev.")
                } trailing: {
                    Toggle("Start services", isOn: $prefs.superviseServices).labelsHidden().toggleStyle(.flow)
                }
            }
            .settingsColumn(.trailing)

            SettingsCard(title: "Nefarith folder") {
                CardRow(divider: false) {
                    HStack(spacing: Theme.Space.m) {
                        RowBadge(symbol: "folder")
                        Text(model.repo?.path(percentEncoded: false) ?? "Not found")
                            .font(.callout)
                            .foregroundStyle(model.repo == nil ? .red : .secondary)
                            .lineLimit(1)
                            .truncationMode(.middle)
                            .textSelection(.enabled)
                    }
                } trailing: {
                    Button("Choose…", action: chooseFolder)
                }
            }
            .settingsColumn(.trailing)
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

    @Environment(\.settingsWide) private var wide

    var body: some View {
        // Two by two in one column; four across once there's room for two.
        Grid(horizontalSpacing: Theme.Space.s, verticalSpacing: Theme.Space.s) {
            if wide {
                GridRow { chat; voice; talk; appearance }
            } else {
                GridRow { chat; voice }
                GridRow { talk; appearance }
            }
        }
    }

    private var chat: some View { tile(.chat, "Chat", chatState) }
    private var voice: some View { tile(.voice, "Voice", voiceState) }
    private var talk: some View {
        tile(.shortcuts, "Talk shortcut", model.prefs.talkShortcutEnabled ? model.prefs.talkShortcut.displayString : "Off")
    }
    private var appearance: some View { tile(.appearance, "Appearance", model.prefs.appearance.title) }

    private func tile(_ section: SettingsSection, _ title: String, _ value: String) -> some View {
        Button {
            nav.show(section)
        } label: {
            HStack(spacing: Theme.Space.m) {
                RowBadge(symbol: section.symbol, size: 30)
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
        if model.services.voiceRestart != nil { return "Restarting" }
        switch model.services.voice {
        case .running, .attached: return "Running"
        case .starting: return "Starting"
        case .failed: return "Off"
        case .stopped: return "Stopped"
        }
    }
}

// MARK: - Voice

/// "Talk over her to interrupt", in Settings › Voice.
struct TalkOverCard: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        @Bindable var prefs = model.prefs
        SettingsCard(
            title: "Talking over her",
            footer: "With headphones the mic can't hear her. On the Mac's speakers, Apple's echo cancelling keeps her own voice from stopping her, and may lower other apps' sound a little while she talks. If she stops on her own, turn speakers off."
        ) {
            CardRow {
                BadgeLabel(symbol: "waveform", title: "Talk over her to interrupt", detail: "Start talking while she speaks: she goes quiet, listens, and answers what you said.")
            } trailing: {
                Toggle("Talk over her to interrupt", isOn: $prefs.talkOver).labelsHidden().toggleStyle(.flow)
            }
            CardRow(divider: false) {
                BadgeLabel(symbol: "speaker.wave.2", title: "On the Mac's speakers too", detail: "Without headphones.")
            } trailing: {
                Toggle("On the Mac's speakers too", isOn: $prefs.talkOverSpeakers).labelsHidden().toggleStyle(.flow)
                    .disabled(!prefs.talkOver)
            }
        }
    }
}

private struct VoicePane: View {
    @Environment(AppModel.self) private var model
    let actions: AppDelegate
    /// ElevenLabs sent from a phone or a page, waiting for Confirm (PendingSpeechCard).
    @State private var pendingSpeech: HubSettings.PendingSpeech?

    var body: some View {
        SettingsColumns {
            if let pendingSpeech {
                PendingSpeechCard(pending: pendingSpeech) {
                    let next = (try? await SharedSettings.fetch())?.speechPending
                    withAnimation(Theme.settle) { self.pendingSpeech = next }
                }
                .transition(.opacity)
                .settingsColumn(.span)
            }
            VoiceHealthCard()
            VoicesPanel()
            // Replies, saved speech, talk or type, and conversation: the right-hand column.
            SpeechPanel(showsCache: true)
                .settingsColumn(.trailing)
            TalkOverCard()
            SettingsCard(title: "Speech recognition", footer: "Speech is turned into text on this Mac by Qwen3-ASR. Audio isn't kept.") {
                CardRow(divider: false) {
                    BadgeLabel(symbol: "mic.fill", title: "Status", detail: sttDetail)
                } trailing: {
                    Button("Restart Voices") { Task { await model.services.restartVoice(repo: model.repo) } }
                        .disabled(model.services.voice == .attached)
                        .help(model.services.voice == .attached ? "Started in Terminal; restart it there." : "")
                }
            }
        }
        .watchHubSettings { settings in
            if settings?.speechPending != pendingSpeech { withAnimation(Theme.settle) { pendingSpeech = settings?.speechPending } }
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

// MARK: - Services

private struct ServicesPane: View {
    @Environment(AppModel.self) private var model
    let actions: AppDelegate

    var body: some View {
        SettingsColumns {
            SettingsCard(title: "Running on this Mac", footer: attachedNote) {
                CardRow {
                    BadgeLabel(symbol: "server.rack", title: "Hub", detail: restartLine(model.services.hubRestart) ?? "Chat, memory and the stage. 127.0.0.1:8787")
                } trailing: {
                    HStack {
                        StatusLabel(model.services.hub)
                        Button("Restart") { actions.restartHub() }
                            .disabled(model.services.hub == .attached || model.services.hub == .starting)
                    }
                }
                CardRow(divider: false) {
                    BadgeLabel(symbol: "waveform", title: "Voices", detail: restartLine(model.services.voiceRestart) ?? "Speech and recognition. 127.0.0.1:8792")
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
                    BadgeLabel(symbol: "doc.text", title: "Logs")
                } trailing: {
                    Button("Show in Finder") { NSWorkspace.shared.open(ManagedProcess.logsDirectory) }
                }
                CardRow(divider: false) {
                    BadgeLabel(symbol: "hammer", title: "Rebuild the stage", detail: "After updating Nefarith, so the window shows the latest page.")
                } trailing: {
                    Button("Rebuild") { rebuild() }
                }
            }
            .settingsColumn(.trailing)
        }
    }

    /// Why it's starting again, while it is (Services.swift restarts a server that stopped on its own).
    private func restartLine(_ note: RestartNote?) -> String? {
        note.map { "Stopped on its own (\($0.why)). Starting again, try \($0.attempt) of \($0.limit)." }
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
        SettingsColumns {
            SettingsCard {
                CardRow {
                    BadgeLabel(symbol: "book", title: "Quick guide", detail: "A short tour of where things are.")
                } trailing: {
                    Button("Show Guide") { actions.showGuide() }
                }
                CardRow(divider: false) {
                    BadgeLabel(symbol: "arrow.counterclockwise", title: "Setup tour", detail: "Walk through setup again. Your keys, voices and memories stay.")
                } trailing: {
                    Button("Run Setup Again…") { confirmSetup = true }
                        .confirmationDialog("Run setup again?", isPresented: $confirmSetup) {
                            Button("Run Setup") { actions.rerunSetup() }
                        } message: {
                            Text("The stage closes while you go through setup. Nothing you've saved is removed.")
                        }
                }
            }
            VStack(alignment: .leading, spacing: Theme.Space.m) {
                SettingsCard(title: "Your Mac") {
                    ForEach(Array(model.machine.items.enumerated()), id: \.element.id) { i, item in
                        CheckRowView(item: item, last: i == model.machine.items.count - 1, fixing: model.machine.fixing == item.id) {
                            Task { _ = await model.machine.apply(item, repo: model.repo) }
                        }
                    }
                }
                Button("Check Again") { Task { await model.machine.run(repo: model.repo) } }
                    .buttonStyle(.glass)
                    .disabled(model.machine.running)
            }
            .settingsColumn(.trailing)
        }
        .task { if model.machine.items.isEmpty { await model.machine.run(repo: model.repo) } }
    }
}
