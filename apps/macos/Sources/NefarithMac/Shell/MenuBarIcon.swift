import AppKit
import SwiftUI

/// The Nefarith mark: a speech bubble holding five voice bars, one per companion, Nef's tallest in
/// the middle. Same geometry as `assets/brand/app-icon-macos.svg` (drawn there on a 1024 grid).
enum BubbleGeometry {
    /// The bubble's box on the 1024 grid, squared up so the mark centres in any square.
    static let box = CGRect(x: 200, y: 214, width: 636, height: 636)

    static func bubble() -> Path {
        var p = Path()
        p.move(to: CGPoint(x: 412, y: 262))
        p.addLine(to: CGPoint(x: 612, y: 262))
        p.addCurve(to: CGPoint(x: 836, y: 486), control1: CGPoint(x: 736, y: 262), control2: CGPoint(x: 836, y: 362))
        p.addCurve(to: CGPoint(x: 612, y: 710), control1: CGPoint(x: 836, y: 610), control2: CGPoint(x: 736, y: 710))
        p.addLine(to: CGPoint(x: 470, y: 710))
        p.addLine(to: CGPoint(x: 346, y: 802))
        p.addCurve(to: CGPoint(x: 322, y: 785), control1: CGPoint(x: 334, y: 811), control2: CGPoint(x: 318, y: 799))
        p.addLine(to: CGPoint(x: 352, y: 687))
        p.addCurve(to: CGPoint(x: 200, y: 486), control1: CGPoint(x: 262, y: 657), control2: CGPoint(x: 200, y: 575))
        p.addCurve(to: CGPoint(x: 412, y: 262), control1: CGPoint(x: 200, y: 362), control2: CGPoint(x: 288, y: 262))
        p.closeSubpath()
        return p
    }

    /// The five bars, left to right: Ellie, Yuri, Nef, Amy, Sunny. `bold` widens them for the
    /// menu bar, where the drawing is 16 pt and the icon's thin bars would close up.
    static func bars(bold: Bool = false) -> [CGRect] {
        let heights: [CGFloat] = [112, 204, 312, 224, 132]
        let width: CGFloat = bold ? 64 : 48
        let pitch: CGFloat = bold ? 86 : 78
        let centre: CGFloat = 532, mid: CGFloat = 486
        return heights.enumerated().map { i, h in
            CGRect(x: centre + CGFloat(i - 2) * pitch - width / 2, y: mid - h / 2, width: width, height: h)
        }
    }

    static func fit(_ rect: CGRect) -> CGAffineTransform {
        let s = min(rect.width, rect.height) / box.width
        let ox = rect.midX - box.midX * s, oy = rect.midY - box.midY * s
        return CGAffineTransform(a: s, b: 0, c: 0, d: s, tx: ox, ty: oy)
    }
}

/// The mark as one shape: the bubble with the bars cut out (for the template menu bar glyph).
struct BubbleMark: Shape {
    var bold = false
    func path(in rect: CGRect) -> Path {
        var p = BubbleGeometry.bubble()
        for bar in BubbleGeometry.bars(bold: bold) {
            p.addPath(Path(roundedRect: bar, cornerRadius: bar.width / 2))
        }
        return p.applying(BubbleGeometry.fit(rect))
    }
}

/// The mark in colour: a moonlit bubble with the companions' bars, for in-app emblems.
struct BrandMark: View {
    var body: some View {
        Canvas { gc, size in
            let t = BubbleGeometry.fit(CGRect(origin: .zero, size: size))
            gc.fill(BubbleGeometry.bubble().applying(t), with: .color(Theme.moon))
            // The icon's bar tones (app-icon-macos.svg): Ellie, Yuri, Nef, Amy, Sunny.
            let colours: [Color] = [0xE0607A, 0x8B74C4, 0x1E9A92, 0x6656D8, 0xEE9A2A].map { Color(hex: $0) }
            for (bar, colour) in zip(BubbleGeometry.bars(), colours) {
                gc.fill(Path(roundedRect: bar, cornerRadius: bar.width / 2).applying(t), with: .color(colour))
            }
        }
        .accessibilityHidden(true)
    }
}

