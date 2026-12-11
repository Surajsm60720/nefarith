import AppKit
import SwiftUI

/// The glass panel a left click on the menu bar item opens, like Control Center's: who's on stage,
/// the rest of the cast, a big Talk control, quick add, and the way into the app.
///
/// It takes keyboard focus for the quick-add field without activating the app, and closes on
/// Escape, a click anywhere else, or the item again. Its SwiftUI content is built when it opens
/// and thrown away when it closes, so nothing animates while it's shut.
@MainActor
final class MenuBarPopoverController: NSObject, NSWindowDelegate {
    private let model: AppModel
    private unowned let actions: AppDelegate
    private var panel: PopoverPanel?
    private var host: NSHostingView<AnyView>?
    private var outsideClicks: Any?
    private var appSwitch: NSObjectProtocol?
    private var closing: Task<Void, Never>?
    private let state = PopoverState()
    private(set) var isOpen = false
    /// Called after it opens or closes, so the menu bar button can show itself pressed.
    var onChange: (Bool) -> Void = { _ in }

    static let width: CGFloat = 320

    init(model: AppModel, actions: AppDelegate) {
        self.model = model
        self.actions = actions
    }

    /// When it last closed. A click on the item closes it on mouse-down (the panel loses focus)
    /// before the item's action runs on mouse-up, which mustn't open it again.
    private var closedAt = Date.distantPast

    func toggle(from button: NSStatusBarButton) {
        if isOpen {
            close()
        } else if Date.now.timeIntervalSince(closedAt) > 0.3 {
            open(from: button)
        }
    }

    func open(from button: NSStatusBarButton) {
        closing?.cancel()
        let panel = self.panel ?? makePanel()
        let content = PopoverContent(
            state: state, actions: actions,
            close: { [weak self] in self?.close() },
            onHeight: { [weak self] height in self?.fit(height: height) })
            .environment(model)
        host?.rootView = AnyView(content)
        anchor = button.window?.frame
        measured = false
        // Tall enough for any state until the content reports its own height.
        place(height: 640)
        panel.alphaValue = 1
        panel.orderFrontRegardless()
        panel.makeKey()
        state.shown = false
        isOpen = true
        model.menuBarPopoverOpen = true
        // Next run loop turn so the entrance animates from the closed pose.
        Task { @MainActor in self.state.shown = true }
        outsideClicks = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown, .otherMouseDown]) { [weak self] _ in
            MainActor.assumeIsolated { self?.close() }
        }
        // ⌘-Tab or a click in the Dock brings another app forward without a click we can see.
        appSwitch = NSWorkspace.shared.notificationCenter.addObserver(
            forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main
        ) { [weak self] note in
            let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication
            let other = app?.processIdentifier != ProcessInfo.processInfo.processIdentifier
            MainActor.assumeIsolated { if other { self?.close() } }
        }
        onChange(true)
    }

    /// The status item's frame when it opened; the panel hangs from it.
    private var anchor: NSRect?
    private var measured = false
    private var shrink: Task<Void, Never>?

    /// The glass grows at once, so an opening field never clips; it shrinks once the content's own
    /// animation has finished, so a closing one isn't cut off mid-spring.
    private func fit(height: CGFloat) {
        let target = height + PopoverContent.top + PopoverContent.margin
        let current = panel?.frame.height ?? 0
        shrink?.cancel()
        if !measured || target >= current {
            measured = true
            place(height: target)
        } else {
            shrink = Task { @MainActor [weak self] in
                try? await Task.sleep(for: .milliseconds(380))
                if !Task.isCancelled { self?.place(height: target) }
            }
        }
    }

    private func place(height: CGFloat) {
        guard let panel else { return }
        let size = NSSize(width: Self.width + 2 * PopoverContent.margin, height: height)
        let screen = NSScreen.screens.first { $0.frame.contains(anchor?.origin ?? .zero) }?.visibleFrame
            ?? NSScreen.main?.visibleFrame ?? .zero
        let item = anchor ?? NSRect(x: screen.maxX - 40, y: screen.maxY, width: 24, height: 0)
        // Centred under the item, kept on screen; the glass's top sits just under the menu bar.
        let x = min(max(item.midX - size.width / 2, screen.minX + 4), screen.maxX - size.width - 4)
        let top = item.minY - 4 + PopoverContent.top
        panel.setFrame(NSRect(x: x, y: top - size.height, width: size.width, height: size.height), display: true)
    }

    func close() {
        guard isOpen else { return }
        isOpen = false
        closedAt = .now
        model.menuBarPopoverOpen = false
        if let outsideClicks { NSEvent.removeMonitor(outsideClicks) }
        outsideClicks = nil
        if let appSwitch { NSWorkspace.shared.notificationCenter.removeObserver(appSwitch) }
        appSwitch = nil
        state.shown = false
        onChange(false)
        closing = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .milliseconds(140))
            guard let self, !Task.isCancelled else { return }
            panel?.orderOut(nil)
            // Drop the content: no timeline or animation survives the close.
            host?.rootView = AnyView(EmptyView())
        }
    }

    private func makePanel() -> PopoverPanel {
        let panel = PopoverPanel(
            contentRect: NSRect(x: 0, y: 0, width: Self.width, height: 400),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered, defer: true)
        panel.isFloatingPanel = true
        panel.level = .popUpMenu
        panel.backgroundColor = .clear
        panel.isOpaque = false
        // Glass casts its own soft shadow; the margins leave it room so it's never clipped square.
        panel.hasShadow = false
        panel.hidesOnDeactivate = false
        panel.becomesKeyOnlyIfNeeded = false
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .transient, .ignoresCycle]
        panel.delegate = self
        panel.onCancel = { [weak self] in self?.close() }
        let host = NSHostingView(rootView: AnyView(EmptyView()))
        host.safeAreaRegions = []
        host.sizingOptions = []
        panel.contentView = host
        self.panel = panel
        self.host = host
        return panel
    }

    func windowDidResignKey(_ notification: Notification) {
        // Another app or another of our windows took focus: the panel's job is done.
        close()
    }
}

