import AppKit
import SwiftUI

/// The first-launch quick guide: five small cards, each pointing at where something lives.
/// Return goes on, Escape skips; it never blocks the window underneath.
@MainActor
final class QuickGuideController {
    private let model: AppModel
    private weak var statusItem: StatusItemController?
    private unowned let actions: AppDelegate
    private var panel: NSPanel?
    private let state = GuideState()

    init(model: AppModel, statusItem: StatusItemController?, actions: AppDelegate) {
        self.model = model
        self.statusItem = statusItem
        self.actions = actions
    }

    func start() {
        state.index = 0
        actions.showTheatre()
        if panel == nil { makePanel() }
        show()
    }

    private func makePanel() {
        let panel = KeyPanel(
            contentRect: NSRect(x: 0, y: 0, width: GuideCard.width, height: 200),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered, defer: true)
        panel.isFloatingPanel = true
        panel.level = .floating
        panel.backgroundColor = .clear
        panel.isOpaque = false
        panel.hasShadow = false
        panel.becomesKeyOnlyIfNeeded = false
        let card = GuideCard(state: state, onNext: { [weak self] in self?.next() }, onSkip: { [weak self] in self?.finish() })
            .environment(model)
        let host = NSHostingView(rootView: card)
        host.safeAreaRegions = []
        panel.contentView = host
        self.panel = panel
    }

    #if DEBUG
    func debugNext() { next() }
    #endif

    private func next() {
        if state.index >= GuideStop.all.count - 1 { finish(); return }
        state.index += 1
        show()
    }

    private func finish() {
        model.prefs.guideCompleted = true
        panel?.orderOut(nil)
    }

    private func show() {
        guard let panel, let host = panel.contentView else { return }
        let stop = GuideStop.all[state.index]
        state.arrow = stop.anchor == .center ? .none : (stop.anchor == .micButton ? .down : .up)
        host.layoutSubtreeIfNeeded()
        let size = NSSize(width: GuideCard.panelWidth, height: host.fittingSize.height)
        panel.setContentSize(size)
        let tip = anchorPoint(stop.anchor)
        // Where the arrow sits along the panel, before keeping the panel on screen.
        let preferred: CGFloat = state.arrow == .none ? size.width / 2 : 52
        var origin = NSPoint(x: tip.x - preferred, y: 0)
        switch state.arrow {
        case .up: origin.y = tip.y - size.height
        case .down: origin.y = tip.y
        case .none: origin.y = tip.y - size.height / 2
        }
        if let screen = NSScreen.screens.first(where: { $0.frame.contains(tip) }) ?? NSScreen.main {
            let v = screen.visibleFrame.insetBy(dx: 8, dy: 0)
            origin.x = min(max(origin.x, v.minX), v.maxX - size.width)
        }
        // The arrow moves along the card so it still points at the anchor.
        state.arrowOffset = tip.x - origin.x
        panel.setFrameOrigin(origin)
        panel.orderFrontRegardless()
        panel.makeKey()
    }

    /// Screen points for each stop. Theatre positions follow the web layout's top bar,
    /// cast strip and composer (see apps/web/src/styles.css).
    private func anchorPoint(_ anchor: GuideStop.Anchor) -> NSPoint {
        let theatre = NSApp.windows.first { $0.title == "Nefarith" && $0.isVisible }?.frame
            ?? NSScreen.main?.visibleFrame ?? .zero
        switch anchor {
        case .statusItem:
            if let frame = statusItem?.item.button?.window?.frame { return NSPoint(x: frame.midX, y: frame.minY - 2) }
            return NSPoint(x: theatre.maxX - 40, y: theatre.maxY)
        case .menuButton: return NSPoint(x: theatre.minX + 106, y: theatre.maxY - 46)
        case .cast: return NSPoint(x: theatre.midX, y: theatre.maxY - 132)
        case .micButton: return NSPoint(x: theatre.midX - 290 * min(1, theatre.width / 1180), y: theatre.minY + 92)
        case .center: return NSPoint(x: theatre.midX, y: theatre.midY)
        }
    }
}

enum GuideArrow { case up, down, none }

@MainActor
@Observable
final class GuideState {
    var index = 0
    var arrow: GuideArrow = .up
    var arrowOffset: CGFloat = 40

    /// The arrow's centre in panel coordinates, kept clear of the card's rounded corners.
    var arrowX: CGFloat { min(max(arrowOffset, 12 + 24), GuideCard.panelWidth - 12 - 24) }
}

struct GuideStop {
    enum Anchor { case statusItem, menuButton, cast, micButton, center }
    let anchor: Anchor
    let symbol: String
    let title: String
    let body: (AppModel) -> String

