import AppKit

// Two-finger swipes the way Safari and System Settings take them: horizontal scroll events with
// phases, handed to `NSEvent.trackSwipeEvent` once the fingers clearly go sideways. The system
// then follows the fingers, decides on release (distance or a flick), and animates the rest, so
// the threshold and spring match every other Mac app. Settings goes back and forward with it;
// the stage closes its drawer and Script.

/// Which way a swipe goes, in scrolling's terms: `.right` is a positive scrolling delta (the
/// fingers moving right with natural scrolling), which is "back" in Safari and System Settings.
/// The system's swipe amount uses the same sign, so the owner's scroll direction is honoured.
enum SwipeDirection: Equatable, Sendable {
    case right, left

    init?(delta: CGFloat) {
        if delta > 0 { self = .right } else if delta < 0 { self = .left } else { return nil }
    }

    /// A three-finger swipe (`swipe(with:)`, when the owner set "Swipe between pages" to three
    /// fingers): a positive deltaX is back, as in Safari and Chrome.
    init?(swipeDeltaX: CGFloat) {
        if swipeDeltaX > 0.5 { self = .right } else if swipeDeltaX < -0.5 { self = .left } else { return nil }
    }

    /// How far along this swipe is, 0...1, from the tracking handler's signed amount.
    func progress(_ gestureAmount: CGFloat) -> CGFloat {
        min(max(self == .right ? gestureAmount : -gestureAmount, 0), 1)
    }

    /// The tracking range: only this direction moves freely; the other is dampened.
    var dampen: (min: CGFloat, max: CGFloat) { self == .right ? (0, 1) : (-1, 0) }

    /// The swipe finished on the far side: the system animates the amount to ±1 when the
    /// release completes it, and to 0 when it springs back.
    func completed(finalAmount: CGFloat) -> Bool { progress(finalAmount) >= 0.5 }
}

/// Decides from a gesture's first scroll events whether it's a sideways swipe or a scroll, then
/// keeps that answer for the rest of the gesture (direction lock): a vertical scroll that drifts
/// sideways stays a scroll, and a swipe never turns into one.
struct SwipeIntent: Equatable, Sendable {
    /// Points of travel before deciding, so a resting finger's jitter decides nothing.
    static let decideAfter: CGFloat = 8
    /// Sideways travel must be at least this many times the vertical travel.
    static let dominance: CGFloat = 2

    enum Verdict: Equatable, Sendable { case undecided, swipe(SwipeDirection), scroll }

    private(set) var verdict: Verdict = .undecided
    private var dx: CGFloat = 0
    private var dy: CGFloat = 0

    /// Adds one event's deltas; returns the verdict, which no longer changes once decided.
    mutating func feed(dx: CGFloat, dy: CGFloat) -> Verdict {
        guard verdict == .undecided else { return verdict }
        self.dx += dx
        self.dy += dy
        let sideways = abs(self.dx), vertical = abs(self.dy)
        guard max(sideways, vertical) >= Self.decideAfter else { return .undecided }
        if sideways >= vertical * Self.dominance, let direction = SwipeDirection(delta: self.dx) {
            verdict = .swipe(direction)
        } else {
            verdict = .scroll
        }
        return verdict
    }
}

/// What a swipe may do at the moment it's recognised.
struct SwipeAllowance: Equatable, Sendable {
    var right = false
    var left = false
    /// The pointer is over something that scrolls sideways itself: that scroll wins.
    var blocked = false

    func allows(_ direction: SwipeDirection) -> Bool {
        !blocked && (direction == .right ? right : left)
    }
}

/// Settings' page moves, from a swipe, a three-finger swipe or a mouse's side buttons.
enum PageMove: Equatable, Sendable {
    case back, forward

    init(_ direction: SwipeDirection) { self = direction == .right ? .back : .forward }

    /// A mouse's side buttons: button 3 is back, 4 is forward.
    init?(mouseButton: Int) {
        switch mouseButton {
        case 3: self = .back
        case 4: self = .forward
        default: return nil
        }
    }

    var direction: SwipeDirection { self == .back ? .right : .left }
}

/// Feeds scroll events to `SwipeIntent` and, when a sideways swipe is allowed, hands the gesture
/// to the system's swipe tracking. Vertical scrolls, momentum, mice with notched wheels and
/// anything not allowed pass through untouched.
@MainActor
final class SwipeTracker {
    /// What a swipe may do now, asked once per gesture when it's recognised.
    var allowance: (NSEvent) -> SwipeAllowance = { _ in SwipeAllowance() }
    /// The swipe moved: its direction and progress 0...1. Called with 0 when it starts.
    var changed: (SwipeDirection, CGFloat) -> Void = { _, _ in }
    /// The swipe and its animation finished: completed, or sprung back.
    var ended: (SwipeDirection, Bool) -> Void = { _, _ in }

    private var intent = SwipeIntent()
    /// The swipe being tracked, until its animation finishes.
    private var tracking: SwipeDirection?
    private var lastCallback = Date.distantPast

    /// Takes a scroll event; true when the swipe took it, so it isn't passed on.
    func scrollWheel(_ event: NSEvent) -> Bool {
        guard event.type == .scrollWheel, event.hasPreciseScrollingDeltas, event.momentumPhase.isEmpty else { return false }
        // The owner's "Swipe between pages" (Trackpad settings): off, or set to three fingers.
        guard NSEvent.isSwipeTrackingFromScrollEventsEnabled else { return false }
        if event.phase.contains(.began) || event.phase.contains(.mayBegin) {
            // A tracker that never reported back doesn't block the next gesture, and its swipe
            // counts as sprung back.
            if let stale = tracking, Date().timeIntervalSince(lastCallback) > 2 {
                tracking = nil
                ended(stale, false)
            }
            intent = SwipeIntent()
            return false
        }
        guard event.phase.contains(.changed), tracking == nil, intent.verdict == .undecided else { return false }
        guard case .swipe(let direction) = intent.feed(dx: event.scrollingDeltaX, dy: event.scrollingDeltaY),
              allowance(event).allows(direction) else { return false }

        tracking = direction
        lastCallback = Date()
        changed(direction, 0)
        let range = direction.dampen
        event.trackSwipeEvent(options: [.lockDirection, .clampGestureAmount], dampenAmountThresholdMin: range.min, max: range.max) { [weak self] amount, _, complete, stop in
            MainActor.assumeIsolated {
                guard let self else { stop.pointee = true; return }
                self.lastCallback = Date()
                self.changed(direction, direction.progress(amount))
                if complete {
                    self.tracking = nil
                    self.ended(direction, direction.completed(finalAmount: amount))
                }
            }
        }
        return true
    }

    /// A three-finger swipe, when allowed: its direction. It arrives whole, so there's nothing to track.
    func swipe(_ event: NSEvent) -> SwipeDirection? {
        guard event.type == .swipe, tracking == nil, let direction = SwipeDirection(swipeDeltaX: event.deltaX),
              allowance(event).allows(direction) else { return nil }
        return direction
    }

    /// The pointer is over a view that scrolls sideways itself (an AppKit scroll view wider than its clip).
    static func overSidewaysScroller(_ event: NSEvent) -> Bool {
        guard let content = event.window?.contentView else { return false }
        var view = content.hitTest(content.convert(event.locationInWindow, from: nil))
        while let current = view {
            if let scroll = current as? NSScrollView, scroll.hasHorizontalScroller,
               let document = scroll.documentView, document.frame.width > scroll.contentView.bounds.width + 1 {
                return true
            }
            view = current.superview
        }
        return false
    }
}
