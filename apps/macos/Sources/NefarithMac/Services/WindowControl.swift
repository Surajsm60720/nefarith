import AppKit
import ApplicationServices

/// Window changes a companion makes on the owner's Mac (the hub's `control_window`, or a clear
/// command it read from their words: apps/hub/mac-commands.ts).
///
/// Other apps' windows go through the Accessibility API (needs the Accessibility permission;
/// never prompted for mid-conversation: the caller shows the pill's notice instead). Quit, hide
/// and focus use `NSRunningApplication` and need nothing (quit is a normal quit; force quit only
/// when the owner said "force quit" or "kill").
/// Nefarith's own window is changed with AppKit.
struct WindowCommand: Equatable, Sendable {
    enum Op: String, CaseIterable, Sendable { case focus, close, quit, forceQuit = "force_quit", minimize, maximize, fullscreen, hide, move, resize }
    /// `recent`: the app the last front-window command was about ("minimise my window", then "maximise that window").
    enum Target: Equatable, Sendable { case app(String), front, ownWindow, recent }
    enum Arrangement: String, Sendable { case left, right, center }

    var op: Op
    var target: Target
    var arrangement: Arrangement?
    var size: CGSize?

    /// From a turn's action event (`{type:"window", op, target, app?, arrangement?, width?, height?}`); nil if it isn't one.
    init?(_ data: [String: Any]) {
        guard data["type"] as? String == "window", let raw = data["op"] as? String, let op = Op(rawValue: raw) else { return nil }
        switch data["target"] as? String {
        case "front": target = .front
        case "self": target = .ownWindow
        case "recent": target = .recent
        case "app":
            guard let name = (data["app"] as? String).flatMap(AppLauncher.cleaned) else { return nil }
            target = .app(name)
        default: return nil
        }
        self.op = op
        arrangement = (data["arrangement"] as? String).flatMap(Arrangement.init(rawValue:))
        if op == .move, arrangement == nil { return nil }
        if let w = (data["width"] as? NSNumber)?.doubleValue, let h = (data["height"] as? NSNumber)?.doubleValue, w >= 200, h >= 150 {
            size = CGSize(width: w, height: h)
        }
        if op == .resize, size == nil { return nil }
    }

    init(op: Op, target: Target, arrangement: Arrangement? = nil, size: CGSize? = nil) {
        self.op = op
        self.target = target
        self.arrangement = arrangement
        self.size = size
    }

    /// Changes to another app's window that need the Accessibility permission.
    var needsAccessibility: Bool { target != .ownWindow && ![.quit, .forceQuit, .hide, .focus].contains(op) }

    /// The app's name as asked, for a notice ("TextEdit didn't quit").
    var appName: String? { if case .app(let name) = target { name } else { nil } }
}

enum WindowControl {
    /// `stillRunning`: quit (or force quit) went out, and the app is still there a few seconds later.
    enum Outcome: Equatable { case done, needsAccessibility, notFound, failed, stillRunning(String) }

    /// The app the last front-window command acted on: "that window" next means it, wherever it is now.
    @MainActor static var lastFront: pid_t?

    // MARK: Geometry (pure)

    /// Where a window goes on a screen's visible frame (AppKit coordinates, bottom-left origin).
    static func frame(for arrangement: WindowCommand.Arrangement, in visible: CGRect, current: CGSize) -> CGRect {
        switch arrangement {
        case .left: CGRect(x: visible.minX, y: visible.minY, width: (visible.width / 2).rounded(.down), height: visible.height)
        case .right:
            CGRect(x: visible.minX + (visible.width / 2).rounded(.down), y: visible.minY, width: visible.width - (visible.width / 2).rounded(.down), height: visible.height)
        case .center: centered(current, in: visible)
        }
    }

    /// A window of `size` centred on the visible frame, never bigger than it.
    static func centered(_ size: CGSize, in visible: CGRect) -> CGRect {
        let w = min(size.width, visible.width), h = min(size.height, visible.height)
        return CGRect(x: (visible.midX - w / 2).rounded(), y: (visible.midY - h / 2).rounded(), width: w, height: h)
    }

