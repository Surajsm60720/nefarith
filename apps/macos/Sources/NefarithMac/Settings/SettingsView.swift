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

    var symbol: String {
        switch self {
        case .general: "gearshape.fill"
        case .chat: "bubble.left.and.text.bubble.right.fill"
        case .voice: "waveform"
        case .shortcuts: "command"
        case .permissions: "hand.raised.fill"
        case .connectors: "cable.connector"
        case .phones: "iphone"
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
        case .shortcuts: "Keys, phrases, and the names you call them."
        case .permissions: "What Nefarith may use on this Mac."
        case .connectors: "Services they can use, and the accounts you sign in with."
        case .phones: "Talk to them from your iPhone."
        case .appearance: "Light or dark, and how they show what they're doing."
        case .services: "The hub and voices running on this Mac."
        case .setup: "The guide, the setup tour, and a check of your Mac."
        }
    }

    /// The tile colour: System Settings' hues, each taken a touch deeper and cooler so the
    /// set sits on the night sky as one family (appearance is Nef's teal).
    var tint: Color {
        switch self {
        case .general: Color(hex: 0x76718A)
        case .chat: Color(hex: 0x5D5AE0)
        case .voice: Color(hex: 0xDC5579)
        case .shortcuts: Color(hex: 0x3A80E2)
        case .permissions: Color(hex: 0xE5852C)
        case .connectors: Color(hex: 0xC99A1E)
        case .phones: Color(hex: 0x2F8FC4)
        case .appearance: Color(hex: 0x1F9D94)
        case .services: Color(hex: 0x34A562)
        case .setup: Color(hex: 0x9160E0)
        }
    }

    /// Optical size of the symbol inside its tile: wide symbols run smaller so every tile
    /// reads at the same weight.
    var glyphScale: CGFloat {
        switch self {
        case .chat: 0.46
        case .services: 0.5
        case .shortcuts, .permissions, .connectors: 0.54
        case .phones: 0.62
        default: 0.56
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
            .navigationSplitViewColumnWidth(min: 190, ideal: 210, max: 240)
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

/// A pane's column: centred, at most 560 points wide.
private struct PaneColumn<Content: View>: View {
    @ViewBuilder let content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Space.xl) { content }
            .frame(maxWidth: 560, alignment: .leading)
            .padding(.horizontal, Theme.Space.xl)
            .padding(.top, Theme.Space.l)
            .padding(.bottom, Theme.Space.xxl)
            .frame(maxWidth: .infinity)
    }
}

/// The sections down the left. Drawn rather than a `List`, so the selection can be a quiet
/// glass highlight in her colour instead of the system-blue pill. Keeps the list's keyboard
/// behaviour: Tab focuses it, the arrows, Home and End move the selection, and typing a
/// letter jumps to the first section that starts with it. VoiceOver reads each row as a
/// button and the current one as selected.
private struct SettingsSidebar: View {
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
                        companion: model.onStage,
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

/// One section in the sidebar: tile and title, a hover wash, and when selected a pane of glass
/// in her colour that slides from row to row. Brighter while the sidebar has keyboard focus,
/// like a list's selection in the key window.
private struct SidebarRow: View {
    let section: SettingsSection
    let selected: Bool
    let emphasized: Bool
    let companion: Companion
    let highlight: Namespace.ID
    let action: () -> Void

    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.colorSchemeContrast) private var contrast
    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            HStack(spacing: 9) {
                SectionTile(section: section, size: 22)
                Text(section.title)
                    .font(.system(size: 13, weight: selected ? .semibold : .regular))
                    .foregroundStyle(.primary)
                    .lineLimit(1)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 6)
            .frame(height: 32)
            .background {
                if selected {
                    selection.matchedGeometryEffect(id: "selection", in: highlight)
                } else if hovering {
                    RoundedRectangle(cornerRadius: 9, style: .continuous)
                        .fill(Color.primary.opacity(colorScheme == .dark ? 0.07 : 0.05))
                }
            }
            .contentShape(.rect(cornerRadius: 9))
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
        let tint = dark ? companion.glow : companion.accent
        let shape = RoundedRectangle(cornerRadius: 9, style: .continuous)
        let fill = high ? 0.26 : (dark ? (emphasized ? 0.2 : 0.13) : (emphasized ? 0.13 : 0.08))
        return ZStack {
            shape.fill(tint.opacity(fill))
            // Light along the top edge: the highlight reads as glass, not paint.
            shape.fill(LinearGradient(colors: [.white.opacity(dark ? 0.07 : 0.45), .white.opacity(0)], startPoint: .top, endPoint: .center))
            shape.strokeBorder(
                high ? AnyShapeStyle(tint) : AnyShapeStyle(tint.opacity(emphasized ? 0.42 : 0.24)),
                lineWidth: high ? 1 : 0.75)
        }
        .shadow(color: tint.opacity(dark && emphasized ? 0.18 : 0), radius: 6, y: 1)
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

/// The coloured square behind a section's symbol, as System Settings draws them: a lit
/// gradient, a hairline catching the light at the top, and a soft contact shadow.
private struct SectionTile: View {
    let section: SettingsSection
    var size: CGFloat = 22

