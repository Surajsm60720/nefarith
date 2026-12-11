import AppKit
import QuartzCore

/// The light that runs around the screen's edge when she takes the screen in (f-screen.0).
///
/// It plays on the display that was captured, right after the frame is taken, so it means
/// "your screen has been looked at", and it's never in the picture (ScreenCaptureKit leaves out
/// Nefarith's own windows). The window ignores the mouse and sits above everything, on every Space.
///
/// Motion: the edge fades in (ease-out), a brighter band travels once around it while a faint
/// wash passes down the screen, then everything fades (about 1.5 s in all). With Reduce Motion,
/// only the edge fades in and out.
@MainActor
enum LookGlow {
    private static var window: NSWindow?
    private static var hideWork: DispatchWorkItem?

    /// Shape and timing, kept together so the numbers read as one design.
    enum Timing {
        static let fadeIn: CFTimeInterval = 0.28
        static let sweep: CFTimeInterval = 1.05
        static let hold: CFTimeInterval = 0.15
        static let fadeOut: CFTimeInterval = 0.42
        static var total: CFTimeInterval { fadeIn + sweep + hold + fadeOut }
        /// Reduce Motion: a still edge, briefly.
        static let still: CFTimeInterval = 0.9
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

        let reduce = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
        let scale = screen.backingScaleFactor
        build(in: root, size: view.bounds.size, tint: tint, scale: scale, reduce: reduce)

        panel.orderFrontRegardless()
        window = panel

        let work = DispatchWorkItem {
            panel.orderOut(nil)
            if window === panel { window = nil }
        }
        hideWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + (reduce ? Timing.still : Timing.total) + 0.05, execute: work)
    }

    private static func build(in root: CALayer, size: CGSize, tint: NSColor, scale: CGFloat, reduce: Bool) {
        let bounds = CGRect(origin: .zero, size: size)
        let radius: CGFloat = 12  // close to a Mac display's rounded corners
        let edge = CGPath(roundedRect: bounds, cornerWidth: radius, cornerHeight: radius, transform: nil)

        // The edge, as a mask: a sharp line and two soft halos inside it.
        let mask = CALayer()
        mask.frame = bounds
        for (width, alpha) in [(64.0, 0.22), (26.0, 0.5), (6.0, 1.0)] as [(CGFloat, Float)] {
            let line = CAShapeLayer()
            line.frame = bounds
            line.path = edge
            line.fillColor = nil
            line.strokeColor = NSColor.white.cgColor
            line.lineWidth = width
            line.opacity = alpha
            line.contentsScale = scale
            mask.addSublayer(line)
        }

        // Her colour around the edge, with a brighter band (a conic gradient on a square big
        // enough to cover the screen while it turns).
        let light = tint.blended(withFraction: 0.55, of: .white) ?? tint
        let side = hypot(size.width, size.height)
        let colours = CAGradientLayer()
        colours.type = .conic
        colours.frame = CGRect(x: (size.width - side) / 2, y: (size.height - side) / 2, width: side, height: side)
        colours.startPoint = CGPoint(x: 0.5, y: 0.5)
        colours.endPoint = CGPoint(x: 0.5, y: 0)
        colours.colors = [tint, tint, light, NSColor.white, light, tint, tint].map { $0.cgColor }
        colours.locations = [0, 0.30, 0.42, 0.47, 0.52, 0.64, 1]

        let ring = CALayer()
        ring.frame = bounds
        ring.mask = mask
        ring.addSublayer(colours)
        ring.opacity = 0
        root.addSublayer(ring)

        if reduce {
            ring.add(fade(values: [0, 0.85, 0.85, 0], times: [0, 0.25, 0.65, 1], duration: Timing.still), forKey: "fade")
            ring.opacity = 0
            return
        }

        let total = Timing.total
        let fadeInEnd = Timing.fadeIn / total
        let fadeOutStart = (Timing.fadeIn + Timing.sweep + Timing.hold) / total
        ring.add(fade(values: [0, 1, 1, 0], times: [0, fadeInEnd, fadeOutStart, 1], duration: total), forKey: "fade")

        // One lap of the bright band, starting as the edge arrives.
        let turn = CABasicAnimation(keyPath: "transform.rotation.z")
        turn.fromValue = 0
        turn.toValue = -2 * Double.pi  // clockwise on screen
        turn.beginTime = CACurrentMediaTime() + Timing.fadeIn * 0.4
        turn.duration = Timing.sweep + Timing.hold
        turn.timingFunction = CAMediaTimingFunction(controlPoints: 0.45, 0, 0.25, 1)
        turn.fillMode = .both
        colours.add(turn, forKey: "turn")

        // A faint wash that passes down the screen once, under the edge.
        let washHeight = size.height * 0.32
        let wash = CAGradientLayer()
        wash.frame = CGRect(x: 0, y: size.height, width: size.width, height: washHeight)
        wash.colors = [NSColor.clear, tint.withAlphaComponent(0.10), NSColor.white.withAlphaComponent(0.07), NSColor.clear].map { $0.cgColor }
        wash.locations = [0, 0.45, 0.6, 1]
        wash.startPoint = CGPoint(x: 0.5, y: 0)
        wash.endPoint = CGPoint(x: 0.5, y: 1)
        root.insertSublayer(wash, below: ring)

        let pass = CABasicAnimation(keyPath: "position.y")
        pass.fromValue = size.height + washHeight / 2  // above the top (layer y grows upward)
        pass.toValue = -washHeight / 2
        pass.beginTime = CACurrentMediaTime() + Timing.fadeIn * 0.5
        pass.duration = Timing.sweep
        pass.timingFunction = CAMediaTimingFunction(controlPoints: 0.4, 0, 0.2, 1)
        pass.fillMode = .both
        wash.add(pass, forKey: "pass")
    }

    private static func fade(values: [Float], times: [Double], duration: CFTimeInterval) -> CAKeyframeAnimation {
        let fade = CAKeyframeAnimation(keyPath: "opacity")
        fade.values = values
        fade.keyTimes = times.map { NSNumber(value: $0) }
        fade.duration = duration
        // Ease out into each held value; the last step eases out of the screen.
        fade.timingFunctions = Array(repeating: CAMediaTimingFunction(controlPoints: 0.2, 0.8, 0.2, 1), count: values.count - 1)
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
