import AppKit
import SwiftUI

/// The Nefarith mark: a crescent moon with a small star, the house sigil on the night stage.
/// The same geometry draws the menu bar glyph and the in-app emblem.
struct CrescentMark: Shape {
    func path(in rect: CGRect) -> Path {
        let s = min(rect.width, rect.height)
        let o = CGPoint(x: rect.midX - s / 2, y: rect.midY - s / 2)
        func p(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: o.x + x * s, y: o.y + y * s) }

        var moon = Path(ellipseIn: CGRect(origin: p(0.06, 0.12), size: CGSize(width: 0.76 * s, height: 0.76 * s)))
        let bite = Path(ellipseIn: CGRect(origin: p(0.30, 0.02), size: CGSize(width: 0.66 * s, height: 0.66 * s)))
        moon = moon.subtracting(bite)

        // A four-point star tucked into the crescent's opening.
        var star = Path()
        let c = p(0.78, 0.26)
        let r = 0.16 * s, w = 0.045 * s
        star.move(to: CGPoint(x: c.x, y: c.y - r))
        star.addQuadCurve(to: CGPoint(x: c.x + r, y: c.y), control: CGPoint(x: c.x + w, y: c.y - w))
        star.addQuadCurve(to: CGPoint(x: c.x, y: c.y + r), control: CGPoint(x: c.x + w, y: c.y + w))
        star.addQuadCurve(to: CGPoint(x: c.x - r, y: c.y), control: CGPoint(x: c.x - w, y: c.y + w))
        star.addQuadCurve(to: CGPoint(x: c.x, y: c.y - r), control: CGPoint(x: c.x - w, y: c.y - w))
        star.closeSubpath()
        moon.addPath(star)
        return moon
    }
}

/// Renders the status item image. Idle is a still template glyph; while she listens,
/// thinks or speaks, the item widens and shows her own animation beside the mark.
@MainActor
enum MenuBarIcon {
    static let height: CGFloat = 18
    static let activeWidth: CGFloat = 42

    static func idle() -> NSImage {
        render(width: height) {
            CrescentMark().fill(.black).frame(width: 16, height: 16)
        }
    }

    static func active(_ companion: Companion, phase: PresencePhase, level: Double, t: Double) -> NSImage {
        let energy = ListeningAnimation.energy(phase: phase, level: level, t: t)
        return render(width: activeWidth) {
            HStack(spacing: 3) {
                CrescentMark().fill(.black).frame(width: 15, height: 15)
                Canvas { gc, size in
                    ListeningStyles.draw(companion, in: &gc, size: size, t: t, energy: energy, phase: phase, tint: .black)
                }
                .frame(width: 20, height: 16)
            }
        }
    }

    private static func render(width: CGFloat, @ViewBuilder _ content: () -> some View) -> NSImage {
        let renderer = ImageRenderer(content: content().frame(width: width, height: height))
        renderer.scale = NSScreen.main?.backingScaleFactor ?? 2
        let image = renderer.nsImage ?? NSImage(size: NSSize(width: width, height: height))
        image.isTemplate = true
        return image
    }
}
