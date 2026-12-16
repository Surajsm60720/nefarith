import CoreGraphics
import Foundation
import Testing
@testable import NefarithMac

@Suite struct WindowCommands {
    @Test func readsTheHubsActions() {
        #expect(WindowCommand(["type": "window", "op": "move", "target": "app", "app": "TextEdit", "arrangement": "left"])
            == WindowCommand(op: .move, target: .app("TextEdit"), arrangement: .left))
        #expect(WindowCommand(["type": "window", "op": "minimize", "target": "front"]) == WindowCommand(op: .minimize, target: .front))
        #expect(WindowCommand(["type": "window", "op": "fullscreen", "target": "self"]) == WindowCommand(op: .fullscreen, target: .ownWindow))
        #expect(WindowCommand(["type": "window", "op": "resize", "target": "app", "app": "Notes", "width": 800, "height": 600])
            == WindowCommand(op: .resize, target: .app("Notes"), size: CGSize(width: 800, height: 600)))
    }

    @Test func refusesAnythingElse() {
        #expect(WindowCommand(["type": "window", "op": "explode", "target": "front"]) == nil)
        #expect(WindowCommand(["type": "open_app", "name": "Safari"]) == nil)
        #expect(WindowCommand(["type": "window", "op": "quit", "target": "app", "app": "/bin/sh"]) == nil)
        #expect(WindowCommand(["type": "window", "op": "quit", "target": "everyone"]) == nil)
        #expect(WindowCommand(["type": "window", "op": "move", "target": "front"]) == nil)
        #expect(WindowCommand(["type": "window", "op": "resize", "target": "front", "width": 10, "height": 10]) == nil)
    }

    @Test func onlyWindowChangesNeedAccessibility() {
        #expect(WindowCommand(op: .minimize, target: .front).needsAccessibility)
        #expect(!WindowCommand(op: .quit, target: .app("TextEdit")).needsAccessibility)
        #expect(!WindowCommand(op: .hide, target: .app("TextEdit")).needsAccessibility)
        #expect(!WindowCommand(op: .maximize, target: .ownWindow).needsAccessibility)
    }
}

@Suite struct WindowGeometry {
    // A 1440×900 screen with a 25pt menu bar and a 70pt Dock: visible frame in AppKit coordinates.
    let visible = CGRect(x: 0, y: 70, width: 1440, height: 805)

    @Test func halvesAndCentre() {
        #expect(WindowControl.frame(for: .left, in: visible, current: .zero) == CGRect(x: 0, y: 70, width: 720, height: 805))
        #expect(WindowControl.frame(for: .right, in: visible, current: .zero) == CGRect(x: 720, y: 70, width: 720, height: 805))
        #expect(WindowControl.frame(for: .center, in: visible, current: CGSize(width: 800, height: 600)) == CGRect(x: 320, y: 173, width: 800, height: 600))
        // Too big for the screen: fits it.
        #expect(WindowControl.centered(CGSize(width: 3000, height: 2000), in: visible) == visible)
        // An odd width: the halves still cover it.
        let odd = CGRect(x: 0, y: 0, width: 1441, height: 800)
        #expect(WindowControl.frame(for: .left, in: odd, current: .zero).width + WindowControl.frame(for: .right, in: odd, current: .zero).width == 1441)
    }

    @Test func resizeKeepsTheTopLeftAndStaysOnScreen() {
        let window = CGRect(x: 100, y: 300, width: 500, height: 400) // top at 700
        #expect(WindowControl.resized(window, to: CGSize(width: 800, height: 600), in: visible) == CGRect(x: 100, y: 100, width: 800, height: 600))
        let nearEdge = CGRect(x: 1200, y: 300, width: 200, height: 200)
        #expect(WindowControl.resized(nearEdge, to: CGSize(width: 800, height: 600), in: visible) == CGRect(x: 640, y: 70, width: 800, height: 600))
    }

    @Test func flipsBetweenAppKitAndAccessibility() {
        // The left half's top edge sits under the menu bar: y 25 from the top in Accessibility.
        let half = WindowControl.frame(for: .left, in: visible, current: .zero)
        #expect(WindowControl.flipped(half, primaryHeight: 900) == CGRect(x: 0, y: 25, width: 720, height: 805))
        #expect(WindowControl.flipped(WindowControl.flipped(half, primaryHeight: 900), primaryHeight: 900) == half)
    }

