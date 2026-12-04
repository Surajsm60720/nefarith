import AppKit
import SwiftUI

/// A small glass pill under the menu bar that shows she's listening, thinking or talking
/// while you're in another app, or with the window closed (native talk), plus a short note
/// when a talk didn't go through. It never takes focus and ignores clicks except its own.
///
/// Cheap by construction: one Canvas (her mark) at 60 fps or less while she's active, and the
/// SwiftUI content is removed once the pill has left, so nothing ticks while it's hidden.
@MainActor
final class ListeningHUDController {
    private let model: AppModel
    private let panel: NSPanel
    private let state = HUDState()
    private var hideTask: Task<Void, Never>?
    /// Room for the widest note and its button, and for the glass's shadow.
    private static let size = NSSize(width: 480, height: 90)

    init(model: AppModel, onAction: @escaping () -> Void) {
        self.model = model
        panel = NSPanel(
            contentRect: NSRect(x: 0, y: 0, width: 480, height: 90),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered, defer: true)
        panel.isFloatingPanel = true
        panel.level = .statusBar
        panel.backgroundColor = .clear
        panel.isOpaque = false
        panel.hasShadow = false
        panel.hidesOnDeactivate = false
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
        let host = ClickThroughHostingView(rootView: AnyView(ListeningPill(state: state, onAction: onAction).environment(model)))
        // The panel keeps its size; the pill grows and shrinks inside it.
        host.sizingOptions = []
        panel.contentView = host
        observe()
    }

    private func observe() {
        withObservationTracking {
            _ = model.presence
            _ = model.prefs.showListeningHUD
            _ = model.talkNotice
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
        let show = (active || model.talkNotice != nil) && !theatreFront && !model.menuBarPopoverOpen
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

    var body: some View {
        ZStack(alignment: .top) {
            if state.mounted {
                PillBody(state: state, onAction: onAction)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
    }
}

/// Always night glass, like the stage: her colours are made for it, and it reads the same over
/// a light or a dark menu bar.
private struct PillBody: View {
    @Environment(AppModel.self) private var model
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let state: HUDState
    let onAction: () -> Void

    var body: some View {
        let companion = model.onStage
        let notice = model.presence == .idle ? model.talkNotice : nil
        HStack(spacing: 10) {
            ZStack {
                ListeningAnimation(companion: companion, phase: model.presence, level: model.micLevel)
                    .opacity(notice == nil ? 1 : 0.35)
                    .scaleEffect(notice == nil || reduceMotion ? 1 : 0.8)
                if let notice {
                    // The talk's outcome lands on her mark: the ring closes and the cross draws.
                    StatusMorph(state: .failure, size: 20, failure: Self.tone(notice), ink: Theme.night)
                        .transition(.opacity)
                }
            }
            .frame(width: 30, height: 30)
            VStack(alignment: .leading, spacing: 1) {
                Text(companion.shortName)
                    .font(.system(.subheadline, design: .rounded).weight(.semibold))
                    .foregroundStyle(Theme.moon)
                MorphText(text: notice?.text ?? caption)
                    .font(.caption.weight(notice == nil ? .regular : .medium))
                    .foregroundStyle(notice == nil ? Theme.moonDim : Theme.moon)
            }
            .fixedSize()
            Spacer(minLength: 0)
            if let title = notice?.actionTitle {
                // Our own glass, not `.glass`: the panel is never key, and a system button
                // would draw itself as inactive.
                Button(action: onAction) {
                    Text(title)
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(Theme.moon)
                        .padding(.horizontal, 12)
                        .frame(height: 28)
                        .contentShape(.capsule)
                }
                .buttonStyle(.plain)
                .glassSurface(.capsule, tint: Color.white.opacity(0.08), interactive: true)
                    .transition(.opacity.combined(with: .scale(scale: 0.9, anchor: .trailing)))
            }
        }
        .padding(.leading, 9)
        .padding(.trailing, notice?.actionTitle == nil ? 18 : 8)
        .frame(height: 48)
        .frame(minWidth: 172)
        .fixedSize()
        .glassSurface(.capsule, tint: Theme.night.opacity(0.78))
        .overlay {
            // A hairline in her colour, so the pill says who it is before you read it.
            Capsule().strokeBorder(companion.glow.opacity(notice == nil ? 0.28 : 0.12), lineWidth: 0.75)
        }
        .shadow(color: .black.opacity(0.28), radius: 10, y: 4)
        .environment(\.colorScheme, .dark)
        .scaleEffect(state.visible || reduceMotion ? 1 : 0.86, anchor: .top)
        .offset(y: state.visible || reduceMotion ? 0 : -14)
        .opacity(state.visible ? 1 : 0)
        .animation(state.visible ? Theme.settle : .easeIn(duration: 0.2), value: state.visible)
        .animation(reduceMotion ? .easeOut(duration: 0.18) : .spring(duration: 0.4, bounce: 0.18), value: notice)
        .animation(.easeOut(duration: 0.2), value: model.presence)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .padding(.top, 4)
        .accessibilityElement(children: .combine)
    }

    private var caption: String {
        switch model.presence {
        case .listening: "Listening"
        case .thinking: "Thinking"
        case .speaking: "Talking"
        case .idle: " "
        }
    }

    /// Red when something needs fixing; amber when trying again is enough.
    private static func tone(_ notice: TalkNotice) -> Color {
        switch notice {
        case .unheard, .busy, .voicesStarting: Color(hex: 0xFFC163)
        case .micDenied, .hubDown, .failed: Color(hex: 0xFF6B6B)
        }
    }
}
