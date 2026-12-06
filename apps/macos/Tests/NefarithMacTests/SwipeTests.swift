import Foundation
import Testing
@testable import NefarithMac

/// Two-finger swipes: telling a swipe from a scroll, what each may do, and going back and forward.
struct SwipeTests {
    // MARK: Direction lock

    @Test func waitsForEnoughTravelBeforeDeciding() {
        var intent = SwipeIntent()
        #expect(intent.feed(dx: 3, dy: 0) == .undecided)
        #expect(intent.feed(dx: 4, dy: 0.5) == .undecided)
        #expect(intent.feed(dx: 2, dy: 0) == .swipe(.right))
    }

    @Test func aClearlySidewaysGestureIsASwipeEitherWay() {
        var right = SwipeIntent()
        #expect(right.feed(dx: 12, dy: 3) == .swipe(.right))
        var left = SwipeIntent()
        #expect(left.feed(dx: -10, dy: -4) == .swipe(.left))
    }

    @Test func aDiagonalOrVerticalGestureStaysAScroll() {
        var vertical = SwipeIntent()
        #expect(vertical.feed(dx: 1, dy: 9) == .scroll)
        // Sideways, but not twice the vertical: scrolling wins.
        var diagonal = SwipeIntent()
        #expect(diagonal.feed(dx: 10, dy: 6) == .scroll)
    }

    @Test func theFirstVerdictHoldsForTheWholeGesture() {
        var scroll = SwipeIntent()
        #expect(scroll.feed(dx: 0, dy: 10) == .scroll)
        // A scroll that drifts sideways later is still a scroll.
        #expect(scroll.feed(dx: 80, dy: 0) == .scroll)
        var swipe = SwipeIntent()
        #expect(swipe.feed(dx: 10, dy: 0) == .swipe(.right))
        // Coming back the other way or going vertical doesn't flip it.
        #expect(swipe.feed(dx: -40, dy: 30) == .swipe(.right))
    }

    @Test func aFastFlickDecidesOnItsFirstEvent() {
        var intent = SwipeIntent()
        #expect(intent.feed(dx: -26, dy: 2) == .swipe(.left))
    }

    // MARK: Progress and release

    @Test func progressIsTheAmountInTheSwipesOwnDirection() {
        #expect(SwipeDirection.right.progress(0.4) == 0.4)
        #expect(SwipeDirection.left.progress(-0.4) == 0.4)
        // Pulled the other way, it stays put.
        #expect(SwipeDirection.right.progress(-0.2) == 0)
        #expect(SwipeDirection.left.progress(1.3) == 0)
        #expect(SwipeDirection.right.progress(1.4) == 1)
    }

    @Test func onlyTheSwipesDirectionMovesFreely() {
        #expect(SwipeDirection.right.dampen.min == 0 && SwipeDirection.right.dampen.max == 1)
        #expect(SwipeDirection.left.dampen.min == -1 && SwipeDirection.left.dampen.max == 0)
    }

    /// The system decides on release (past the threshold or with a flick) and animates the amount
    /// to ±1 or back to 0; the swipe counts only when it lands on the far side.
    @Test func completesOnlyWhenTheSystemCarriesItThrough() {
        #expect(SwipeDirection.right.completed(finalAmount: 1))
        #expect(SwipeDirection.left.completed(finalAmount: -1))
        #expect(!SwipeDirection.right.completed(finalAmount: 0))
        #expect(!SwipeDirection.left.completed(finalAmount: 0))
        #expect(!SwipeDirection.left.completed(finalAmount: 1))
    }

    @Test func threeFingerSwipesMapLikeSafari() {
        #expect(SwipeDirection(swipeDeltaX: 1) == .right)
        #expect(SwipeDirection(swipeDeltaX: -1) == .left)
        #expect(SwipeDirection(swipeDeltaX: 0) == nil)
        #expect(SwipeDirection(swipeDeltaX: 0.2) == nil)
    }

    // MARK: What a swipe may do

    @Test func onlyAllowedDirectionsAndNeverOverASidewaysScroller() {
        let back = SwipeAllowance(right: true)
        #expect(back.allows(.right))
        #expect(!back.allows(.left))
        #expect(!SwipeAllowance().allows(.right))
        #expect(!SwipeAllowance(right: true, left: true, blocked: true).allows(.right))
    }

    @Test func mouseSideButtonsGoBackAndForward() {
        #expect(PageMove(mouseButton: 3) == .back)
        #expect(PageMove(mouseButton: 4) == .forward)
        #expect(PageMove(mouseButton: 2) == nil)
        #expect(PageMove(.right) == .back)
        #expect(PageMove(.left) == .forward)
        #expect(PageMove.back.direction == .right)
    }

