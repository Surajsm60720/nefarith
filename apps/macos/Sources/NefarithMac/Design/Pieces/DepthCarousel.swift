// Adapted from SwiftPieces "depth-carousel" (https://swiftpieces.com/docs/components/lists/depth-carousel), MIT + Commons Clause; see LICENSE-SwiftPieces.txt in this folder.

import SwiftUI

/// A row of pages that recede in depth from the centred one. Neighbours sit smaller, dimmer and
/// lower in the stack; clicking one (or pressing ← →) brings it forward on a snap spring. Each page
/// gets its `phase`: 0 at centre, -1 one place toward the leading edge, 1 toward the trailing edge,
/// for inner parallax.
///
/// The Mac version drops the scroll view and the scrubbable track: at popover size every page is
/// already in view, so a click is the whole gesture. Pages past `visible` places fade out.
struct DepthCarousel<Item: Identifiable, Content: View>: View {
    let items: [Item]
    @Binding var selection: Item.ID
    var itemWidth: CGFloat = 72
    /// Centre-to-centre distance to the first neighbour; later ones tuck in tighter.
    var stride: CGFloat = 70
    var visible = 2
    var recede: CGFloat = 0.2
    var dim: Double = 0.35
    @ViewBuilder let content: (Item, CGFloat, Bool) -> Content

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var hovered: Item.ID?
    @FocusState private var focused: Bool

    private var current: Int { items.firstIndex { $0.id == selection } ?? 0 }

    var body: some View {
        ZStack {
            ForEach(Array(items.enumerated()), id: \.element.id) { index, item in
                page(item, at: index)
            }
        }
        .frame(maxWidth: .infinity)
        .animation(reduceMotion ? .easeOut(duration: 0.2) : .spring(duration: 0.32, bounce: 0.25), value: current)
        .focusable()
        .focusEffectDisabled()
        .focused($focused)
        .onKeyPress(.leftArrow) { move(by: -1) }
        .onKeyPress(.rightArrow) { move(by: 1) }
        .accessibilityElement(children: .contain)
    }

    private func page(_ item: Item, at index: Int) -> some View {
        let phase = CGFloat(index - current)
        let distance = abs(phase)
        let depth = reduceMotion ? 0 : min(distance, CGFloat(visible))
        let centred = index == current
        let leaning = !centred && hovered == item.id
        // The first neighbour sits a full stride out; further ones tuck in behind it.
        let x = phase == 0 ? 0 : (phase > 0 ? 1 : -1) * (stride + max(0, distance - 1) * stride * 0.62)
        let shown = distance <= CGFloat(visible)
        return content(item, reduceMotion ? 0 : max(-1, min(1, phase)), centred)
            .frame(width: itemWidth)
            .compositingGroup()
            .scaleEffect((1 - recede * depth) * (leaning && !reduceMotion ? 1.06 : 1))
            .opacity(shown ? 1 - dim * Double(min(distance, 2)) / 2 * (leaning ? 0.4 : 1) : 0)
            .offset(x: x)
            .zIndex(Double(10 - distance))
            .animation(.easeOut(duration: 0.15), value: leaning)
            .overlay {
                if !centred && shown {
                    Button { selection = item.id } label: { Color.clear.contentShape(.circle) }
                        .buttonStyle(.plain)
                        .offset(x: x)
                        .onHover { inside in hovered = inside ? item.id : (hovered == item.id ? nil : hovered) }
                        .accessibilityHidden(true)
                }
            }
            .allowsHitTesting(shown)
    }

    private func move(by step: Int) -> KeyPress.Result {
        let next = current + step
        guard items.indices.contains(next) else { return .ignored }
        selection = items[next].id
        return .handled
    }
}