    var body: some View {
        GlyphTile(symbol: section.symbol, tint: section.tint, scale: section.glyphScale, size: size)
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

/// The brand at the top of the sidebar: the bubble on a night tile lit from above in her
/// colour, the wordmark, and who's here with a dot in her colour.
private struct SidebarBrand: View {
    @Environment(AppModel.self) private var model
    @Environment(\.colorSchemeContrast) private var contrast

    var body: some View {
        let her = model.onStage
        let shape = RoundedRectangle(cornerRadius: 9, style: .continuous)
        HStack(spacing: 10) {
            ZStack {
                shape.fill(LinearGradient(colors: [Theme.nightRaised, Theme.night], startPoint: .top, endPoint: .bottom))
                // Her light rising behind the bubble.
                shape.fill(RadialGradient(colors: [her.glow.opacity(0.35), her.glow.opacity(0)], center: .top, startRadius: 0, endRadius: 26))
                BrandMark().padding(7)
                shape.strokeBorder(
                    LinearGradient(colors: [her.glow.opacity(contrast == .increased ? 0.9 : 0.5), .white.opacity(0.06)], startPoint: .top, endPoint: .bottom),
                    lineWidth: 0.75)
            }
            .frame(width: 34, height: 34)
            .shadow(color: her.glow.opacity(0.22), radius: 6, y: 2)
            VStack(alignment: .leading, spacing: 1) {
                Text("Nefarith")
                    .font(.system(size: 15, weight: .semibold, design: .rounded))
                    .tracking(0.2)
                HStack(spacing: 5) {
                    Circle().fill(her.glow).frame(width: 6, height: 6)
                    Text("\(her.fullName) is here").font(.caption).foregroundStyle(.secondary)
                }
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 16)
        .padding(.top, Theme.Space.xs)
        .animation(.easeInOut(duration: 0.4), value: her)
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

            LanguagePanel()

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
            nav.show(section)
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
                VStack(alignment: .leading, spacing: 2) {
                    Text("Talk over her to interrupt")
                    Text("Start talking while she speaks: she goes quiet, listens, and answers what you said.")
                        .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                }
            } trailing: {
                Toggle("Talk over her to interrupt", isOn: $prefs.talkOver).labelsHidden().toggleStyle(.flow)
            }
            CardRow(divider: false) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("On the Mac's speakers too")
                    Text("Without headphones.").font(.caption).foregroundStyle(.secondary)
                }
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

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Space.l) {
            VoicesPanel()
            SpeechPanel(showsCache: true)
            TalkOverCard()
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

            SettingsCard(title: "Stage", footer: "The glass never goes fully clear, so her words stay easy to read.") {
                ReplyBoxRow(glass: $prefs.replyBoxGlass, companion: model.prefs.activeCompanion)
            }

            HerModelCard()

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

/// Settings › Appearance › Her model: show the 2D model or her mark, and hide it by itself while
/// the Mac is busy (StageModel.swift). Says when it's hidden now, with a way to show it anyway.
private struct HerModelCard: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        @Bindable var prefs = model.prefs
        let control = model.stageModel
        let status = HerModelStatus.line(busy: control.busy, autoHide: prefs.showModel && prefs.autoHideModel, showAnyway: control.showAnyway)
        SettingsCard(title: "Her model", footer: "Her words, name and mood stay either way.") {
            CardRow {
                VStack(alignment: .leading, spacing: 1) {
                    Text("Show her model")
                    Text("Off, her mark takes her place and the stage uses far less power.").font(.caption).foregroundStyle(.secondary)
                }
            } trailing: {
                Toggle("Show her model", isOn: $prefs.showModel).labelsHidden().toggleStyle(.flow)
            }
            CardRow(divider: status != nil) {
                VStack(alignment: .leading, spacing: 1) {
                    Text("Hide it while your Mac is busy")
                    Text("When your Mac is working hard, running hot or in Low Power Mode. It comes back once things calm down.")
                        .font(.caption).foregroundStyle(.secondary)
                }
            } trailing: {
                Toggle("Hide it while your Mac is busy", isOn: $prefs.autoHideModel).labelsHidden().toggleStyle(.flow)
            }
            .disabled(!prefs.showModel)
            if let status {
                CardRow(divider: false) {
                    Label(status.text, systemImage: control.showAnyway ? "eye" : "eye.slash")
                        .foregroundStyle(.secondary)
                } trailing: {
                    Button(control.showAnyway ? "Hide" : "Show Anyway") { control.showAnyway.toggle() }
                }
            }
        }
    }
}

/// The status line under Settings › Appearance › Her model while the Mac is busy, or nil.
enum HerModelStatus {
    struct Line: Equatable { let text: String }