    @MainActor static let all: [GuideStop] = [
        GuideStop(anchor: .statusItem, symbol: "moon.stars.fill", title: "She lives in your menu bar",
                  body: { _ in "Click the moon to talk, bring someone in or jot a reminder. Right-click it for more. It moves while she's listening." }),
        GuideStop(anchor: .cast, symbol: "person.3.fill", title: "Five companions",
                  body: { _ in "Click a name to bring her on stage, or just say it: “Hey Yuri.”" }),
        GuideStop(anchor: .micButton, symbol: "mic.fill", title: "Talk or type",
                  body: { m in
                      let shortcut = m.prefs.talkShortcutEnabled ? " From any app, press \(m.prefs.talkShortcut.displayString)." : ""
                      return "Tap the mic to talk hands-free, or hold Space for one line.\(shortcut)"
                  }),
        GuideStop(anchor: .menuButton, symbol: "line.3.horizontal", title: "Chats, memory and reminders",
                  body: { _ in "Past conversations, what she remembers about you, and your reminders are in this menu." }),
        GuideStop(anchor: .center, symbol: "gearshape.fill", title: "Make it yours",
                  body: { _ in "Change the chat model, voices, shortcuts and look in Settings (⌘,). Show this guide again from the Help menu." }),
    ]
}

private struct GuideCard: View {
    static let width: CGFloat = 300
    /// The card plus the 12 pt margin on each side.
    static let panelWidth: CGFloat = width + 24
    @Environment(AppModel.self) private var model
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let state: GuideState
    let onNext: () -> Void
    let onSkip: () -> Void

    var body: some View {
        let stop = GuideStop.all[state.index]
        let last = state.index == GuideStop.all.count - 1
        let tint = model.prefs.activeCompanion.glow
        // Card and arrow are one liquid shape: the pointer melts into the card through a neck.
        GlassGroup(spacing: 8) {
            VStack(spacing: 0) {
                if state.arrow == .up { arrow(up: true) }
                VStack(alignment: .leading, spacing: Theme.Space.s) {
                    HStack(spacing: Theme.Space.s + 2) {
                        Image(systemName: stop.symbol)
                            .font(.system(size: 13, weight: .semibold))
                            .foregroundStyle(Theme.night)
                            .frame(width: 28, height: 28)
                            .background(tint, in: .circle)
                            .contentTransition(.symbolEffect(.replace))
                        MorphText(text: stop.title)
                            .font(.headline)
                    }
                    Text(stop.body(model))
                        .font(.callout)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                        .id(state.index)
                        .transition(reduceMotion ? .opacity : .opacity.combined(with: .offset(y: 4)))
                    HStack(spacing: Theme.Space.s) {
                        steps(tint: tint)
                        Spacer()
                        if !last {
                            Button("Skip", action: onSkip)
                                .keyboardShortcut(.cancelAction)
                                .buttonStyle(.borderless)
                        }
                        Button(last ? "Done" : "Next", action: onNext)
                            .keyboardShortcut(.defaultAction)
                            .buttonStyle(.glassProminent)
                            .tint(model.prefs.activeCompanion.accent)
                    }
                    .padding(.top, 4)
                }
                .padding(Theme.Space.m + 2)
                .frame(width: Self.width, alignment: .leading)
                .glassSurface(.rect(cornerRadius: Theme.Radius.panel))
                if state.arrow == .down { arrow(up: false) }
            }
        }
        .animation(reduceMotion ? .easeOut(duration: 0.2) : Theme.settle, value: state.index)
        .padding(12)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Quick guide, step \(state.index + 1) of \(GuideStop.all.count)")
    }

    /// Where you are in the guide: a dot per stop, the current one stretched in her colour.
    private func steps(tint: Color) -> some View {
        HStack(spacing: 5) {
            ForEach(GuideStop.all.indices, id: \.self) { i in
                Capsule()
                    .fill(i == state.index ? tint : Color.secondary.opacity(i < state.index ? 0.55 : 0.25))
                    .frame(width: i == state.index ? 16 : 6, height: 6)
            }
        }
        .accessibilityElement()
        .accessibilityLabel("Step \(state.index + 1) of \(GuideStop.all.count)")
    }

    /// A small pointer under or over the card, slid along to the anchor.
    private func arrow(up: Bool) -> some View {
        HStack(spacing: 0) {
            Spacer().frame(width: max(0, state.arrowX - 12 - 9))
            Color.clear
                .frame(width: 18, height: 9)
                .glassEffect(.regular, in: Triangle(up: up))
            Spacer(minLength: 0)
        }
        .frame(width: Self.width)
    }
}

private struct Triangle: Shape {
    /// Points up (the card hangs under it) or down.
    var up = false

    func path(in rect: CGRect) -> Path {
        var p = Path()
        let base = up ? rect.maxY : rect.minY
        p.move(to: CGPoint(x: rect.minX, y: base))
        p.addLine(to: CGPoint(x: rect.maxX, y: base))
        p.addLine(to: CGPoint(x: rect.midX, y: up ? rect.minY : rect.maxY))
        p.closeSubpath()
        return p
    }
}

/// A floating panel that takes keyboard focus (Return, Escape) without activating the app.
private final class KeyPanel: NSPanel {
    override var canBecomeKey: Bool { true }
}