    /// A window resized to `size`, keeping its top-left corner where it can, inside the visible frame.
    static func resized(_ frame: CGRect, to size: CGSize, in visible: CGRect) -> CGRect {
        let w = min(size.width, visible.width), h = min(size.height, visible.height)
        let top = min(frame.maxY, visible.maxY)
        var x = max(frame.minX, visible.minX)
        if x + w > visible.maxX { x = visible.maxX - w }
        var y = top - h
        if y < visible.minY { y = visible.minY }
        return CGRect(x: x, y: y, width: w, height: h)
    }

    /// AppKit's bottom-left rect to Accessibility's top-left one (and back: the flip is its own inverse).
    static func flipped(_ rect: CGRect, primaryHeight: CGFloat) -> CGRect {
        CGRect(x: rect.minX, y: primaryHeight - rect.maxY, width: rect.width, height: rect.height)
    }

    // MARK: Doing it

    /// Whether to wait before acting: the app is still launching, or launched with no window yet.
    /// 4 Dec: "open Safari and put it on the left side" ran the move in the same second as the open: "no such app running".
    static func shouldWait(for op: WindowCommand.Op, running: Bool, hasWindow: Bool, trusted: Bool) -> Bool {
        if !running { return true }
        switch op {
        case .quit, .forceQuit, .hide, .focus: return false
        default: return trusted && !hasWindow
        }
    }

    /// `perform`, after waiting up to `limit` for a named app that's launching and its first window.
    @MainActor
    static func performWhenReady(_ command: WindowCommand, ownWindow: NSWindow?, limit: Duration = .seconds(5)) async -> Outcome {
        guard case .app = command.target else { return await performChecked(command, ownWindow: ownWindow) }
        let clock = ContinuousClock()
        let start = clock.now
        while clock.now - start < limit {
            let app = runningApp(for: command.target)
            let trusted = AXIsProcessTrusted()
            let hasWindow = app.map { frontWindow(of: AXUIElementCreateApplication($0.processIdentifier)) != nil } ?? false
            guard shouldWait(for: command.op, running: app != nil, hasWindow: hasWindow, trusted: trusted) else { break }
            try? await Task.sleep(for: .milliseconds(250))
        }
        let waited = clock.now - start
        if waited > .milliseconds(200) { NativeTalk.log("window \(command.op.rawValue): waited \(waited.formatted(.units(allowed: [.milliseconds]))) for the app") }
        return await performChecked(command, ownWindow: ownWindow)
    }

    /// `perform`, then for a quit, whether the app really went (4 Dec: "force quit Chrome" left Chrome open,
    /// and she said it was gone). A plain quit gets longer: the app may be asking to save.
    @MainActor
    static func performChecked(_ command: WindowCommand, ownWindow: NSWindow?) async -> Outcome {
        let app = command.target == .ownWindow ? nil : runningApp(for: command.target)
        let outcome = perform(command, ownWindow: ownWindow)
        guard outcome == .done, let app, command.op == .quit || command.op == .forceQuit else { return outcome }
        let clock = ContinuousClock()
        let start = clock.now
        let limit: Duration = command.op == .forceQuit ? .seconds(2) : .seconds(4)
        while !app.isTerminated, clock.now - start < limit { try? await Task.sleep(for: .milliseconds(200)) }
        return app.isTerminated ? .done : .stillRunning(app.localizedName ?? command.appName ?? "The app")
    }