    static func line(busy: BusyReason?, autoHide: Bool, showAnyway: Bool) -> Line? {
        guard autoHide, let busy else { return nil }
        if showAnyway { return Line(text: "Showing anyway while your Mac is busy") }
        switch busy {
        case .busy: return Line(text: "Hidden now while your Mac is busy")
        case .hot: return Line(text: "Hidden now while your Mac cools down")
        case .lowPower: return Line(text: "Hidden now: Low Power Mode is on")
        }
    }
}

/// Settings › Appearance › Reply box: how solid the night glass behind her replies on the stage
/// is, with a preview of the box over a stand-in for her. The stage changes as the slider moves.
private struct ReplyBoxRow: View {
    @Binding var glass: Double
    let companion: Companion

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Space.m) {
            CardRow(divider: false) {
                VStack(alignment: .leading, spacing: 1) {
                    Text("Reply box")
                    Text("How much of her shows through behind her words.").font(.caption).foregroundStyle(.secondary)
                }
            } trailing: {
                HStack(spacing: Theme.Space.s) {
                    Slider(value: $glass, in: Preferences.replyBoxGlassRange, step: 0.05) {
                        Text("Reply box")
                    } minimumValueLabel: {
                        Image(systemName: "circle.dotted").accessibilityLabel("Clearer")
                    } maximumValueLabel: {
                        Image(systemName: "circle.fill").accessibilityLabel("More solid")
                    }
                    .labelsHidden()
                    .frame(width: 220)
                    .accessibilityValue("\(Int((glass * 100).rounded())) percent")
                    Text("\(Int((glass * 100).rounded())) %")
                        .monospacedDigit()
                        .foregroundStyle(.secondary)
                        .frame(width: 44, alignment: .trailing)
                }
            }
            ReplyBoxPreview(glass: glass, companion: companion)
                .padding(.bottom, Theme.Space.s)
        }
    }
}

/// The stage's dialogue box in miniature: night glass at the chosen strength over a night sky
/// with her colour and a pale band where her face and hands would be, which is what thin glass
/// has to hold the words over. Matches `.dialogue` in apps/web/src/styles.css.
private struct ReplyBoxPreview: View {
    let glass: Double
    let companion: Companion

    var body: some View {
        ZStack(alignment: .bottom) {
            LinearGradient(colors: [Theme.night, Color(hex: 0x1E1B28)], startPoint: .top, endPoint: .bottom)
            RadialGradient(colors: [companion.glow.opacity(0.55), .clear], center: .init(x: 0.5, y: 0.35), startRadius: 0, endRadius: 170)
            // Something light behind the box, like her skin or a bright ribbon.
            Capsule()
                .fill(Color(hex: 0xF3E6E1).opacity(0.85))
                .frame(width: 150, height: 54)
                .offset(x: 70, y: -24)
                .blur(radius: 6)
            VStack(alignment: .leading, spacing: 4) {
                Text(companion.fullName)
                    .font(.system(.callout, design: .rounded).weight(.bold))
                    .foregroundStyle(companion.glow)
                Text("I moved your call to four, and I'll remind you at quarter to.")
                    .font(.body.weight(.medium))
                    .foregroundStyle(Theme.moon)
                    .lineLimit(2)
            }
            .shadow(color: .black.opacity(Self.shadow(glass)), radius: 1.5, y: 1)
            .padding(.horizontal, 18)
            .padding(.vertical, 12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background {
                RoundedRectangle(cornerRadius: 18, style: .continuous)
                    .fill(.ultraThinMaterial)
                    .environment(\.colorScheme, .dark)
                RoundedRectangle(cornerRadius: 18, style: .continuous)
                    .fill(Theme.night.opacity(glass))
                RoundedRectangle(cornerRadius: 18, style: .continuous)
                    .strokeBorder(.white.opacity(0.12), lineWidth: 1)
            }
            .padding(14)
        }
        .frame(height: 150)
        .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.card, style: .continuous))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Preview of the reply box")
    }

    /// The page's text shadow (`TheatreWindowController.replyBoxScript`).
    static func shadow(_ glass: Double) -> Double {
        0.55 * max(0, min(1, (Preferences.replyBoxGlassDefault - glass) / 0.2))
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
                            Text(c.fullName).font(.callout.weight(.medium))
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
                .buttonStyle(.glass)
                .disabled(model.machine.running)
        }
        .task { if model.machine.items.isEmpty { await model.machine.run(repo: model.repo) } }
    }
}