@MainActor
@Observable
final class PopoverState {
    var shown = false
}

/// Takes keyboard focus (the quick-add field, Escape) without activating the app.
private final class PopoverPanel: NSPanel {
    var onCancel: () -> Void = {}
    override var canBecomeKey: Bool { true }
    override func cancelOperation(_ sender: Any?) { onCancel() }
}

// MARK: - Content

private struct PopoverContent: View {
    /// Room around the glass for its shadow, and the little above it.
    static let margin: CGFloat = 36
    static let top: CGFloat = 2

    @Environment(AppModel.self) private var model
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let state: PopoverState
    let actions: AppDelegate
    let close: () -> Void
    let onHeight: (CGFloat) -> Void
    /// The quick add is open and takes Escape itself (out of its time picker, or folding up).
    @State private var quickAddHoldsEscape = false

    var body: some View {
        let companion = model.onStage
        VStack(alignment: .leading, spacing: 14) {
            stage(companion)
            TalkButton(
                companion: companion,
                phase: model.presence,
                level: model.micLevel,
                shortcut: model.prefs.talkShortcutEnabled ? model.prefs.talkShortcut.displayString : nil,
                onTalk: { actions.talk() })
            QuickAdd(companion: companion, available: model.services.hub.isUp,
                     locked: model.lock.hidesPrivate,
                     onUnlock: { model.lock.presentUnlock("Unlock to add reminders and notes.") })
            if let waiting = MemoryBadge.text(model.memoriesWaiting) {
                waitingMemories(waiting)
            }
            footer
        }
        .background {
            // Escape closes the panel; while the quick add is open, it takes Escape itself.
            Button("Close", action: close)
                .keyboardShortcut(.cancelAction)
                .disabled(quickAddHoldsEscape)
                .hidden()
        }
        .onPreferenceChange(QuickAddHoldsEscape.self) { quickAddHoldsEscape = $0 }
        .padding(16)
        .frame(width: MenuBarPopoverController.width)
        .fixedSize(horizontal: false, vertical: true)
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { onHeight($0) }
        .background {
            // Her light behind the cast, the same glow Settings' sky carries: one language for both.
            RoundedRectangle(cornerRadius: 24, style: .continuous)
                .fill(RadialGradient(colors: [companion.glow.opacity(0.22), companion.glow.opacity(0)], center: .top, startRadius: 0, endRadius: 200))
                .animation(.easeInOut(duration: 0.5), value: companion)
                .allowsHitTesting(false)
        }
        .glassSurface(.rect(cornerRadius: 24))
        // Grows from the menu bar item, a little, and leaves faster than it came.
        .scaleEffect(state.shown || reduceMotion ? 1 : 0.96, anchor: .top)
        .opacity(state.shown ? 1 : 0)
        .animation(state.shown ? .spring(duration: 0.22, bounce: 0) : .easeOut(duration: 0.12), value: state.shown)
        .padding(.horizontal, Self.margin)
        .padding(.top, Self.top)
        .padding(.bottom, Self.margin)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
    }

    // MARK: Stage

    /// Who's here, with the cast receding either side: click a neighbour to bring her in.
    private func stage(_ companion: Companion) -> some View {
        VStack(spacing: 10) {
            DepthCarousel(
                items: Companion.allCases,
                selection: Binding(get: { model.onStage.id }, set: { id in
                    if let c = Companion(rawValue: id) { actions.summon(c, present: false) }
                }),
                itemWidth: 72, stride: 66
            ) { c, phase, centred in
                emblem(c, centred: centred, phase: phase)
            }
            .frame(height: 76)
            VStack(spacing: 2) {
                MorphText(text: title(companion))
                    .font(.system(.title3, design: .rounded).weight(.semibold))
                HStack(spacing: 5) {
                    Circle().fill(statusTone.color).frame(width: 6, height: 6)
                    Text(statusText)
                        .contentTransition(.opacity)
                }
                .font(.caption)
                .foregroundStyle(.secondary)
                .accessibilityElement(children: .combine)
                if let hint = wakeHint(companion) {
                    Label(hint, systemImage: "waveform")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .padding(.top, 2)
                        .transition(.opacity)
                }
            }
            .frame(maxWidth: .infinity)
            .animation(.easeOut(duration: 0.2), value: statusText)
        }
    }