    @MainActor
    static func perform(_ command: WindowCommand, ownWindow: NSWindow?) -> Outcome {
        if command.target == .ownWindow { return performOwn(command, window: ownWindow) }
        guard let app = runningApp(for: command.target) else {
            NativeTalk.log("window \(command.op.rawValue): no such app running")
            return .notFound
        }
        let name = app.localizedName ?? "?"
        switch command.op {
        case .quit:
            NativeTalk.log("window quit \(name)")
            return app.terminate() ? .done : .failed
        case .forceQuit:
            NativeTalk.log("window force quit \(name)")
            return app.forceTerminate() ? .done : .failed
        case .hide:
            NativeTalk.log("window hide \(name)")
            // hide() often answers false and hides a moment later (seen with Calculator), or it was hidden already.
            _ = app.hide()
            return app.isTerminated ? .notFound : .done
        case .focus:
            NativeTalk.log("window focus \(name)")
            // "Bring it back" after "minimise it": activating alone leaves the window in the Dock.
            if AXIsProcessTrusted() {
                let windows: [AXUIElement] = attribute(AXUIElementCreateApplication(app.processIdentifier), kAXWindowsAttribute) ?? []
                let minimized = windows.filter { (attribute($0, kAXMinimizedAttribute) as Bool?) == true }
                if minimized.count == windows.count, let window = minimized.first { _ = set(window, kAXMinimizedAttribute, kCFBooleanFalse) }
            }
            return app.activate() ? .done : .failed
        default:
            break
        }
        guard AXIsProcessTrusted() else {
            NativeTalk.log("window \(command.op.rawValue) \(name): Accessibility not allowed")
            return .needsAccessibility
        }
        let element = AXUIElementCreateApplication(app.processIdentifier)
        guard let window = frontWindow(of: element) else {
            NativeTalk.log("window \(command.op.rawValue) \(name): no window")
            return .notFound
        }
        NativeTalk.log("window \(command.op.rawValue) \(name)")
        switch command.op {
        case .close:
            guard let button: AXUIElement = attribute(window, kAXCloseButtonAttribute) else { return .failed }
            return AXUIElementPerformAction(button, kAXPressAction as CFString) == .success ? .done : .failed
        case .minimize:
            return set(window, kAXMinimizedAttribute, kCFBooleanTrue) ? .done : .failed
        case .fullscreen:
            return set(window, "AXFullScreen", kCFBooleanTrue) ? .done : .failed
        case .maximize, .move, .resize:
            _ = set(window, kAXMinimizedAttribute, kCFBooleanFalse)
            guard let current = frame(of: window), let screen = screen(containingAX: current) else { return .failed }
            let primary = NSScreen.screens.first?.frame.height ?? screen.frame.height
            let visible = screen.visibleFrame
            let cocoa = flipped(current, primaryHeight: primary)
            let target: CGRect = switch command.op {
            case .maximize: visible
            case .move: frame(for: command.arrangement ?? .center, in: visible, current: cocoa.size)
            default: resized(cocoa, to: command.size ?? cocoa.size, in: visible)
            }
            app.activate()
            return setFrame(window, flipped(target, primaryHeight: primary)) ? .done : .failed
        default:
            return .failed
        }
    }

    @MainActor
    private static func performOwn(_ command: WindowCommand, window: NSWindow?) -> Outcome {
        guard let window else { return .notFound }
        NativeTalk.log("window \(command.op.rawValue) Nefarith")
        let visible = (window.screen ?? NSScreen.main)?.visibleFrame ?? window.frame
        switch command.op {
        case .focus:
            NSApp.activate()
            window.makeKeyAndOrderFront(nil)
        case .close: window.performClose(nil)
        case .hide: NSApp.hide(nil)
        case .minimize: window.miniaturize(nil)
        case .maximize: window.setFrame(visible, display: true, animate: true)
        case .fullscreen: if !window.styleMask.contains(.fullScreen) { window.toggleFullScreen(nil) }
        case .move: window.setFrame(frame(for: command.arrangement ?? .center, in: visible, current: window.frame.size), display: true, animate: true)
        case .resize: window.setFrame(resized(window.frame, to: command.size ?? window.frame.size, in: visible), display: true, animate: true)
        case .quit, .forceQuit: return .failed
        }
        return .done
    }

    /// The named running app, or the frontmost app that isn't Nefarith (the window in front of it).
    @MainActor
    static func runningApp(for target: WindowCommand.Target) -> NSRunningApplication? {
        let own = ProcessInfo.processInfo.processIdentifier
        let apps = NSWorkspace.shared.runningApplications.filter { $0.activationPolicy == .regular && $0.processIdentifier != own }
        switch target {
        case .app(let name):
            let names = apps.compactMap(\.localizedName)
            guard let found = AppLauncher.match(name, among: names) else { return nil }
            return apps.first { $0.localizedName == found }
        case .recent:
            if let pid = lastFront, let app = apps.first(where: { $0.processIdentifier == pid }) { return app }
            return runningApp(for: .front)
        case .front:
            let found = frontApp(own: own, apps: apps)
            lastFront = found?.processIdentifier
            return found
        case .ownWindow:
            return nil
        }
    }

