import AppKit
import ApplicationServices

/// Several apps' windows tiled on the screen (the hub's `arrange` action: apps/hub/mac-commands.ts,
/// `arrange_windows`). 5 Dec: "open Discord, Spotify and Octave and arrange them so I can see them all"
/// opened all three and arranged nothing.
enum ArrangeLayout: String, Sendable, CaseIterable {
    case columns, rows, mainLeft = "main_left", mainRight = "main_right", grid

    /// "So I can see them all" with no layout named: halves, one big and the rest stacked, a grid.
    static func byCount(_ count: Int) -> ArrangeLayout { count <= 2 ? .columns : count == 3 ? .mainLeft : .grid }
}

struct ArrangeCommand: Equatable, Sendable {
    /// In order: the first gets the big space. Empty: the windows on screen now.
    var apps: [String]
    var layout: ArrangeLayout?

    /// From a turn's action (`{type:"arrange", apps, layout?}`); nil if it isn't one.
    init?(_ data: [String: Any]) {
        guard data["type"] as? String == "arrange" else { return nil }
        let raw = data["apps"] as? [Any] ?? []
        let names = raw.compactMap { ($0 as? String).flatMap(AppLauncher.cleaned) }
        guard names.count == raw.count, names.count <= 6, names.count != 1 else { return nil }
        apps = names
        layout = (data["layout"] as? String).flatMap(ArrangeLayout.init(rawValue:))
    }

    init(apps: [String], layout: ArrangeLayout? = nil) {
        self.apps = apps
        self.layout = layout
    }
}

extension WindowControl {
    // MARK: Geometry (pure)

    /// The frames for `count` windows in `visible` (AppKit coordinates, bottom-left origin), in order.
    /// Whole points; the last column or row takes what's left over, so nothing is lost to rounding.
    static func frames(_ layout: ArrangeLayout, count: Int, in visible: CGRect) -> [CGRect] {
        guard count > 0 else { return [] }
        if count == 1 { return [visible] }
        switch layout {
        case .columns: return columns(count, in: visible)
        case .rows: return rows(count, in: visible)
        case .mainLeft, .mainRight:
            let half = (visible.width / 2).rounded(.down)
            let main = CGRect(x: layout == .mainLeft ? visible.minX : visible.minX + half, y: visible.minY, width: layout == .mainLeft ? half : visible.width - half, height: visible.height)
            let side = CGRect(x: layout == .mainLeft ? visible.minX + half : visible.minX, y: visible.minY, width: layout == .mainLeft ? visible.width - half : half, height: visible.height)
            return [main] + rows(count - 1, in: side)
        case .grid:
            let across = Int(Double(count).squareRoot().rounded(.up))
            let down = Int((Double(count) / Double(across)).rounded(.up))
            let lines = rows(down, in: visible)
            return (0..<count).map { index in columns(across, in: lines[index / across])[index % across] }
        }
    }

    private static func columns(_ count: Int, in rect: CGRect) -> [CGRect] {
        let width = (rect.width / CGFloat(count)).rounded(.down)
        return (0..<count).map { index in
            let x = rect.minX + CGFloat(index) * width
            return CGRect(x: x, y: rect.minY, width: index == count - 1 ? rect.maxX - x : width, height: rect.height)
        }
    }

    /// Top to bottom.
    private static func rows(_ count: Int, in rect: CGRect) -> [CGRect] {
        guard count > 0 else { return [] }
        let height = (rect.height / CGFloat(count)).rounded(.down)
        return (0..<count).map { index in
            let top = rect.maxY - CGFloat(index) * height
            let bottom = index == count - 1 ? rect.minY : top - height
            return CGRect(x: rect.minX, y: bottom, width: rect.width, height: top - bottom)
        }
    }

    // MARK: Doing it

    /// What came of an arrange: per app, in order.
    struct Arranged: Equatable {
        var placed: [String] = []
        var missed: [(String, String)] = []
        var needsAccessibility = false
        static func == (a: Arranged, b: Arranged) -> Bool { a.placed == b.placed && a.missed.map(\.0) == b.missed.map(\.0) && a.needsAccessibility == b.needsAccessibility }
    }

