import AppKit
import SwiftUI

/// A small glass pill under the menu bar that shows she's listening, thinking or talking
/// while you're in another app, or with the window closed (native talk), plus a short note
/// when a talk didn't go through. It never takes focus and ignores clicks except its own.
/// While camera mode is on it always shows outside the stage (whatever the listening-pill
/// setting): the camera never runs without a Nefarith sign that says so, and a way to turn it off.
///
/// Cheap by construction: one Canvas (her mark) at 60 fps or less while she's active, and the
/// SwiftUI content is removed once the pill has left, so nothing ticks while it's hidden.
@MainActor
final class ListeningHUDController {
    private let model: AppModel
    private let panel: NSPanel
    private let state = HUDState()
    private var hideTask: Task<Void, Never>?
    private var focusObservers: [NSObjectProtocol] = []
    /// Room for the widest note and its button, three lines of a reminder, and the glass's shadow.
    private static let size = NSSize(width: 480, height: 120)

    init(model: AppModel, onAction: @escaping () -> Void, onCameraOff: @escaping () -> Void) {
        self.model = model
        panel = NSPanel(
            contentRect: NSRect(x: 0, y: 0, width: 480, height: 120),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered, defer: true)
        panel.isFloatingPanel = true
        panel.level = .statusBar
        panel.backgroundColor = .clear
        panel.isOpaque = false
        panel.hasShadow = false
        panel.hidesOnDeactivate = false
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
        let host = ClickThroughHostingView(rootView: AnyView(ListeningPill(state: state, onAction: onAction, onCameraOff: onCameraOff).environment(model)))
        // The panel keeps its size; the pill grows and shrinks inside it.
        host.sizingOptions = []
        panel.contentView = host
        observe()
        // The stage's own pill covers camera mode only while the stage is in front, so leaving it
        // (another app, the window closed) brings this one back.
        let center = NotificationCenter.default
        for name in [NSApplication.didBecomeActiveNotification, NSApplication.didResignActiveNotification, NSWindow.didBecomeKeyNotification, NSWindow.didResignKeyNotification] {
            focusObservers.append(center.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.focusChanged() }
            })
        }
    }

    private func focusChanged() {
        guard model.cameraMode else { return }
        update()
    }

    private func observe() {
        withObservationTracking {
            _ = model.presence
            _ = model.prefs.showListeningHUD
            _ = model.talkNotice
            _ = model.talkNote
            _ = model.looking
            _ = model.cameraMode
            _ = model.menuBarPopoverOpen
        } onChange: { [weak self] in
            Task { @MainActor in
                self?.update()
                self?.observe()
            }
        }
    }

    private func update() {
        let theatreFront = NSApp.isActive && NSApp.keyWindow?.title == "Nefarith"
        // A note about a failed talk always shows: it's the only answer the owner gets. The
        // popover says the same things itself, so the pill waits while it's open.
        let active = model.presence != .idle && model.prefs.showListeningHUD
        // Asking for Accessibility shows even over the stage: it's the only place its button is.
        let talk = (active || model.talkNotice != nil || model.talkNote != nil) && (!theatreFront || model.talkNotice?.showsOverTheatre == true) && !model.menuBarPopoverOpen
        // Camera mode: always, except on the stage, which shows its own "Camera on" with Turn off.
        let show = talk || (model.cameraMode && !theatreFront)
        hideTask?.cancel()
        if show {
            position()
            state.mounted = true
            panel.orderFrontRegardless()
            // Next turn, so the pill arrives from its closed pose.
            Task { @MainActor [state] in state.visible = true }
        } else if state.visible || state.mounted {
            state.visible = false
            // Let the pill finish leaving before the window and its content go.
            hideTask = Task { [panel, state] in
                try? await Task.sleep(for: .milliseconds(320))
                guard !Task.isCancelled else { return }
                panel.orderOut(nil)
                state.mounted = false
            }
        }
    }

    /// Top centre of the screen with the pointer, just under the menu bar.
    private func position() {
        let screen = NSScreen.screens.first { $0.frame.contains(NSEvent.mouseLocation) } ?? NSScreen.main
        guard let screen else { return }
        let visible = screen.visibleFrame
        let size = Self.size
        panel.setContentSize(size)
        panel.setFrameOrigin(NSPoint(x: visible.midX - size.width / 2, y: visible.maxY - size.height - 6))
    }
}

