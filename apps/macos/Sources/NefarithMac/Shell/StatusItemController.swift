import AppKit
import SwiftUI

/// The menu bar item: the crescent when idle, her animation while she's with you. A click opens
/// the glass popover (talk, bring someone in, quick add); a right click or Control-click opens the
/// classic menu, with Quit.
@MainActor
final class StatusItemController: NSObject, NSMenuDelegate {
    let item: NSStatusItem
    private let model: AppModel
    private unowned let actions: AppDelegate
    private var timer: Timer?
    private let start = Date()
    private let menu = NSMenu()
    private lazy var popover: MenuBarPopoverController = {
        let popover = MenuBarPopoverController(model: model, actions: actions)
        popover.onChange = { [weak self] open in self?.showPressed(open) }
        return popover
    }()

    init(model: AppModel, actions: AppDelegate) {
        self.model = model
        self.actions = actions
        item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        super.init()
        item.button?.image = MenuBarIcon.idle()
        item.button?.setAccessibilityLabel("Nefarith")
        item.button?.toolTip = "Nefarith"
        menu.delegate = self
        menu.autoenablesItems = false
        item.button?.target = self
        item.button?.action = #selector(clicked(_:))
        item.button?.sendAction(on: [.leftMouseUp, .rightMouseUp])
        observe()
    }

    // MARK: Animation

    private func observe() {
        withObservationTracking {
            _ = model.presence
            _ = model.prefs.animateMenuBar
            _ = model.onStage
        } onChange: { [weak self] in
            Task { @MainActor in
                self?.updateAnimation()
                self?.observe()
            }
        }
        updateAnimation()
    }

    private func updateAnimation() {
        let animate = model.presence != .idle && model.prefs.animateMenuBar
            && !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
        if animate {
            item.length = MenuBarIcon.activeWidth
            guard timer == nil else { return }
            // 15 fps is plenty at this size and keeps the cost near zero.
            let timer = Timer(timeInterval: 1.0 / 15, repeats: true) { [weak self] _ in
                MainActor.assumeIsolated { self?.drawFrame() }
            }
            RunLoop.main.add(timer, forMode: .common)
            self.timer = timer
            drawFrame()
        } else {
            timer?.invalidate()
            timer = nil
            if model.presence != .idle {
                // Reduced motion: a still frame says she's active without moving.
                item.length = MenuBarIcon.activeWidth
                item.button?.image = MenuBarIcon.active(model.onStage, phase: model.presence, level: 0.5, t: 0.6)
            } else {
                item.length = NSStatusItem.squareLength
                item.button?.image = MenuBarIcon.idle()
            }
        }
        item.button?.setAccessibilityValue(ListeningAnimation.label(model.onStage, model.presence))
    }

    private func drawFrame() {
        let t = Date().timeIntervalSince(start)
        item.button?.image = MenuBarIcon.active(model.onStage, phase: model.presence, level: model.micLevel, t: t)
    }

    // MARK: Click

    @objc private func clicked(_ sender: NSStatusBarButton) {
        let event = NSApp.currentEvent
        let wantsMenu = event?.type == .rightMouseUp || event?.modifierFlags.contains(.control) == true
        if wantsMenu {
            popover.close()
            showMenu()
        } else {
            popover.toggle(from: sender)
        }
    }

    /// The classic menu, attached only while it's open so a left click keeps opening the popover.
    private func showMenu() {
        item.menu = menu
        item.button?.performClick(nil)
    }

    func menuDidClose(_ menu: NSMenu) {
        // Detach after the click that opened it has finished tracking.
        Task { @MainActor in self.item.menu = nil }
    }

    func closePopover() { popover.close() }

    /// After the click that toggled it has finished tracking, or AppKit clears the highlight again.
    private func showPressed(_ open: Bool) {
        Task { @MainActor [weak self] in
            try? await Task.sleep(for: .milliseconds(30))
            self?.item.button?.highlight(open)
        }
    }

