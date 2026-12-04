// Adapted from SwiftPieces "piece-motion" and "piece-liquid" foundations, as shipped inside each piece (https://swiftpieces.com/docs/components/controls/liquid-switch), MIT + Commons Clause; see LICENSE-SwiftPieces.txt in this folder.
//
// The shared motion and glass language the ported pieces use. On macOS the haptics and
// sounds are dropped; Reduce Motion swaps every spring for a short one with no overshoot,
// and Reduce Transparency swaps glass for a solid fill.

import SwiftUI

/// Spring tiers and the role each moment of motion plays. Build one from the environment:
/// `PieceSprings(reduceMotion: reduceMotion)`.
struct PieceSprings {
    var reduceMotion = false

    /// No overshoot, about 90 ms. A press landing under the pointer.
    static var tight: Spring { Spring(duration: 0.14, bounce: 0) }
    /// A hint of give. Snapping to a stop, a segment, a row.
    static var responsive: Spring { Spring(duration: 0.32, bounce: 0.25) }
    /// Visible give: a drag settling home.
    static var elastic: Spring { Spring(duration: 0.42, bounce: 0.38) }
    /// A resolved action landing. At most once per interaction.
    static var expressive: Spring { Spring(duration: 0.48, bounce: 0.42) }
    /// Unhurried. Opening larger surfaces.
    static var calm: Spring { Spring(duration: 0.5, bounce: 0.2) }

    private static var still: Animation { .spring(duration: 0.25, bounce: 0) }

    var press: Animation { .spring(Self.tight) }
    var release: Animation { reduceMotion ? Self.still : .spring(Self.elastic) }
    var snap: Animation { reduceMotion ? Self.still : .spring(Self.responsive) }
    var morph: Animation { reduceMotion ? Self.still : .spring(duration: 0.4, bounce: 0.2) }
    var reveal: Animation { reduceMotion ? .easeOut(duration: 0.2) : .spring(Self.calm) }
    var dismiss: Animation { reduceMotion ? .easeIn(duration: 0.18) : .spring(duration: 0.3, bounce: 0.08) }
    var success: Animation { reduceMotion ? .easeOut(duration: 0.24) : .spring(Self.expressive) }

    /// Content swapped in a container that stays put: blur across, or a fade under Reduce Motion.
    @MainActor var swap: AnyTransition { reduceMotion ? .opacity : AnyTransition(.blurReplace) }

    /// The springs for a two-edged shape (a drop, a thumb, a puck) moving toward higher
    /// values when `forward`: the edge facing the move leads on the tight spring and the far
    /// edge follows on the responsive one, so it stretches toward the target and gathers in.
    /// Under Reduce Motion both share one short spring and the shape slides whole.
    func flow(forward: Bool) -> (leading: Animation, trailing: Animation) {
        guard !reduceMotion else { return (snap, snap) }
        return (.spring(Self.tight), .spring(Self.responsive))
    }

    /// Resistance past a limit, like a scroll view's edge. Never reaches `limit`.
    static func rubberBand(_ overshoot: CGFloat, limit: CGFloat, coefficient: CGFloat = 0.55) -> CGFloat {
        guard limit > 0, overshoot != 0 else { return 0 }
        let banded = (1 - 1 / (abs(overshoot) * coefficient / limit + 1)) * limit
        return overshoot < 0 ? -banded : banded
    }
}

/// One edge of a shape animated on its own spring. Nest two to give a shape's two edges
/// separate springs; one shape holding both would animate them as one value.
struct SpringEdge<Content: View>: View, Animatable {
    var value: CGFloat
    @ViewBuilder let content: (CGFloat) -> Content

    nonisolated var animatableData: CGFloat {
        get { value }
        set { value = newValue }
    }

    var body: some View { content(value) }
}

/// Runs `change` with no animation.
@MainActor func withoutAnimation(_ change: () -> Void) {
    var transaction = Transaction()
    transaction.disablesAnimations = true
    withTransaction(transaction, change)
}

// MARK: - Liquid glass

/// Glass shapes that melt into each other through a neck when they rest within `merge`
/// points: Liquid Glass's `GlassEffectContainer`, or plain shapes under Reduce Transparency.
enum PieceLiquid {
    /// Shapes closer than this share a neck.
    static let merge: CGFloat = 20
    /// Parts of one control rest this close, so the neck holds.
    static let joined: CGFloat = 4
    /// A bubble leaving its parent: slow enough that the neck's stretch reads.
    static func split(reduceMotion: Bool) -> Animation {
        reduceMotion ? .easeOut(duration: 0.2) : .spring(duration: 0.55, bounce: 0.22)
    }
    /// A bubble going home. No bounce, which would carry it out the far side.
    static func home(reduceMotion: Bool) -> Animation {
        reduceMotion ? .easeIn(duration: 0.18) : .spring(duration: 0.45, bounce: 0)
    }
}

struct LiquidGroup<Content: View>: View {
    var spacing: CGFloat = PieceLiquid.merge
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

private struct LiquidSurface<S: Shape>: ViewModifier {
    var shape: S
    var tint: Color?
    var interactive: Bool
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    @Environment(\.colorScheme) private var colorScheme

    func body(content: Content) -> some View {
        if reduceTransparency {
            content
                .background { shape.fill(tint ?? Color(nsColor: .controlBackgroundColor)) }
                .overlay { shape.stroke(.separator, lineWidth: 0.5) }
        } else {
            // The tint is painted inside clear glass rather than tinting the glass, so it
            // stays crisp to the edge and the necks between shapes stay clear.
            content
                .background { shape.fill(tint ?? .clear) }
                .glassEffect(interactive ? Glass.regular.interactive() : .regular, in: shape)
        }
    }
}

extension View {
    /// Draws this view on a liquid glass `shape`. Inside a `LiquidGroup` it can merge with
    /// its neighbours.
    func liquidSurface<S: Shape>(_ shape: S, tint: Color? = nil, interactive: Bool = false) -> some View {
        modifier(LiquidSurface(shape: shape, tint: tint, interactive: interactive))
    }

    /// A short horizontal shake for a refused action, once per change of `trigger`.
    /// Still under Reduce Motion.
    func pieceShake(trigger: Int, reduceMotion: Bool) -> some View {
        modifier(ShakeEffect(travel: CGFloat(trigger), amount: reduceMotion ? 0 : 6))
            .animation(reduceMotion ? nil : .easeOut(duration: 0.4), value: trigger)
    }
}

/// Three dying swings per whole step of `travel`; at rest on whole numbers.
private struct ShakeEffect: GeometryEffect {
    var travel: CGFloat
    var amount: CGFloat

    nonisolated var animatableData: CGFloat {
        get { travel }
        set { travel = newValue }
    }

    nonisolated func effectValue(size: CGSize) -> ProjectionTransform {
        let phase = travel - travel.rounded(.down)
        let x = amount * sin(phase * .pi * 6) * (1 - phase)
        return ProjectionTransform(CGAffineTransform(translationX: x, y: 0))
    }
}