    /// Tiles the apps' front windows on the main screen. Apps still launching get up to `limit` to show
    /// a window. A fixed-size window (Calculator) is placed at its spot and keeps its size.
    @MainActor
    static func arrange(_ command: ArrangeCommand, limit: Duration = .seconds(5)) async -> Arranged {
        var result = Arranged()
        guard AXIsProcessTrusted() else {
            result.needsAccessibility = true
            return result
        }
        let own = ProcessInfo.processInfo.processIdentifier
        // Named apps: wait (together) for any that are launching to show a window.
        var targets: [(String, NSRunningApplication?)] = []
        if command.apps.isEmpty {
            targets = visibleApps(own: own).map { ($0.localizedName ?? "?", $0) }
        } else {
            let clock = ContinuousClock()
            let start = clock.now
            while true {
                targets = command.apps.map { ($0, runningApp(for: .app($0))) }
                let ready = targets.allSatisfy { _, app in app.map { frontWindow(of: AXUIElementCreateApplication($0.processIdentifier)) != nil } ?? false }
                if ready || clock.now - start >= limit { break }
                try? await Task.sleep(for: .milliseconds(250))
            }
        }
        guard targets.count >= 2 else {
            result.missed = [("windows", "fewer than two windows on screen to arrange")]
            return result
        }
        // The screen the first one's window is on (the owner's working screen), else the main one.
        let firstWindow = targets.lazy.compactMap { $0.1 }.compactMap { frontWindow(of: AXUIElementCreateApplication($0.processIdentifier)) }.first
        let screen = firstWindow.flatMap { frame(of: $0) }.flatMap { screen(containingAX: $0) } ?? NSScreen.main ?? NSScreen.screens.first
        guard let screen else { return result }
        let primary = screen.frame.height
        let spots = frames(command.layout ?? .byCount(targets.count), count: targets.count, in: screen.visibleFrame)
        for ((name, app), spot) in zip(targets, spots) {
            guard let app else {
                result.missed.append((name, "not running"))
                continue
            }
            guard let window = frontWindow(of: AXUIElementCreateApplication(app.processIdentifier)) else {
                result.missed.append((name, "no window"))
                continue
            }
            _ = set(window, kAXMinimizedAttribute, kCFBooleanFalse)
            if setFrame(window, flipped(spot, primaryHeight: primary)) {
                // A window with a minimum size bigger than its spot (Notes, TextEdit's Open panel) still stays on
                // screen, its top below the menu bar; it overlaps a neighbour, and the report says so.
                if let placed = frame(of: window) {
                    let cocoa = flipped(placed, primaryHeight: primary)
                    let kept = keptOnScreen(cocoa, in: screen.visibleFrame)
                    if kept.origin != cocoa.origin {
                        var point = flipped(kept, primaryHeight: primary).origin
                        if let value = AXValueCreate(.cgPoint, &point) { _ = set(window, kAXPositionAttribute, value) }
                    }
                    if overflows(cocoa.size, spot.size) { result.missed.append((app.localizedName ?? name, "placed, but it can't shrink to fit its space, so it overlaps a neighbour")) }
                }
                AXUIElementPerformAction(window, kAXRaiseAction as CFString)
                result.placed.append(app.localizedName ?? name)
            } else {
                result.missed.append((name, "couldn't be moved"))
            }
        }
        // Each one up front once, the first last, so they all show.
        for (_, app) in targets.reversed() { app?.activate() }
        NativeTalk.log("arrange \(command.layout?.rawValue ?? "auto"): placed \(result.placed.joined(separator: ", "))\(result.missed.isEmpty ? "" : "; missed \(result.missed.map { "\($0.0) (\($0.1))" }.joined(separator: ", "))")")
        return result
    }

    /// `window` (AppKit coordinates) moved, not resized, so it's on `visible`: its top edge first (never
    /// under the menu bar), then its left edge.
    static func keptOnScreen(_ window: CGRect, in visible: CGRect) -> CGRect {
        var x = min(window.minX, visible.maxX - window.width)
        x = max(x, visible.minX)
        var y = max(window.minY, visible.minY)
        y = min(y, visible.maxY - window.height)
        return CGRect(x: x, y: y, width: window.width, height: window.height)
    }

    /// Bigger than its space by more than rounding.
    static func overflows(_ size: CGSize, _ space: CGSize) -> Bool {
        size.width > space.width + 2 || size.height > space.height + 2
    }

    /// The apps with a normal window on screen, front to back (not Nefarith), at most four.
    @MainActor
    private static func visibleApps(own: pid_t) -> [NSRunningApplication] {
        let running = NSWorkspace.shared.runningApplications.filter { $0.activationPolicy == .regular && $0.processIdentifier != own }
        let info = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
        var seen: [NSRunningApplication] = []
        for window in info where (window[kCGWindowLayer as String] as? Int) == 0 && counts(window) {
            guard let pid = window[kCGWindowOwnerPID as String] as? pid_t, pid != own, !seen.contains(where: { $0.processIdentifier == pid }),
                  let app = running.first(where: { $0.processIdentifier == pid }) else { continue }
            seen.append(app)
            if seen.count == 4 { break }
        }
        return seen
    }

    /// A real window: not a sliver (under 100×100) or fully transparent.
    nonisolated static func counts(_ window: [String: Any]) -> Bool {
        if let alpha = window[kCGWindowAlpha as String] as? Double, alpha <= 0 { return false }
        guard let bounds = window[kCGWindowBounds as String] as? NSDictionary,
              let rect = CGRect(dictionaryRepresentation: bounds as CFDictionary) else { return false }
        return rect.width >= 100 && rect.height >= 100
    }
}
