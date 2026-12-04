// Adapted from SwiftPieces "glass-segments" (https://swiftpieces.com/docs/components/glass/glass-segments), MIT + Commons Clause; see LICENSE-SwiftPieces.txt in this folder.

import SwiftUI

/// A segmented control on a glass track with an accent lens moving through it. The lens's
/// edges are sprung apart, so it reaches toward the new segment and gathers in; the label
/// ink flips exactly under its edge. Click a segment, drag the lens, or use the arrow keys
/// when focused.
struct GlassSegments<Option: Hashable>: View {
    let options: [Option]
    @Binding var selection: Option
    var height: CGFloat = 26
    let label: (Option) -> String
    var systemImage: ((Option) -> String?)? = nil

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.isEnabled) private var isEnabled
    @Environment(\.controlActiveState) private var activeState
    @State private var lowerEdge: CGFloat = 0
    @State private var upperEdge: CGFloat = 1
    @State private var placed = false
    @State private var hovered: Int?
    @State private var dragging = false
    @FocusState private var focused: Bool

    private let inset: CGFloat = 3

    var body: some View {
        LiquidGroup {
            GeometryReader { proxy in
                lens(segment: proxy.size.width / count) { shape in
                    Color.clear.liquidSurface(shape, tint: lensTint)
                }
            }
            .frame(height: height)
            .padding(inset)
            .background { Color.clear.liquidSurface(.capsule) }
        }
        .overlay { row.padding(inset) }
        .focusable(isEnabled, interactions: .activate)
        .focused($focused)
        .focusEffectDisabled()
        .overlay {
            Capsule().strokeBorder(Color.accentColor.opacity(0.5), lineWidth: 3).padding(-2).opacity(focused ? 1 : 0)
        }
        .onKeyPress(.leftArrow) { move(by: -1) }
        .onKeyPress(.rightArrow) { move(by: 1) }
        .opacity(isEnabled ? 1 : 0.45)
        .onAppear(perform: place)
        .onChange(of: selection) { _, new in
            guard !dragging, let index = options.firstIndex(of: new) else { return }
            handOff(to: index)
        }
        .accessibilityElement(children: .contain)
    }

    private var count: CGFloat { CGFloat(max(options.count, 1)) }
    private var selectedIndex: Int { options.firstIndex(of: selection) ?? 0 }
    private var lensTint: Color { activeState == .inactive ? Color.secondary.opacity(0.55) : .accentColor }

    private var row: some View {
        GeometryReader { proxy in
            let segment = proxy.size.width / count
            ZStack(alignment: .leading) {
                labels(segment: segment, ink: .primary, accessible: true)
                // The same row in white, cut to the lens, so the ink hands over under its edge.
                labels(segment: segment, ink: .white, accessible: false)
                    .mask(alignment: .topLeading) { lens(segment: segment) { $0 } }
                    .accessibilityHidden(true)
            }
            .contentShape(.rect)
            .gesture(drag(segment: segment), including: isEnabled ? .all : .none)
        }
    }

    private func labels(segment: CGFloat, ink: Color, accessible: Bool) -> some View {
        HStack(spacing: 0) {
            ForEach(Array(options.enumerated()), id: \.offset) { index, option in
                Group {
                    if let image = systemImage?(option) {
                        Label(label(option), systemImage: image)
                    } else {
                        Text(label(option))
                    }
                }
                .font(.callout.weight(index == selectedIndex ? .semibold : .regular))
                .foregroundStyle(ink.opacity(accessible && hovered == index && index != selectedIndex ? 0.75 : 1))
                .lineLimit(1)
                .minimumScaleFactor(0.8)
                .padding(.horizontal, 8)
                .frame(width: segment, height: height)
                .contentShape(.rect)
                .onHover { inside in if accessible { hovered = inside ? index : (hovered == index ? nil : hovered) } }
                .accessibilityElement(children: .combine)
                .accessibilityAddTraits(index == selectedIndex ? [.isButton, .isSelected] : .isButton)
                .accessibilityAction { select(index) }
                .accessibilityHidden(!accessible)
            }
        }
    }

    private func lens<Content: View>(segment: CGFloat, @ViewBuilder _ content: @escaping (LensShape) -> Content) -> some View {
        SpringEdge(value: lowerEdge) { lower in
            SpringEdge(value: upperEdge) { upper in
                content(LensShape(lower: lower * segment, upper: upper * segment))
            }
        }
    }

    private func drag(segment: CGFloat) -> some Gesture {
        DragGesture(minimumDistance: 0)
            .onChanged { value in
                let index = clampIndex(Int(value.location.x / segment))
                if abs(value.translation.width) > 4 { dragging = true }
                if dragging, index != selectedIndex { select(index) }
            }
            .onEnded { value in
                let index = clampIndex(Int(value.location.x / segment))
                dragging = false
                if index != selectedIndex { select(index) } else { handOff(to: index) }
            }
    }

    private func clampIndex(_ i: Int) -> Int { min(max(i, 0), options.count - 1) }

    private func move(by delta: Int) -> KeyPress.Result {
        let next = selectedIndex + delta
        guard options.indices.contains(next) else { return .ignored }
        select(next)
        return .handled
    }

    private func select(_ index: Int) {
        handOff(to: index)
        // The value spring never overshoots, so whatever reads the binding never shows a value that isn't true.
        withAnimation(.spring(duration: 0.35, bounce: 0)) { selection = options[index] }
    }

    private func place() {
        withoutAnimation {
            lowerEdge = CGFloat(selectedIndex)
            upperEdge = CGFloat(selectedIndex + 1)
            placed = true
        }
    }

    /// Edge by edge: the edge facing the new segment leads, the far edge follows and gathers in.
    private func handOff(to index: Int) {
        let lower = CGFloat(index), upper = CGFloat(index + 1)
        guard lower != lowerEdge || upper != upperEdge else { return }
        let forward = lower > lowerEdge
        let springs = PieceSprings(reduceMotion: reduceMotion).flow(forward: forward)
        if forward {
            withAnimation(springs.leading) { upperEdge = upper }
            withAnimation(springs.trailing) { lowerEdge = lower }
        } else {
            withAnimation(springs.leading) { lowerEdge = lower }
            withAnimation(springs.trailing) { upperEdge = upper }
        }
    }
}

/// The lens: a capsule between two edges, in points from the leading end.
struct LensShape: Shape {
    var lower: CGFloat
    var upper: CGFloat

    func path(in rect: CGRect) -> Path {
        let lo = min(lower, upper), width = max(abs(upper - lower), rect.height)
        return Capsule().path(in: CGRect(x: lo, y: rect.minY, width: width, height: rect.height))
    }
}