    private func emblem(_ c: Companion, centred: Bool, phase: CGFloat) -> some View {
        let size: CGFloat = centred ? 72 : 56
        // Only the one on stage moves; the others hold a still frame of their mark.
        let mark: PresencePhase = centred ? (model.presence == .idle ? .thinking : model.presence) : .idle
        return ZStack {
            Circle().fill(Theme.night)
            Circle().strokeBorder(c.glow.opacity(centred ? 0.55 : 0.3), lineWidth: centred ? 1.5 : 1)
            ListeningAnimation(companion: c, phase: mark, level: model.micLevel)
                .padding(size * 0.2)
                // A little parallax: the mark trails the disc as it slides.
                .offset(x: -phase * 4)
        }
        .frame(width: size, height: size)
        .shadow(color: c.glow.opacity(centred ? 0.35 : 0), radius: 10)
        .help(centred ? "\(c.fullName) is here" : "Bring in \(c.fullName)")
        .accessibilityElement()
        .accessibilityLabel(centred ? ListeningAnimation.label(c, model.presence) : "Bring in \(c.fullName)")
        .accessibilityAddTraits(centred ? [] : .isButton)
        .accessibilityAction { if !centred { actions.summon(c, present: false) } }
    }

    private func title(_ c: Companion) -> String {
        switch model.presence {
        case .idle: "\(c.fullName) is here"
        case .listening: "\(c.fullName) is listening"
        case .thinking: "\(c.fullName) is thinking"
        case .speaking: "\(c.fullName) is talking"
        }
    }

    /// While the mic is open for wake phrases, the words that call her.
    private func wakeHint(_ c: Companion) -> String? {
        guard model.wakeListening, model.presence == .idle else { return nil }
        let phrase = model.profile.wakePhrases[c]?.trimmingCharacters(in: .whitespaces) ?? ""
        return "Say “\(phrase.isEmpty ? "Hey \(model.profile.callName(c))" : phrase)” to talk"
    }

    private var statusText: String { ServiceSummary.text(model.services) }
    private var statusTone: ServiceSummary.Tone { ServiceSummary.tone(model.services) }

    // MARK: Memories waiting

    /// A companion offered to remember something and it waits for the owner's OK: one row into
    /// Memory › Needs OK.
    private func waitingMemories(_ text: String) -> some View {
        Button {
            close()
            actions.showWaitingMemories()
        } label: {
            HStack(spacing: 8) {
                Circle().fill(.tint).frame(width: 7, height: 7)
                Text(text)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Image(systemName: "chevron.forward")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.secondary)
            }
        }
        .buttonStyle(.glass)
        .controlSize(.large)
        .help("Open Memory")
        .accessibilityHint("Opens Memory")
        .transition(.opacity)
    }

    // MARK: Footer

    private var footer: some View {
        HStack(spacing: 8) {
            Button {
                close()
                actions.showTheatre()
            } label: {
                Label("Open Nefarith", systemImage: "macwindow")
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(.glass)
            .controlSize(.large)
            Button {
                close()
                actions.inviteEveryone()
            } label: {
                Image(systemName: "person.3.fill")
            }
            .buttonStyle(.glass)
            .controlSize(.large)
            .help("Invite everyone")
            .accessibilityLabel("Invite everyone")
            .accessibilityHint("Opens a chat where all five answer")
            Button {
                close()
                actions.showSettings()
            } label: {
                Image(systemName: "gearshape.fill")
            }
            .buttonStyle(.glass)
            .controlSize(.large)
            .help("Settings")
            .accessibilityLabel("Settings")
        }
    }
}

/// One line on whether everything is running, shared by the popover and the classic menu.
enum ServiceSummary {
    enum Tone {
        case ok, busy, warning, failed
        var color: Color {
            switch self {
            case .ok: .green
            case .busy: .yellow
            case .warning: .orange
            case .failed: .red
            }
        }
    }

    @MainActor static func text(_ services: Services) -> String {
        switch (services.hub, services.voice) {
        case (.failed(let why), _): why
        case (.starting, _): "Starting up…"
        case (.stopped, _): "Not running"
        case (_, .failed): "Chat is ready. Voices are off."
        case (_, .starting): "Chat is ready. Voices are starting…"
        default: "Ready"
        }
    }

    @MainActor static func tone(_ services: Services) -> Tone {
        switch (services.hub, services.voice) {
        case (.failed, _): .failed
        case (.starting, _), (_, .starting): .busy
        case (.stopped, _): .warning
        case (_, .failed): .warning
        default: .ok
        }
    }
}