    /// 4 Dec: "open Safari and put it on the left side" moved nothing: the app hadn't started yet.
    @Test func waitsForAnAppThatIsStillLaunching() {
        #expect(WindowControl.shouldWait(for: .move, running: false, hasWindow: false, trusted: true))
        #expect(WindowControl.shouldWait(for: .move, running: true, hasWindow: false, trusted: true))
        #expect(!WindowControl.shouldWait(for: .move, running: true, hasWindow: true, trusted: true))
        // Without Accessibility there's no seeing windows: don't wait for one, say so.
        #expect(!WindowControl.shouldWait(for: .maximize, running: true, hasWindow: false, trusted: false))
        // Quit, hide and focus need only the app.
        #expect(!WindowControl.shouldWait(for: .focus, running: true, hasWindow: false, trusted: true))
        #expect(WindowControl.shouldWait(for: .quit, running: false, hasWindow: false, trusted: true))
    }

    /// 4 Dec round 4: force quit, "that window" after a front-window command, and the pill when nothing happened.
    @Test func readsForceQuitAndRecentTargets() {
        let force = WindowCommand(["type": "window", "op": "force_quit", "target": "app", "app": "TextEdit"])
        #expect(force == WindowCommand(op: .forceQuit, target: .app("TextEdit")))
        #expect(force?.needsAccessibility == false)
        #expect(WindowCommand(["type": "window", "op": "maximize", "target": "recent"]) == WindowCommand(op: .maximize, target: .recent))
        #expect(!WindowControl.shouldWait(for: .forceQuit, running: true, hasWindow: false, trusted: true))
    }

    @Test func tellsTheOwnerWhenAChangeDidNotHappen() {
        let quit = WindowCommand(op: .quit, target: .app("TextEdit"))
        let force = WindowCommand(op: .forceQuit, target: .app("TextEdit"))
        #expect(NativeTalk.notice(for: .done, quit) == nil)
        #expect(NativeTalk.notice(for: .stillRunning("TextEdit"), quit) == .windowTrouble("TextEdit is still open: it may be asking to save"))
        #expect(NativeTalk.notice(for: .stillRunning("TextEdit"), force) == .windowTrouble("TextEdit didn't quit"))
        #expect(NativeTalk.notice(for: .notFound, WindowCommand(op: .maximize, target: .app("Google Chrome"))) == .windowTrouble("Couldn't find a Google Chrome window"))
        #expect(NativeTalk.notice(for: .needsAccessibility, quit) == .accessibilityDenied)
        #expect(TalkNotice.windowTrouble("x").showsOverTheatre)
    }

