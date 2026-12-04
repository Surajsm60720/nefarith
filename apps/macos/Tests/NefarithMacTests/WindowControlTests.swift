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
}