    // MARK: Forward history

    @Test func goingBackKeepsThePageForGoingForward() {
        var history = PageHistory<ConnectionsRoute>()
        history.push(.list)
        history.push(.connector("github"))
        let wentBack = history.go(.back)
        #expect(wentBack)
        #expect(history.path == [.list])
        #expect(history.canGoForward)
        #expect(history.path(after: .forward) == [.list, .connector("github")])
        let wentForward = history.go(.forward)
        #expect(wentForward)
        #expect(history.path == [.list, .connector("github")])
        #expect(!history.canGoForward)
    }

    @Test func openingAnotherPageDropsWhatWasAhead() {
        var history = PageHistory<ConnectionsRoute>()
        history.push(.list)
        history.push(.connector("github"))
        history.go(.back)
        history.push(.connector("anilist"))
        #expect(!history.canGoForward)
        #expect(history.path(after: .forward) == nil)
    }

    @Test func nowhereToGoIsANoOp() {
        var history = PageHistory<ConnectionsRoute>()
        let noBack = history.go(.back)
        #expect(!noBack)
        let noForward = history.go(.forward)
        #expect(!noForward)
        #expect(history.path(after: .back) == nil)
        history.push(.list)
        #expect(history.path(after: .back) == [])
    }

    @MainActor @Test func settingsMovesOnlyInsideConnections() {
        let nav = SettingsNavigation()
        nav.show(.connectors)
        #expect(!nav.canGo(.back))
        nav.history.push(.list)
        #expect(nav.canGo(.back))
        nav.go(.back)
        #expect(nav.connections.isEmpty)
        #expect(nav.canGo(.forward))
        nav.selection = .voice
        #expect(!nav.canGo(.forward))
        nav.show(.connectors)
        #expect(!nav.canGo(.forward))
    }

    @MainActor @Test func buttonsAndKeysWaitWhileASwipeMovesThePage() {
        let nav = SettingsNavigation()
        nav.show(.connectors)
        nav.history.push(.list)
        nav.history.push(.connector("github"))
        nav.swipe = PageSwipe(move: .back, progress: 0.5)
        // ⌘[, a mouse button or a three-finger swipe mid-swipe would move twice.
        nav.go(.back)
        #expect(nav.connections == [.list, .connector("github")])
        nav.finishSwipe(.back, completed: true)
        #expect(nav.connections == [.list])
        // Clicking the section you're in, or reopening Settings, drops a swipe left hanging.
        nav.swipe = PageSwipe(move: .back, progress: 0.2)
        nav.show(.connectors)
        #expect(nav.swipe == nil)
    }

    @MainActor @Test func aSettledSwipeMovesOnlyWhenCompleted() {
        let nav = SettingsNavigation()
        nav.show(.connectors)
        nav.history.push(.list)
        nav.swipe = PageSwipe(move: .back, progress: 0.3)
        nav.finishSwipe(.back, completed: false)
        #expect(nav.connections == [.list])
        #expect(nav.swipe == nil)
        nav.swipe = PageSwipe(move: .back, progress: 1)
        nav.finishSwipe(.back, completed: true)
        #expect(nav.connections.isEmpty)
        nav.finishSwipe(.forward, completed: true)
        #expect(nav.connections == [.list])
    }

    // MARK: The stage

    @Test func theStageSwipesCloseThePanelThatLeavesThatWay() {
        #expect(TheatreWindowController.swipeJSON(.left, progress: 0.4567, end: nil) == #"{"type":"swipe","target":"drawer","amount":0.457}"#)
        #expect(TheatreWindowController.swipeJSON(.right, progress: 1, end: "closed") == #"{"type":"swipe","target":"script","amount":1.0,"end":"closed"}"#)
        #expect(TheatreWindowController.swipeJSON(.right, progress: 1.4, end: nil).contains(#""amount":1.0"#))
    }

    @Test func thePageSaysWhatASwipeMayClose() {
        let drawer = TheatreWindowController.swipeAllowance(["type": "swipes", "drawer": true, "script": false, "hscroll": false])
        #expect(drawer.allows(.left) && !drawer.allows(.right))
        let script = TheatreWindowController.swipeAllowance(["type": "swipes", "drawer": false, "script": true, "hscroll": false])
        #expect(script.allows(.right) && !script.allows(.left))
        let nothing = TheatreWindowController.swipeAllowance(["type": "swipes"])
        #expect(!nothing.allows(.left) && !nothing.allows(.right))
        let overScroller = TheatreWindowController.swipeAllowance(["type": "swipes", "drawer": true, "hscroll": true])
        #expect(!overScroller.allows(.left))
    }
}