    @MainActor
    private static func frontApp(own: pid_t, apps: [NSRunningApplication]) -> NSRunningApplication? {
        if let front = NSWorkspace.shared.frontmostApplication, front.processIdentifier != own, front.activationPolicy == .regular { return front }
        // Nefarith is in front: the topmost normal window of anyone else.
        let info = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
        for window in info where (window[kCGWindowLayer as String] as? Int) == 0 {
            guard let pid = window[kCGWindowOwnerPID as String] as? pid_t, pid != own else { continue }
            if let app = apps.first(where: { $0.processIdentifier == pid }) { return app }
        }
        return nil
    }

    // MARK: Accessibility helpers

    private static func attribute<T>(_ element: AXUIElement, _ name: String) -> T? {
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success, let value else { return nil }
        return value as? T
    }

    private static func set(_ element: AXUIElement, _ name: String, _ value: CFTypeRef) -> Bool {
        AXUIElementSetAttributeValue(element, name as CFString, value) == .success
    }

    /// The app's window to act on: its focused or main window if that's an ordinary window, else its
    /// first ordinary window on screen, else its first minimised one ("maximise that window" after
    /// "minimise my window": Finder's focused "window" was then its desktop, and nothing changed).
    private static func frontWindow(of app: AXUIElement) -> AXUIElement? {
        let ordinary = { (window: AXUIElement) -> Bool in
            let subrole: String? = attribute(window, kAXSubroleAttribute)
            // Finder's desktop is a "window" with no subrole; its own windows report as standard or dialog.
            return subrole == (kAXStandardWindowSubrole as String) || subrole == (kAXDialogSubrole as String)
        }
        let minimized = { (window: AXUIElement) -> Bool in (attribute(window, kAXMinimizedAttribute) as Bool?) == true }
        for name in [kAXFocusedWindowAttribute, kAXMainWindowAttribute] {
            if let window: AXUIElement = attribute(app, name), ordinary(window), !minimized(window) { return window }
        }
        let all: [AXUIElement] = attribute(app, kAXWindowsAttribute) ?? []
        let windows = all.contains(where: ordinary) ? all.filter(ordinary) : all
        return windows.first { !minimized($0) } ?? windows.first
    }

    private static func frame(of window: AXUIElement) -> CGRect? {
        guard let position: AXValue = attribute(window, kAXPositionAttribute), let size: AXValue = attribute(window, kAXSizeAttribute) else { return nil }
        var point = CGPoint.zero, extent = CGSize.zero
        guard AXValueGetValue(position, .cgPoint, &point), AXValueGetValue(size, .cgSize, &extent) else { return nil }
        return CGRect(origin: point, size: extent)
    }

    private static func setFrame(_ window: AXUIElement, _ rect: CGRect) -> Bool {
        var point = rect.origin, extent = rect.size
        guard let position = AXValueCreate(.cgPoint, &point), let size = AXValueCreate(.cgSize, &extent) else { return false }
        // Size, position, then size again: some apps clamp a size that doesn't fit where the window was.
        _ = set(window, kAXSizeAttribute, size)
        let moved = set(window, kAXPositionAttribute, position)
        let sized = set(window, kAXSizeAttribute, size)
        // A fixed-size window (Calculator) moves and keeps its size: that's as far as it goes.
        var settable = DarwinBoolean(false)
        let resizable = AXUIElementIsAttributeSettable(window, kAXSizeAttribute as CFString, &settable) == .success && settable.boolValue
        return moved && (sized || !resizable)
    }

    /// The screen a window (in Accessibility coordinates) is mostly on.
    @MainActor
    private static func screen(containingAX rect: CGRect) -> NSScreen? {
        let primary = NSScreen.screens.first?.frame.height ?? 0
        let cocoa = flipped(rect, primaryHeight: primary)
        let center = CGPoint(x: cocoa.midX, y: cocoa.midY)
        return NSScreen.screens.first { $0.frame.contains(center) } ?? NSScreen.main
    }
}
