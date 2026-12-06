import AppKit
import SwiftUI

// MARK: - History

/// Pages opened inside a Settings section, with the ones gone back from kept for going forward,
/// as in Safari: opening a new page drops them.
struct PageHistory<Route: Hashable & Sendable>: Hashable, Sendable {
    private(set) var path: [Route] = []
    /// Pages gone back from, the nearest last.
    private(set) var ahead: [Route] = []

    var canGoBack: Bool { !path.isEmpty }
    var canGoForward: Bool { !ahead.isEmpty }

    mutating func push(_ route: Route) {
        path.append(route)
        ahead.removeAll()
    }

    @discardableResult
    mutating func go(_ move: PageMove) -> Bool {
        switch move {
        case .back:
            guard let last = path.popLast() else { return false }
            ahead.append(last)
        case .forward:
            guard let next = ahead.popLast() else { return false }
            path.append(next)
        }
        return true
    }

    /// The path a move would show, or nil when there's nowhere to go.
    func path(after move: PageMove) -> [Route]? {
        var copy = self
        return copy.go(move) ? copy.path : nil
    }
}

/// A back or forward swipe in progress: the page follows the fingers.
struct PageSwipe: Equatable, Sendable {
    var move: PageMove
    /// 0...1 of the way to the other page.
    var progress: CGFloat
}

// MARK: - Events

/// Two-finger swipes, three-finger swipes and a mouse's side buttons in the Settings window,
/// going back and forward inside Connections. Watches only that window's events, takes only the
/// ones it acts on, and leaves vertical scrolling alone.
@MainActor
final class SettingsSwipe {
    private let nav: SettingsNavigation
    private weak var window: NSWindow?
    private let tracker = SwipeTracker()
    private var monitor: Any?
    private var observers: [NSObjectProtocol] = []

    init(nav: SettingsNavigation, window: NSWindow) {
        self.nav = nav
        self.window = window
        tracker.allowance = { [weak self] event in self?.allowance(event) ?? SwipeAllowance() }
        tracker.changed = { [weak nav] direction, progress in
            nav?.swipe = PageSwipe(move: PageMove(direction), progress: progress)
        }
        tracker.ended = { [weak nav] direction, completed in
            nav?.finishSwipe(PageMove(direction), completed: completed)
        }
        // Closing the window or leaving it mid-swipe puts the page back where it was.
        for name in [NSWindow.willCloseNotification, NSWindow.didResignKeyNotification] {
            observers.append(NotificationCenter.default.addObserver(forName: name, object: window, queue: .main) { [weak nav] _ in
                MainActor.assumeIsolated { nav?.swipe = nil }
            })
        }
        monitor = NSEvent.addLocalMonitorForEvents(matching: [.scrollWheel, .swipe, .otherMouseDown]) { [weak self] event in
            self?.handle(event) ?? event
        }
    }

    isolated deinit {
        if let monitor { NSEvent.removeMonitor(monitor) }
        observers.forEach(NotificationCenter.default.removeObserver)
    }

    private func handle(_ event: NSEvent) -> NSEvent? {
        guard let window, event.window === window else { return event }
        switch event.type {
        case .scrollWheel:
            return tracker.scrollWheel(event) ? nil : event
        case .swipe:
            guard let direction = tracker.swipe(event) else { return event }
            nav.go(PageMove(direction))
            return nil
        case .otherMouseDown:
            guard let move = PageMove(mouseButton: event.buttonNumber), allowance(event).allows(move.direction) else { return event }
            nav.go(move)
            return nil
        default:
            return event
        }
    }

    private func allowance(_ event: NSEvent) -> SwipeAllowance {
        guard window?.attachedSheet == nil else { return SwipeAllowance() }
        return SwipeAllowance(right: nav.canGo(.back), left: nav.canGo(.forward), blocked: SwipeTracker.overSidewaysScroller(event))
    }
}

// MARK: - The sliding page

/// Settings' detail column. While a swipe is in progress the page follows the fingers, like
/// System Settings: back slides the page right over the one before, which comes in from a little
/// to the left; forward brings the next page in from the right. With Reduce Motion nothing
/// slides; the page dims as you swipe, then switches.
struct SwipeStage<Current: View, Page: View>: View {
    @Environment(SettingsNavigation.self) private var nav
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let current: Current
    /// A still copy of the page a move would show (nil: the section's first page).
    let page: (ConnectionsRoute?) -> Page
    @State private var width: CGFloat = 0

    init(@ViewBuilder current: () -> Current, page: @escaping (ConnectionsRoute?) -> Page) {
        self.current = current()
        self.page = page
    }

    var body: some View {
        let swipe = nav.swipe
        let progress = swipe?.progress ?? 0
        let target = swipe.flatMap { nav.connectionsPath(after: $0.move) }
        let slides = !reduceMotion && target != nil
        let back = slides && swipe?.move == .back
        let forward = slides && swipe?.move == .forward
        // Where the page on the right begins.
        let edge = back ? progress * width : forward ? (1 - progress) * width : width

        ZStack(alignment: .topLeading) {
            if back, let target {
                // Uncovered as the page moves off, drifting in from a third of the way left.
                Color.clear
                    .frame(width: max(edge, 0))
                    .frame(maxHeight: .infinity)
                    .overlay(alignment: .topLeading) {
                        still(page(target.last)).frame(width: width).offset(x: -(width - edge) * 0.3)
                    }
                    .clipped()
            }
            current
                .offset(x: back ? edge : 0)
                .clipShape(LeadingClip(width: forward ? edge : nil))
                .opacity(reduceMotion && swipe != nil ? 1 - 0.4 * progress : 1)
            if forward, let target {
                still(page(target.last)).offset(x: edge)
            }
        }
        .clipped()
        .onGeometryChange(for: CGFloat.self, of: { $0.size.width }) { width = $0 }
    }

    private func still(_ view: Page) -> some View {
        view
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
            .allowsHitTesting(false)
            .accessibilityHidden(true)
    }
}

/// Clips to the leading `width` points; nil clips nothing.
private struct LeadingClip: Shape {
    var width: CGFloat?

    func path(in rect: CGRect) -> Path {
        guard let width else { return Path(rect.insetBy(dx: -1, dy: -1)) }
        return Path(CGRect(x: rect.minX, y: rect.minY, width: max(0, min(width, rect.width)), height: rect.height))
    }
}
