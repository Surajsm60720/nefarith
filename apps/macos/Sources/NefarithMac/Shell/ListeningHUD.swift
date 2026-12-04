import AppKit
import SwiftUI

/// A small glass pill under the menu bar that shows she's listening, thinking or talking
/// while you're in another app. It never takes focus and ignores clicks except its own.
@MainActor
final class ListeningHUDController {
    private let model: AppModel
    private let panel: NSPanel
    private let state = HUDState()
    private var hideTask: Task<Void, Never>?

    init(model: AppModel) {
        self.model = model
        panel = NSPanel(
            contentRect: NSRect(x: 0, y: 0, width: 300, height: 64),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered, defer: true)
        panel.isFloatingPanel = true
        panel.level = .statusBar
        panel.backgroundColor = .clear
        panel.isOpaque = false
        panel.hasShadow = false
        panel.hidesOnDeactivate = false
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
        panel.contentView = NSHostingView(rootView: ListeningPill(state: state).environment(model))
        observe()
    }

    private func observe() {
        withObservationTracking {
            _ = model.presence
            _ = model.prefs.showListeningHUD
        } onChange: { [weak self] in
            Task { @MainActor in
                self?.update()
                self?.observe()
            }
        }
    }

    private func update() {
        let theatreFront = NSApp.isActive && NSApp.keyWindow?.title == "Nefarith"
        let show = model.presence != .idle && model.prefs.showListeningHUD && !theatreFront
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

private struct ListeningPill: View {
    @Environment(AppModel.self) private var model
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let state: HUDState

    var body: some View {
        let companion = model.onStage
        HStack(spacing: 10) {
            ListeningAnimation(companion: companion, phase: model.presence, level: model.micLevel)
                .frame(width: 30, height: 30)
            VStack(alignment: .leading, spacing: 1) {
                Text(companion.shortName)
                    .font(.system(.subheadline, design: .rounded).weight(.semibold))
                    .foregroundStyle(.white)
                Text(caption)
                    .font(.caption)
                    .foregroundStyle(.white.opacity(0.7))
                    .contentTransition(.opacity)
            }
            Spacer(minLength: 0)
        }
        .padding(.leading, 12)
        .padding(.trailing, 18)
        .frame(width: 200, height: 48)
        .glassEffect(.regular.tint(Theme.night.opacity(0.55)), in: .capsule)
        .environment(\.colorScheme, .dark)
        .scaleEffect(state.visible || reduceMotion ? 1 : 0.86, anchor: .top)
        .offset(y: state.visible || reduceMotion ? 0 : -14)
        .opacity(state.visible ? 1 : 0)
        .animation(Theme.settle, value: state.visible)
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
        case .idle: ""
        }
    }
}
