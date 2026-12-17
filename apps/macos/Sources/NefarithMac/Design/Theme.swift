import AppKit
import SwiftUI

/// House tokens. Colours mirror `apps/web/src/styles.css` (night, moon) so the native
/// chrome and the theatre read as one product. Everything else defers to the system:
/// SF Pro, semantic colours, materials, and the standard control sizes.
enum Theme {
    static let night = Color(hex: 0x14121B)
    static let nightRaised = Color(hex: 0x1E1B28)
    static let moon = Color(hex: 0xECE9F4)
    static let moonDim = Color(hex: 0xA29DB3)

    /// Her teal, the one colour in Settings' chrome: the selected section, each pane's symbol,
    /// held changes and the slider. Nefarith's own glow on night, her deeper accent on moonlight.
    static func her(_ scheme: ColorScheme) -> Color {
        scheme == .dark ? Companion.nef.glow : Companion.nef.accent
    }

    /// Her teal behind white words (a prominent button): deep enough for 4.5:1 in both modes.
    static let herControl = Color(nsColor: NSColor(name: nil) { appearance in
        appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
            ? NSColor(red: 0x1A / 255, green: 0x76 / 255, blue: 0x71 / 255, alpha: 1)
            : NSColor(red: 0x0A / 255, green: 0x5C / 255, blue: 0x5C / 255, alpha: 1)
    })

    /// Spacing on a 4 pt grid.
    enum Space {
        static let xs: CGFloat = 4
        static let s: CGFloat = 8
        static let m: CGFloat = 12
        static let l: CGFloat = 20
        static let xl: CGFloat = 28
        static let xxl: CGFloat = 40
    }

    enum Radius {
        static let control: CGFloat = 8
        static let card: CGFloat = 12
        static let panel: CGFloat = 18
    }

    /// The one spring the app uses for state changes nobody dragged: critically damped.
    static let settle = Animation.spring(response: 0.38, dampingFraction: 1)
    /// For things that answer a press.
    static let snap = Animation.spring(response: 0.24, dampingFraction: 0.9)
}

extension View {
    /// A grouped surface like the boxes in System Settings, made of frosted glass so the night
    /// sky behind Settings shows through faintly. Static: nothing redraws unless the content does.
    func groupedSurface() -> some View {
        padding(Theme.Space.m)
            .cardSurface()
    }

    /// The card material on its own, for surfaces that lay out their own padding.
    func cardSurface(cornerRadius: CGFloat = Theme.Radius.card) -> some View {
        modifier(CardSurface(cornerRadius: cornerRadius))
    }
}

private struct CardSurface: ViewModifier {
    let cornerRadius: CGFloat
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency

    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
        let dark = colorScheme == .dark
        content
            .background {
                if reduceTransparency {
                    shape.fill(.background.secondary)
                } else {
                    // Frost, then a whisper of white so the card lifts off the sky in both modes.
                    shape.fill(dark ? .thinMaterial : .regularMaterial)
                    shape.fill(Color.white.opacity(dark ? 0.03 : 0.35))
                }
            }
            .overlay {
                // A lit top edge fading down the sides: the glass catching the light.
                shape.strokeBorder(
                    LinearGradient(
                        colors: dark
                            ? [Color.white.opacity(0.16), Color.white.opacity(0.05)]
                            : [Color.white.opacity(0.9), Color.black.opacity(0.08)],
                        startPoint: .top, endPoint: .bottom),
                    lineWidth: dark ? 0.5 : 0.75)
            }
            .shadow(color: .black.opacity(dark ? 0.18 : 0.05), radius: dark ? 10 : 8, y: dark ? 4 : 2)
    }
}

/// The night sky behind Settings, lit by the companion on stage: a deep sky with her glow
/// rising from the top corner and a few stars in dark mode; a pale dawn wash in her colour in
/// light mode. Fully static (drawn once per size or companion change), so it costs nothing at idle.
struct NightBackdrop: View {
    let companion: Companion
    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        let dark = colorScheme == .dark
        ZStack {
            if dark {
                LinearGradient(colors: [Color(hex: 0x1A1726), Theme.night, Color(hex: 0x0F0E15)], startPoint: .top, endPoint: .bottom)
            } else {
                LinearGradient(colors: [Color(hex: 0xF7F6FB), Color(hex: 0xF1F0F5)], startPoint: .top, endPoint: .bottom)
            }
            // Her light, high in the far corner.
            RadialGradient(
                colors: [companion.glow.opacity(dark ? 0.42 : 0.38), companion.glow.opacity(dark ? 0.12 : 0.10), companion.glow.opacity(0)],
                center: UnitPoint(x: 0.9, y: -0.1), startRadius: 0, endRadius: 820)
            // A cooler aurora band across the top, so the sky isn't one colour.
            EllipticalGradient(
                colors: [Color(hex: 0x6656D8).opacity(dark ? 0.26 : 0.14), Color(hex: 0x6656D8).opacity(0)],
                center: UnitPoint(x: 0.3, y: -0.05), startRadiusFraction: 0, endRadiusFraction: 0.55)
            if dark {
                StarField().opacity(0.9)
            }
        }
        .animation(.easeInOut(duration: 0.6), value: companion)
        .accessibilityHidden(true)
        .allowsHitTesting(false)
    }
}

/// A sparse, still field of stars that thins out down the window. Same layout every launch.
private struct StarField: View {
    var body: some View {
        Canvas { gc, size in
            var seed: UInt64 = 0x9E3779B97F4A7C15
            func next() -> Double {
                seed = seed &* 6364136223846793005 &+ 1442695040888963407
                return Double(seed >> 11) / Double(1 << 53)
            }
            let count = Int(size.width * size.height / 9000)
            for _ in 0..<count {
                let x = next() * size.width
                let fall = next()
                let y = fall * fall * size.height * 0.75
                let r = 0.4 + next() * 0.9
                let alpha = (0.15 + next() * 0.55) * (1 - fall * 0.8)
                gc.fill(Path(ellipseIn: CGRect(x: x - r, y: y - r, width: 2 * r, height: 2 * r)), with: .color(Theme.moon.opacity(alpha)))
            }
        }
    }
}