@MainActor
@Observable
final class HUDState {
    /// On screen (drives the entrance and exit).
    var visible = false
    /// In the view tree at all; false once the pill has left, so its Canvas is gone.
    var mounted = false
}

/// The pill's buttons take the first click: the panel never becomes key.
private final class ClickThroughHostingView: NSHostingView<AnyView> {
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}

private struct ListeningPill: View {
    let state: HUDState
    let onAction: () -> Void
    let onCameraOff: () -> Void

    var body: some View {
        ZStack(alignment: .top) {
            if state.mounted {
                PillBody(state: state, onAction: onAction, onCameraOff: onCameraOff)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
    }
}

/// System Liquid Glass, shaped like an island under the menu bar. It follows the Mac's appearance
/// like the system's own floating UI, so the glass and its text read over light or dark content.
/// One glass shape per job: the island (her mark and caption) and, for a notice that needs a fix,
/// a separate action bubble that splits off the island and melts back into it when it's gone.
private struct PillBody: View {
    @Environment(AppModel.self) private var model
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorScheme) private var colorScheme
    @Namespace private var glass
    let state: HUDState
    let onAction: () -> Void
    let onCameraOff: () -> Void

    var body: some View {
        let companion = model.onStage
        let notice = model.presence == .idle ? model.talkNotice : nil
        LiquidGroup(spacing: 6) {
            // Apart at rest (two glass shapes), close enough that the bubble pulls out of the island.
            HStack(spacing: 8) {
                island(companion, notice)
                    .liquidSurface(Capsule(), tint: legibility)
                    .glassEffectID("island", in: glass)
                if let title = notice?.actionTitle {
                    // A plain button on interactive glass, not `.glass`: the panel is never key, and a
                    // system button would draw itself as inactive.
                    Button(action: onAction) {
                        Text(title)
                            .font(.callout.weight(.semibold))
                            .foregroundStyle(.primary)
                            .padding(.horizontal, 16)
                            .frame(height: Self.height(notice))
                            .contentShape(.capsule)
                    }
                    .buttonStyle(.plain)
                    .liquidSurface(Capsule(), tint: legibility, interactive: true)
                    .glassEffectID("action", in: glass)
                    .transition(.opacity.combined(with: .scale(scale: 0.6, anchor: .leading)))
                    .help("Opens Privacy & Security › Microphone")
                } else if model.cameraMode {
                    Button(action: onCameraOff) {
                        Text("Turn off")
                            .font(.callout.weight(.semibold))
                            .foregroundStyle(.primary)
                            .padding(.horizontal, 16)
                            .frame(height: Self.height(notice))
                            .contentShape(.capsule)
                    }
                    .buttonStyle(.plain)
                    .liquidSurface(Capsule(), tint: legibility, interactive: true)
                    .glassEffectID("camera", in: glass)
                    .transition(.opacity.combined(with: .scale(scale: 0.6, anchor: .leading)))
                    .accessibilityLabel("Turn the camera off")
                    .help("Turns the camera off")
                }
            }
        }
        // The island grows out of the menu bar: narrow and short, then springs to its size.
        .scaleEffect(x: state.visible || reduceMotion ? 1 : 0.5, y: state.visible || reduceMotion ? 1 : 0.6, anchor: .top)
        .offset(y: state.visible || reduceMotion ? 0 : -10)
        .opacity(state.visible ? 1 : 0)
        .animation(state.visible ? (reduceMotion ? .easeOut(duration: 0.18) : .spring(duration: 0.45, bounce: 0.22)) : .easeIn(duration: 0.18), value: state.visible)
        .animation(reduceMotion ? .easeOut(duration: 0.18) : .spring(duration: 0.42, bounce: 0.2), value: notice)
        .animation(reduceMotion ? .easeOut(duration: 0.18) : .spring(duration: 0.38, bounce: 0.12), value: model.presence)
        .animation(reduceMotion ? .easeOut(duration: 0.18) : .spring(duration: 0.42, bounce: 0.2), value: model.cameraMode)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .padding(.top, 6)
    }

    private func island(_ companion: Companion, _ notice: TalkNotice?) -> some View {
        HStack(spacing: 10) {
            ZStack {
                ListeningAnimation(companion: companion, phase: model.presence, level: model.micLevel, onDark: colorScheme == .dark)
                    .opacity(notice == nil ? 1 : 0)
                    .scaleEffect(notice == nil || reduceMotion ? 1 : 0.6)
                if let notice {
                    // The talk's outcome lands where her mark was: the ring closes and the cross draws.
                    StatusMorph(state: .failure, size: 22, failure: Self.tone(notice))
                        .transition(.opacity)
                }
            }
            .frame(width: 30, height: 30)
            VStack(alignment: .leading, spacing: 0) {
                HStack(spacing: 6) {
                    Text(companion.fullName)
                        .font(.system(.subheadline, design: .rounded).weight(.semibold))
                        .foregroundStyle(.primary)
                    if model.cameraMode {
                        // Camera mode: the camera stays on while you talk (the camera light says so too).
                        Label {
                            Text("Camera on").foregroundStyle(.primary)
                        } icon: {
                            Image(systemName: "video.fill").foregroundStyle(.green)
                        }
                        .labelStyle(.titleAndIcon)
                        .font(.caption.weight(.semibold))
                        .transition(.opacity)
                    }
                }
                if let words = reminderWords(notice) {
                    // A reminder going off with the window closed: her own words, as she says them.
                    Text(words)
                        .font(.subheadline)
                        .foregroundStyle(.primary)
                        .lineLimit(3)
                        .truncationMode(.tail)
                        .frame(width: words.count > Self.oneLine ? 330 : nil, alignment: .leading)
                        .fixedSize(horizontal: words.count <= Self.oneLine, vertical: true)
                        .transition(.opacity)
                } else {
                    MorphText(text: notice?.text ?? note ?? caption)
                        .font(.subheadline.weight(notice == nil ? .regular : .medium))
                        .foregroundStyle(notice == nil ? .secondary : .primary)
                }
            }
            .fixedSize()
        }
        .padding(.leading, 10)
        .padding(.trailing, 20)
        .padding(.vertical, reminderWords(notice) == nil ? 0 : 8)
        .frame(minHeight: Self.height(notice))
        .frame(minWidth: 168, alignment: .leading)
        .fixedSize()
        .accessibilityElement(children: .combine)
    }

    /// A little body inside the glass so the caption holds over busy text, as the system's own
    /// glass does for content; lighter on a light Mac, darker on a dark one.
    private var legibility: Color {
        colorScheme == .dark ? Color.black.opacity(0.22) : Color.white.opacity(0.4)
    }

    /// A notice stands a little taller, the way an alert pushes the island open.
    private static func height(_ notice: TalkNotice?) -> CGFloat { notice == nil ? 46 : 52 }

    /// Longer than this, a reminder's words wrap at a fixed width.
    private static let oneLine = 44

    /// Her words while she says a reminder (`model.reminderCaption`).
    private func reminderWords(_ notice: TalkNotice?) -> String? {
        notice == nil && model.presence == .speaking ? model.reminderCaption : nil
    }

    /// A calm line after a hands-free talk ends on its own; no cross, no button.
    private var note: String? { model.presence == .idle ? model.talkNote : nil }

    /// Hands-free says what happens next, so the owner knows the mic will open again.
    private var caption: String {
        switch (model.presence, model.handsFree) {
        case (.listening, false): "Listening"
        case (.listening, true): "Listening, hands-free"
        case (.thinking, _): model.looking?.caption ?? "Thinking"
        case (.speaking, false): "Talking"
        case (.speaking, true): "Talking, then listening"
        case (.idle, _): model.cameraMode ? "A picture with each message" : " "
        }
    }

    /// Red when something needs fixing; amber when trying again is enough.
    private static func tone(_ notice: TalkNotice) -> Color {
        switch notice {
        case .unheard, .busy, .voicesStarting, .listeningOff, .accessibilityDenied, .windowTrouble, .limited: Color(hex: 0xF5A524)
        case .micDenied, .hubDown, .failed: Color(hex: 0xF0524F)
        }
    }
}
