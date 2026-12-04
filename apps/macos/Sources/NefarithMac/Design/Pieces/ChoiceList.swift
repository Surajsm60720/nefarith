// Adapted from SwiftPieces "choice-group" (https://swiftpieces.com/docs/components/inputs/choice-group), MIT + Commons Clause; see LICENSE-SwiftPieces.txt in this folder.

import SwiftUI

/// Options as rows in a grouped card with radio rings. One accent drop flows between the
/// rings: the end facing the move leads and the far end follows, so it stretches toward
/// the new row and gathers into its ring. Rows can be any height; the drop finds each
/// ring's centre. Up and Down move the choice when the list has focus.
struct ChoiceList<Option: Hashable, Row: View>: View {
    let options: [Option]
    @Binding var selection: Option
    var accessibilityLabel: (Option) -> String
    @ViewBuilder var row: (Option, Bool) -> Row

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.isEnabled) private var isEnabled
    @State private var centers: [Int: CGFloat] = [:]
    @State private var top: CGFloat = 0
    @State private var bottom: CGFloat = 0
    @State private var placed = false
    @State private var hovered: Int?
    @FocusState private var focused: Bool

    private let ring: CGFloat = 18
    private let drop: CGFloat = 8
    private let rowPadding: CGFloat = Theme.Space.m

    var body: some View {
        VStack(spacing: 0) {
            ForEach(Array(options.enumerated()), id: \.element) { index, option in
                if index > 0 { Divider().padding(.leading, rowPadding + ring + Theme.Space.m) }
                rowView(option, index: index)
            }
        }
        .coordinateSpace(.named("ChoiceList"))
        .overlay(alignment: .topLeading) { radioDrop }
        .background(.background.secondary, in: .rect(cornerRadius: Theme.Radius.card))
        .overlay {
            RoundedRectangle(cornerRadius: Theme.Radius.card)
                .strokeBorder(focused ? Color.accentColor.opacity(0.6) : Color(nsColor: .separatorColor).opacity(0.6), lineWidth: focused ? 2 : 0.5)
        }
        .focusable(isEnabled, interactions: .activate)
        .focused($focused)
        .focusEffectDisabled()
        .onKeyPress(.upArrow) { move(by: -1) }
        .onKeyPress(.downArrow) { move(by: 1) }
        .opacity(isEnabled ? 1 : 0.45)
        .onChange(of: selectedIndex) { _, index in flow(to: index) }
        .accessibilityElement(children: .contain)
    }

    private var selectedIndex: Int? { options.firstIndex(of: selection) }

    private func rowView(_ option: Option, index: Int) -> some View {
        let selected = option == selection
        return Button {
            guard option != selection else { return }
            selection = option
        } label: {
            HStack(alignment: .center, spacing: Theme.Space.m) {
                Circle()
                    .strokeBorder(selected ? Color.accentColor : Color.secondary.opacity(0.5), lineWidth: 1.5)
                    .frame(width: ring, height: ring)
                    .animation(PieceSprings(reduceMotion: reduceMotion).snap, value: selected)
                row(option, selected)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(.horizontal, rowPadding)
            .padding(.vertical, 10)
            .background(Color.primary.opacity(hovered == index && !selected ? 0.04 : 0))
            .contentShape(.rect)
        }
        .buttonStyle(ChoiceRowStyle())
        .onHover { hovered = $0 ? index : (hovered == index ? nil : hovered) }
        .onGeometryChange(for: CGFloat.self) { $0.frame(in: .named("ChoiceList")).midY } action: { center in
            centers[index] = center
            if index == selectedIndex { placed ? flow(to: index) : place(at: center) }
        }
        .accessibilityLabel(accessibilityLabel(option))
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    @ViewBuilder private var radioDrop: some View {
        SpringEdge(value: top) { top in
            SpringEdge(value: bottom) { bottom in
                Capsule()
                    .fill(Color.accentColor)
                    .frame(width: drop, height: max(bottom - top, drop * 0.6))
                    .offset(x: rowPadding + (ring - drop) / 2, y: top)
            }
        }
        .opacity(placed ? 1 : 0)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    private func move(by delta: Int) -> KeyPress.Result {
        guard let index = selectedIndex, options.indices.contains(index + delta) else { return .ignored }
        selection = options[index + delta]
        return .handled
    }

    private func place(at center: CGFloat) {
        withoutAnimation {
            top = center - drop / 2
            bottom = center + drop / 2
            placed = true
        }
    }

    private func flow(to index: Int?) {
        guard let index, let center = centers[index] else { return }
        guard placed else { return place(at: center) }
        let newTop = center - drop / 2, newBottom = center + drop / 2
        guard newTop != top || newBottom != bottom else { return }
        let down = newTop > top
        let springs = PieceSprings(reduceMotion: reduceMotion).flow(forward: down)
        if down {
            withAnimation(springs.leading) { bottom = newBottom }
            withAnimation(springs.trailing) { top = newTop }
        } else {
            withAnimation(springs.leading) { top = newTop }
            withAnimation(springs.trailing) { bottom = newBottom }
        }
    }
}

/// A row shaded while pressed, the way a list row is.
private struct ChoiceRowStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background(Color.primary.opacity(configuration.isPressed ? 0.07 : 0))
            .animation(configuration.isPressed ? .spring(PieceSprings.tight) : .easeOut(duration: 0.2), value: configuration.isPressed)
    }
}