    /// 5 Dec: three apps opened, none arranged. The layouts, on a 1440×805 visible frame above a 70 pt Dock.
    @Test func arrangesWindowsWithoutGapsOrOverlaps() {
        let screen = CGRect(x: 0, y: 70, width: 1440, height: 805)
        #expect(WindowControl.frames(.columns, count: 2, in: screen) == [CGRect(x: 0, y: 70, width: 720, height: 805), CGRect(x: 720, y: 70, width: 720, height: 805)])
        // One on the left half, two stacked on the right: the first on top.
        #expect(WindowControl.frames(.mainLeft, count: 3, in: screen) == [
            CGRect(x: 0, y: 70, width: 720, height: 805),
            CGRect(x: 720, y: 473, width: 720, height: 402),
            CGRect(x: 720, y: 70, width: 720, height: 403),
        ])
        #expect(WindowControl.frames(.mainRight, count: 2, in: screen).first == CGRect(x: 720, y: 70, width: 720, height: 805))
        #expect(WindowControl.frames(.rows, count: 2, in: screen) == [CGRect(x: 0, y: 473, width: 1440, height: 402), CGRect(x: 0, y: 70, width: 1440, height: 403)])
        let grid = WindowControl.frames(.grid, count: 4, in: screen)
        #expect(grid == [
            CGRect(x: 0, y: 473, width: 720, height: 402), CGRect(x: 720, y: 473, width: 720, height: 402),
            CGRect(x: 0, y: 70, width: 720, height: 403), CGRect(x: 720, y: 70, width: 720, height: 403),
        ])
        // Odd sizes: every layout covers the screen exactly, whatever the count.
        let odd = CGRect(x: 0, y: 25, width: 1441, height: 877)
        for layout in ArrangeLayout.allCases {
            for count in 2...6 {
                let frames = WindowControl.frames(layout, count: count, in: odd)
                #expect(frames.count == count)
                #expect(frames.allSatisfy { odd.contains($0) })
                if layout != .grid || count == 4 || count == 2 { #expect(frames.reduce(0) { $0 + $1.width * $1.height } == odd.width * odd.height) }
                for (a, first) in frames.enumerated() { for second in frames[(a + 1)...] { #expect(first.intersection(second).isEmpty || first.intersection(second).width * first.intersection(second).height == 0) } }
            }
        }
        #expect(ArrangeLayout.byCount(2) == .columns && ArrangeLayout.byCount(3) == .mainLeft && ArrangeLayout.byCount(4) == .grid)
    }

    @Test func readsAnArrangeAction() {
        #expect(ArrangeCommand(["type": "arrange", "apps": ["TextEdit", "Notes"], "layout": "main_left"]) == ArrangeCommand(apps: ["TextEdit", "Notes"], layout: .mainLeft))
        #expect(ArrangeCommand(["type": "arrange", "apps": [String]()]) == ArrangeCommand(apps: []))
        #expect(ArrangeCommand(["type": "arrange", "apps": ["TextEdit"]]) == nil)
        #expect(ArrangeCommand(["type": "arrange", "apps": ["/bin/sh", "Notes"]]) == nil)
    }

    /// What goes back to the hub, so she says what really happened.
    @Test func reportsWhatHappened() {
        let move = WindowCommand(op: .move, target: .app("Calculator"), arrangement: .right)
        #expect(NativeTalk.report(for: .done, move) == NativeTalk.MacReport(status: "done"))
        #expect(NativeTalk.report(for: .notFound, move) == NativeTalk.MacReport(status: "not_found", detail: "no Calculator window, or it isn't running"))
        #expect(NativeTalk.report(for: .stillRunning("TextEdit"), WindowCommand(op: .quit, target: .app("TextEdit"))).status == "still_running")
        var arranged = WindowControl.Arranged()
        arranged.placed = ["TextEdit"]
        arranged.missed = [("Notes", "no window")]
        #expect(NativeTalk.report(for: arranged) == NativeTalk.MacReport(status: "partial", detail: "Notes: no window"))
        arranged.placed = []
        #expect(NativeTalk.report(for: arranged).status == "not_found")
        #expect(NativeTalk.report(for: WindowControl.Arranged(placed: ["A", "B"])) == NativeTalk.MacReport(status: "done"))
    }
}

/// Review, 5 Dec: oversized windows, slivers, a launch that never answers, and the switch flipping back on.
@Suite struct ArrangeEdges {
    let visible = CGRect(x: 0, y: 0, width: 1710, height: 1074)

    @Test func keepsAWindowThatsTooBigOnScreenTopFirst() {
        // Notes in the last column, wider than its 570: pulled back left.
        #expect(WindowControl.keptOnScreen(CGRect(x: 1140, y: 0, width: 701, height: 1074), in: visible) == CGRect(x: 1009, y: 0, width: 701, height: 1074))
        // Taller than its row and pushed up under the menu bar: its top comes down to the visible top.
        #expect(WindowControl.keptOnScreen(CGRect(x: 0, y: 537, width: 855, height: 700), in: visible) == CGRect(x: 0, y: 374, width: 855, height: 700))
        // Taller than the whole screen: the top (title bar) stays reachable.
        #expect(WindowControl.keptOnScreen(CGRect(x: 0, y: 0, width: 800, height: 1200), in: visible).maxY == visible.maxY)
        // Already fits: untouched.
        #expect(WindowControl.keptOnScreen(CGRect(x: 10, y: 10, width: 300, height: 300), in: visible) == CGRect(x: 10, y: 10, width: 300, height: 300))
        #expect(WindowControl.overflows(CGSize(width: 701, height: 1074), CGSize(width: 570, height: 1074)))
        #expect(!WindowControl.overflows(CGSize(width: 571, height: 1074), CGSize(width: 570, height: 1074)))
    }

    @Test func skipsSliversAndInvisibleWindows() {
        func window(_ w: Double, _ h: Double, alpha: Double = 1) -> [String: Any] {
            [kCGWindowAlpha as String: alpha, kCGWindowBounds as String: CGRect(x: 0, y: 0, width: w, height: h).dictionaryRepresentation]
        }
        #expect(WindowControl.counts(window(800, 600)))
        #expect(!WindowControl.counts(window(40, 600)))
        #expect(!WindowControl.counts(window(800, 600, alpha: 0)))
        #expect(!WindowControl.counts([:]))
    }

    @MainActor
    @Test func aLaunchThatNeverAnswersDoesntStallTheQueue() async {
        let value = await AppLauncher.firstOf(timeout: .milliseconds(50), fallback: { AppLauncher.Opened.failed("late") }) { _ in }
        #expect(value == .failed("late"))
        let quick = await AppLauncher.firstOf(timeout: .seconds(5), fallback: { AppLauncher.Opened.failed("late") }) { finish in finish(.done) }
        #expect(quick == .done)
    }
}

@Suite struct ControlAppsSwitch {
    typealias Plan = SharedSettings.ControlAppsPlan

    @Test func aChoiceTheHubHasntTakenIsSentAgainNotOverwritten() {
        // Turned off here, the PATCH failed, and the hub still says the owner's "on": send "off" again.
        #expect(SharedSettings.controlAppsPlan(hubValue: "on", source: "owner", local: false, unsent: true) == Plan(adopt: nil, push: "off", hubOff: false))
        // Sent and taken: nothing to do.
        #expect(SharedSettings.controlAppsPlan(hubValue: "off", source: "owner", local: false, unsent: true) == Plan(adopt: nil, push: nil, hubOff: false))
    }

    @Test func otherwiseTheHubsOwnerValueWins() {
        #expect(SharedSettings.controlAppsPlan(hubValue: "off", source: "owner", local: true, unsent: false) == Plan(adopt: false, push: nil, hubOff: false))
        #expect(SharedSettings.controlAppsPlan(hubValue: "on", source: "default", local: false, unsent: false) == Plan(adopt: nil, push: "off", hubOff: false))
        #expect(SharedSettings.controlAppsPlan(hubValue: "on", source: "default", local: true, unsent: false) == Plan(adopt: nil, push: nil, hubOff: false))
    }

    @Test func theHubsEnvironmentHoldsItOff() {
        #expect(SharedSettings.controlAppsPlan(hubValue: "off", source: "env", local: true, unsent: true) == Plan(adopt: nil, push: nil, hubOff: true))
    }

    @MainActor
    @Test func aSentChoiceIsClearedOnlyIfStillCurrent() throws {
        let name = "nefarith.tests.bridges.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: name))
        defer { defaults.removePersistentDomain(forName: name) }
        let prefs = Preferences(defaults: defaults)
        prefs.controlApps = false
        #expect(SharedSettings.sentAndCurrent(["bridges": "off"], prefs) == ["bridges"])
        prefs.controlApps = true
        #expect(SharedSettings.sentAndCurrent(["bridges": "off"], prefs).isEmpty)
    }
}

@Suite struct TheatreCover {
    let own = CGRect(x: 0, y: 38, width: 1710, height: 1074)

    @Test func aWindowTheSameSizeCoversIt() {
        // Its rounded corners let the theatre's corners show; that still counts.
        #expect(TheatreWindowController.covers(own, own))
        #expect(TheatreWindowController.covers(own.insetBy(dx: 8, dy: 8), own))
    }

    @Test func aSmallerOrMovedWindowDoesNot() {
        #expect(!TheatreWindowController.covers(own.insetBy(dx: 40, dy: 0), own))
        #expect(!TheatreWindowController.covers(own.offsetBy(dx: 300, dy: 0), own))
        #expect(!TheatreWindowController.covers(CGRect(x: 0, y: 38, width: 855, height: 1074), own))
    }
}
