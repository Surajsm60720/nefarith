// Adapted from SwiftPieces "glass-surface" (https://swiftpieces.com/docs/components/glass/glass-surface), MIT + Commons Clause; see LICENSE-SwiftPieces.txt in this folder.

import SwiftUI

/// Liquid Glass for our own floating surfaces (the menu bar popover, the pill, the guide), with the
/// press and hover feel of a control. macOS 26 draws real glass; under Reduce Transparency it falls
/// back to an opaque fill so text keeps its contrast.
///
/// - `tint` paints inside clear glass rather than tinting the glass, so a colour stays crisp to the
///   edge and a tint change animates like any colour (tinted glass snaps).
/// - `interactive` adds hover light and a small sink under the pointer. Use it on surfaces that are
///   themselves a button; leave it off for containers.
extension View {
    func glassSurface(
        _ shape: GlassSurfaceShape = .capsule,
        tint: Color? = nil,
        interactive: Bool = false,
        pressed: Bool = false
    ) -> some View {
        modifier(GlassSurfaceModifier(shape: shape, tint: tint, interactive: interactive, pressed: pressed))
    }
}

enum GlassSurfaceShape {
    case capsule
    case circle
    case rect(cornerRadius: CGFloat)

    var shape: AnyShape {
        switch self {
        case .capsule: AnyShape(Capsule())
        case .circle: AnyShape(Circle())
        case .rect(let radius): AnyShape(RoundedRectangle(cornerRadius: radius, style: .continuous))
        }
    }
}

/// Glass shapes inside one group melt into each other when they come within `spacing` points.
/// Parts of one control rest `joined` apart so the neck holds; separate actions rest `apart`.
struct GlassGroup<Content: View>: View {
    static var joined: CGFloat { 4 }
    static var apart: CGFloat { 26 }

    var spacing: CGFloat = 20
    @ViewBuilder var content: Content
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency

    var body: some View {
        if reduceTransparency {
            content
        } else {
            GlassEffectContainer(spacing: spacing) { content }
        }
    }
}

private struct GlassSurfaceModifier: ViewModifier {
    let shape: GlassSurfaceShape
    let tint: Color?
    let interactive: Bool
    /// Set by a caller that tracks its own press (a hold gesture), so the surface sinks with it.
    let pressed: Bool

    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.isEnabled) private var isEnabled
    @State private var hovering = false

    func body(content: Content) -> some View {
        let s = shape.shape
        let lit = interactive && isEnabled && hovering
        let sunk = interactive && isEnabled && pressed && !reduceMotion
        return content
            .background {
                ZStack {
                    if reduceTransparency {
                        s.fill(colorScheme == .dark ? Color(white: 0.17) : Color(white: 0.97))
                    }
                    if let tint { s.fill(tint) }
                    // Hover light: a soft wash from the top, the Mac's answer to a finger landing.
                    s.fill(LinearGradient(colors: [.white.opacity(lit ? 0.16 : 0), .white.opacity(0)], startPoint: .top, endPoint: .bottom))
                }
            }
            .modifier(GlassLayer(shape: s, enabled: !reduceTransparency, interactive: interactive))
            .scaleEffect(sunk ? 0.97 : 1)
            .opacity(isEnabled ? 1 : 0.5)
            .saturation(isEnabled ? 1 : 0.3)
            .animation(sunk ? .spring(duration: 0.14, bounce: 0) : .spring(duration: 0.32, bounce: reduceMotion ? 0 : 0.25), value: sunk)
            .animation(.easeOut(duration: 0.15), value: lit)
            .onHover { inside in if interactive { hovering = inside } }
    }
}

private struct GlassLayer: ViewModifier {
    let shape: AnyShape
    let enabled: Bool
    let interactive: Bool

    func body(content: Content) -> some View {
        if enabled {
            content.glassEffect(interactive ? .regular.interactive() : .regular, in: shape)
        } else {
            content
                .clipShape(shape)
                .overlay { shape.stroke(.separator, lineWidth: 0.5) }
        }
    }
}