/// Renders the status item image. Idle is a still template glyph; while she listens, thinks or
/// speaks, the item widens and shows the presence mark beside it. Drawn straight with Core Graphics
/// from the same shapes the SwiftUI mark uses: no SwiftUI render per frame, so the 15 fps
/// animation stays inside its budget.
@MainActor
enum MenuBarIcon {
    static let height: CGFloat = 18
    static let activeWidth: CGFloat = 42

    private static let idleImage: NSImage = template(width: height) { ctx in
        fillBubble(ctx, in: CGRect(x: 0.5, y: 0.5, width: 17, height: 17))
    }
    private static let idleBadgedImage: NSImage = template(width: height) { ctx in
        fillBubble(ctx, in: CGRect(x: 0.5, y: 0.5, width: 17, height: 17))
        badge(ctx, at: CGPoint(x: 14.6, y: 3.4))
    }

    /// `badged`: a memory waits for the owner's OK (a still dot on the bubble's corner).
    static func idle(badged: Bool = false) -> NSImage { badged ? idleBadgedImage : idleImage }

    static func active(_ companion: Companion, phase: PresencePhase, level: Double, t: Double, badged: Bool = false) -> NSImage {
        let energy = ListeningAnimation.energy(phase: phase, level: level, t: t)
        let markRect = CGRect(x: 20.5, y: 1, width: 20, height: 16)
        let shapes = ListeningStyles.shapes(size: markRect.size, t: t, energy: energy, phase: phase)
        return template(width: activeWidth) { ctx in
            fillBubble(ctx, in: CGRect(x: 1.5, y: 1, width: 16, height: 16))
            if badged { badge(ctx, at: CGPoint(x: 15.2, y: 3.6)) }
            ctx.translateBy(x: markRect.minX, y: markRect.minY)
            for shape in shapes {
                ctx.setAlpha(shape.opacity)
                ctx.addPath(shape.path.cgPath)
                switch shape.paint {
                case .fill:
                    ctx.fillPath()
                case .stroke(let width):
                    ctx.setLineWidth(width)
                    ctx.setLineCap(.round)
                    ctx.setLineJoin(.round)
                    ctx.strokePath()
                }
            }
        }
    }

    /// A dot with a clear ring cut around it, so it reads apart from the bubble at 16 pt.
    private static func badge(_ ctx: CGContext, at centre: CGPoint) {
        func circle(_ r: CGFloat) -> CGRect { CGRect(x: centre.x - r, y: centre.y - r, width: 2 * r, height: 2 * r) }
        ctx.saveGState()
        ctx.setBlendMode(.clear)
        ctx.fillEllipse(in: circle(4.4))
        ctx.restoreGState()
        ctx.fillEllipse(in: circle(3))
    }

    private static func fillBubble(_ ctx: CGContext, in rect: CGRect) {
        ctx.addPath(BubbleMark(bold: true).path(in: rect).cgPath)
        ctx.fillPath(using: .evenOdd)
    }

    /// A black template image drawn in top-left-origin coordinates (like SwiftUI paths).
    private static func template(width: CGFloat, _ draw: @escaping (CGContext) -> Void) -> NSImage {
        let image = NSImage(size: NSSize(width: width, height: height), flipped: true) { _ in
            guard let ctx = NSGraphicsContext.current?.cgContext else { return false }
            ctx.setFillColor(NSColor.black.cgColor)
            ctx.setStrokeColor(NSColor.black.cgColor)
            draw(ctx)
            return true
        }
        image.isTemplate = true
        return image
    }
}

/// The menu bar's word on memories a companion offered to keep, waiting for the owner's OK.
enum MemoryBadge {
    /// "1 memory waiting for your OK", or nil when none are.
    static func text(_ count: Int) -> String? {
        guard count > 0 else { return nil }
        return count == 1 ? "1 memory waiting for your OK" : "\(count) memories waiting for your OK"
    }

    /// The item's VoiceOver label: the count goes with it.
    static func accessibilityLabel(_ count: Int) -> String {
        text(count).map { "Nefarith, \($0)" } ?? "Nefarith"
    }
}
