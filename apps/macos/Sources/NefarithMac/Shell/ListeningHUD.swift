import AppKit
import SwiftUI

/// A small glass pill under the menu bar that shows she's listening, thinking or talking
/// while you're in another app, or with the window closed (native talk), plus a short note
/// when a talk didn't go through. It never takes focus and ignores clicks except its own.
@MainActor
final class ListeningHUDController {
    private let model: AppModel
    private let panel: NSPanel
    private let state = HUDState()
    private var hideTask: Task<Void, Never>?

    init(model: AppModel, onAction: @escaping () -> Void) {
        self.model = model
        panel = NSPanel(
            contentRect: NSRect(x: 0, y: 0, width: 380, height: 64),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered, defer: true)
        panel.isFloatingPanel = true
        panel.level = .statusBar
        panel.backgroundColor = .clear
        panel.isOpaque = false
        panel.hasShadow = false
        panel.hidesOnDeactivate = false
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
        panel.contentView = ClickThroughHostingView(rootView: AnyView(ListeningPill(state: state, onAction: onAction).environment(model)))
        observe()
    }

    private func observe() {
        withObservationTracking {
            _ = model.presence
            _ = model.prefs.showListeningHUD
            _ = model.talkNotice
        } onChange: { [weak self] in
            Task { @MainActor in
                self?.update()
                self?.observe()
            }
        }
    }

    private func update() {
        let theatreFront = NSApp.isActive && NSApp.keyWindow?.title == "Nefarith"
        // A note about a failed talk always shows: it's the only answer the owner gets.
        let active = model.presence != .idle && model.prefs.showListeningHUD
        let show = (active || model.talkNotice != nil) && !theatreFront
        hideTask?.cancel()
        if show {
            position()
            panel.orderFrontRegardless()
            state.visible = true
        } else if state.visible {
            state.visible = false
            // Let the pill finish leaving before the window goes.
            hideTask = Task { [panel] in
                try? await Task.sleep(for: .milliseconds(350))
                if !Task.isCancelled { panel.orderOut(nil) }
            }
        }
    }

    /// Top centre of the screen with the pointer, just under the menu bar.
    private func position() {
        let screen = NSScreen.screens.first { $0.frame.contains(NSEvent.mouseLocation) } ?? NSScreen.main
        guard let screen else { return }
        let visible = screen.visibleFrame
        let size = panel.frame.size
        panel.setFrameOrigin(NSPoint(x: visible.midX - size.width / 2, y: visible.maxY - size.height - 6))
    }
}

@MainActor
@Observable
final class HUDState {
    var visible = false
}

/// The pill's buttons take the first click: the panel never becomes key.
private final class ClickThroughHostingView: NSHostingView<AnyView> {
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}

private struct ListeningPill: View {
    @Environment(AppModel.self) private var model
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let state: HUDState
    let onAction: () -> Void

    var body: some View {
        let companion = model.onStage
        let notice = model.presence == .idle ? model.talkNotice : nil
        HStack(spacing: 10) {
            ListeningAnimation(companion: companion, phase: model.presence, level: model.micLevel)
                .frame(width: 30, height: 30)
            VStack(alignment: .leading, spacing: 1) {
                Text(companion.shortName)
                    .font(.system(.subheadline, design: .rounded).weight(.semibold))
                    .foregroundStyle(.white)
                Text(notice?.text ?? caption)
                    .font(.caption)
                    .foregroundStyle(.white.opacity(notice == nil ? 0.7 : 0.9))
                    .lineLimit(1)
                    .fixedSize()
                    .contentTransition(.opacity)
            }
            Spacer(minLength: 0)
            if let title = notice?.actionTitle {
                Button(title, action: onAction)
                    .buttonStyle(.glass)
                    .controlSize(.small)
            }
        }
        .padding(.leading, 12)
        .padding(.trailing, notice?.actionTitle == nil ? 18 : 8)
        .frame(width: notice == nil ? 200 : nil, height: 48)
        .frame(minWidth: 200)
        .glassEffect(.regular.tint(Theme.night.opacity(0.55)), in: .capsule)
        .environment(\.colorScheme, .dark)
        .scaleEffect(state.visible || reduceMotion ? 1 : 0.86, anchor: .top)
        .offset(y: state.visible || reduceMotion ? 0 : -14)
        .opacity(state.visible ? 1 : 0)
        .animation(Theme.settle, value: state.visible)
        .animation(.easeOut(duration: 0.2), value: model.presence)
        .animation(reduceMotion ? nil : Theme.settle, value: notice)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .padding(.top, 4)
        .accessibilityElement(children: .combine)
    }

    private var caption: String {
        switch model.presence {
        case .listening: "Listening"
        case .thinking: "Thinking"
        case .speaking: "Talking"
        case .idle: ""
        }
    }
}