    // MARK: Menu

    func menuNeedsUpdate(_ menu: NSMenu) {
        menu.removeAllItems()
        let companion = model.onStage

        let header = NSMenuItem()
        header.view = NSHostingView(rootView: MenuHeader(companion: companion, phase: model.presence, services: model.services))
        header.view?.frame.size = NSSize(width: 260, height: 54)
        menu.addItem(header)
        menu.addItem(.separator())

        let talk = action("Talk to \(companion.shortName)", #selector(talkNow))
        if model.prefs.talkShortcutEnabled {
            talk.title += "\t\(model.prefs.talkShortcut.displayString)"
        }
        talk.image = NSImage(systemSymbolName: "waveform", accessibilityDescription: nil)
        talk.showImage()
        menu.addItem(talk)

        let bring = NSMenuItem(title: "Bring In", action: nil, keyEquivalent: "")
        let sub = NSMenu()
        for c in Companion.allCases {
            let i = action(c.shortName, #selector(summon(_:)))
            i.representedObject = c.rawValue
            i.image = Self.dot(c.glow)
            i.showImage()
            i.state = c == companion ? .on : .off
            if let shortcut = model.prefs.companionShortcuts[c] { i.title += "\t\(shortcut.displayString)" }
            sub.addItem(i)
        }
        bring.submenu = sub
        menu.addItem(bring)

        menu.addItem(.separator())
        menu.addItem(action("Open Nefarith", #selector(openTheatre), key: "o"))
        menu.addItem(action("Settings…", #selector(openSettings), key: ","))
        menu.addItem(.separator())
        menu.addItem(action("Quit Nefarith", #selector(quit), key: "q"))
    }

    private func action(_ title: String, _ selector: Selector, key: String = "") -> NSMenuItem {
        let item = NSMenuItem(title: title, action: selector, keyEquivalent: key)
        item.target = self
        return item
    }

    private static func dot(_ color: Color) -> NSImage {
        let image = NSImage(size: NSSize(width: 10, height: 10), flipped: false) { rect in
            NSColor(color).setFill()
            NSBezierPath(ovalIn: rect.insetBy(dx: 1, dy: 1)).fill()
            return true
        }
        return image
    }

    #if DEBUG
    func debugOpenPopover() {
        if let button = item.button { popover.open(from: button) }
    }
    #endif

    @objc private func talkNow() { actions.talk() }
    @objc private func openTheatre() { actions.showTheatre() }
    @objc private func openSettings() { actions.showSettings() }
    @objc private func quit() { NSApp.terminate(nil) }
    @objc private func summon(_ sender: NSMenuItem) {
        guard let raw = sender.representedObject as? String, let c = Companion(rawValue: raw) else { return }
        actions.summon(c)
    }
}

/// The top of the menu: who's here and whether everything is running.
private struct MenuHeader: View {
    let companion: Companion
    let phase: PresencePhase
    let services: Services

    var body: some View {
        HStack(spacing: 10) {
            ZStack {
                Circle().fill(Theme.night)
                ListeningAnimation(companion: companion, phase: phase == .idle ? .thinking : phase, level: 0.3)
                    .padding(7)
            }
            .frame(width: 34, height: 34)
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.headline)
                Text(status).font(.caption).foregroundStyle(.secondary)
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 8)
    }

    private var title: String {
        switch phase {
        case .idle: "\(companion.shortName) is here"
        case .listening: "\(companion.shortName) is listening"
        case .thinking: "\(companion.shortName) is thinking"
        case .speaking: "\(companion.shortName) is talking"
        }
    }

    private var status: String { ServiceSummary.text(services) }
}

extension NSMenuItem {
    /// macOS 27 hides menu item images by default; these ones carry meaning (her colour).
    func showImage() {
        if #available(macOS 27.0, *) { preferredImageVisibility = .visible }
    }
}
