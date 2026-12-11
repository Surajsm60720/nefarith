import AppKit
import QuartzCore

/// The glow around the screen's edge when she takes the screen in (f-screen.0).
///
/// It plays on the display that was captured, right after the frame is taken, so it means
/// "your screen has been looked at", and it's never in the picture (ScreenCaptureKit leaves out
/// Nefarith's own windows). The window ignores the mouse and sits above everything, on every Space.
///
/// Motion: nothing travels. The edge brightens in her colour (ease-out), settles a little, holds
/// for about 2 s, then fades (about 3 s in all). Only opacity changes, so Reduce Motion gets the same.
/// Tuned in the browser tester (`tmp/lookglow/index.html`); keep its numbers and these together.
@MainActor
enum LookGlow {
    private static var window: NSWindow?
    private static var hideWork: DispatchWorkItem?

    /// Timing, kept together so the numbers read as one design.
    enum Timing {
        static let fadeIn: CFTimeInterval = 0.32
        static let settle: CFTimeInterval = 0.6
        static let hold: CFTimeInterval = 2.2  // from full strength to the fade out
        static let fadeOut: CFTimeInterval = 0.5
        static var total: CFTimeInterval { fadeIn + hold + fadeOut }
        static let peak: Float = 1
        static let rest: Float = 0.86
    }

    /// Shape: a bright line at the edge and two soft halos falling inward.
    enum Shape {
        static let radius: CGFloat = 12  // close to a Mac display's rounded corners
        static let core = (width: CGFloat(4), alpha: Float(1), white: CGFloat(0.5))
        /// `sigma` is the shadow radius (the tester's CSS blur is twice it); `spread` reaches in solid first.
        static let halos: [(sigma: CGFloat, spread: CGFloat, alpha: Float)] = [(12, 6, 0.95), (36, 10, 0.75)]
    }

    /// Play it on `displayID` (0 or unknown: the main display) in `tint` (her glow colour).
    static func play(on displayID: CGDirectDisplayID, tint: NSColor) {
        guard let screen = NSScreen.screens.first(where: { $0.displayID == displayID }) ?? NSScreen.main else { return }
        hideWork?.cancel()
        window?.orderOut(nil)

        let panel = NSWindow(contentRect: screen.frame, styleMask: [.borderless], backing: .buffered, defer: false)
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = false
        panel.ignoresMouseEvents = true
        panel.level = .screenSaver
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
        panel.isReleasedWhenClosed = false
        panel.setFrame(screen.frame, display: false)

        let view = NSView(frame: NSRect(origin: .zero, size: screen.frame.size))
        view.wantsLayer = true
        panel.contentView = view
        guard let root = view.layer else { return }

        build(in: root, size: view.bounds.size, tint: tint, scale: screen.backingScaleFactor)

        panel.orderFrontRegardless()
        window = panel

        let work = DispatchWorkItem {
            panel.orderOut(nil)
            if window === panel { window = nil }
        }
        hideWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + Timing.total + 0.05, execute: work)
    }

    private static func build(in root: CALayer, size: CGSize, tint: NSColor, scale: CGFloat) {
        let bounds = CGRect(origin: .zero, size: size)
        let glow = CALayer()
        glow.frame = bounds
        glow.opacity = 0

        // Halos: the shadow of a frame lying just outside the screen (reaching `spread` in), so
        // the light falls inward from every edge with rounded inner corners, like CSS's inset shadow.
        for halo in Shape.halos {
            let frame = CGMutablePath()
            frame.addRect(bounds.insetBy(dx: -400, dy: -400))
            let hole = bounds.insetBy(dx: halo.spread, dy: halo.spread)
            let r = max(0, Shape.radius - halo.spread)
            // Shadow paths fill non-zero: mirroring the hole reverses its winding, so it stays empty.
            var mirror = CGAffineTransform(translationX: 0, y: hole.midY).scaledBy(x: 1, y: -1).translatedBy(x: 0, y: -hole.midY)
            frame.addPath(CGPath(roundedRect: hole, cornerWidth: r, cornerHeight: r, transform: &mirror))
            let layer = CALayer()
            layer.frame = bounds
            layer.shadowPath = frame
            layer.shadowColor = tint.cgColor
            layer.shadowOpacity = halo.alpha
            layer.shadowRadius = halo.sigma
            layer.shadowOffset = .zero
            glow.addSublayer(layer)
        }
        // The bright line: a stroke centred on the edge, so half of it shows.
        let core = CAShapeLayer()
        core.frame = bounds
        core.path = CGPath(roundedRect: bounds, cornerWidth: Shape.radius, cornerHeight: Shape.radius, transform: nil)
        core.fillColor = nil
        core.strokeColor = (tint.blended(withFraction: Shape.core.white, of: .white) ?? tint).cgColor
        core.lineWidth = Shape.core.width * 2
        core.opacity = Shape.core.alpha
        core.contentsScale = scale
        glow.addSublayer(core)

        // Drawn once, then only faded.
        glow.shouldRasterize = true
        glow.rasterizationScale = scale
        root.addSublayer(glow)

        let total = Timing.total
        glow.add(fade(
            values: [0, Timing.peak, Timing.rest, Timing.rest, 0],
            times: [0, Timing.fadeIn / total, (Timing.fadeIn + Timing.settle) / total, (Timing.fadeIn + Timing.hold) / total, 1],
            curves: [
                CAMediaTimingFunction(controlPoints: 0.2, 0.8, 0.2, 1),  // in: strong ease-out
                CAMediaTimingFunction(name: .easeInEaseOut),             // settle
                CAMediaTimingFunction(name: .linear),                    // hold
                CAMediaTimingFunction(controlPoints: 0.4, 0, 0.2, 1),    // out
            ],
            duration: total), forKey: "fade")
    }

    private static func fade(values: [Float], times: [Double], curves: [CAMediaTimingFunction], duration: CFTimeInterval) -> CAKeyframeAnimation {
        let fade = CAKeyframeAnimation(keyPath: "opacity")
        fade.values = values
        fade.keyTimes = times.map { NSNumber(value: $0) }
        fade.timingFunctions = curves
        fade.duration = duration
        fade.fillMode = .forwards
        fade.isRemovedOnCompletion = false
        return fade
    }
}

extension NSScreen {
    /// The CoreGraphics display this screen shows.
    var displayID: CGDirectDisplayID {
        (deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value ?? 0
    }
}
