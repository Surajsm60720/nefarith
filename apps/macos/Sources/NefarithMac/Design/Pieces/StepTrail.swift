// Adapted from SwiftPieces "step-trail" (https://swiftpieces.com/docs/components/navigation/step-trail), MIT + Commons Clause; see LICENSE-SwiftPieces.txt in this folder.

import SwiftUI

/// The setup tour's progress, down the night sidebar: the stops are glass beads joined by
/// short liquid necks, so the trail reads as one shape. Done steps carry a check, and the
/// current step is a moonlit puck. Moving on stretches the puck from one stop to the next,
/// its leading end first, and gathers it there.
///
/// Click a done step, or one already reached after going back, to go there. A step not
/// reached yet shakes and nothing moves.
struct StepTrail: View {
    let steps: [String]
    let current: Int
    /// The furthest step reached; steps up to it can be revisited.
    let reached: Int
    var onSelect: (Int) -> Void

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var top: CGFloat = 0
    @State private var bottom: CGFloat = 0
    @State private var hovered: Int?
    @State private var shakes: [Int: Int] = [:]

    private let stop: CGFloat = 22
    private let gap: CGFloat = 12
    private let inset: CGFloat = 3
    private var pitch: CGFloat { stop + gap }

    var body: some View {
        ZStack(alignment: .topLeading) {
            beads
            puck
            VStack(alignment: .leading, spacing: gap) {
                ForEach(Array(steps.enumerated()), id: \.offset) { index, title in
                    row(index, title)
                }
            }
        }
        .onAppear(perform: place)
        .onChange(of: current) { _, _ in flow() }
    }

    /// One glass column: beads close enough that their necks hold.
    private var beads: some View {
        LiquidGroup {
            VStack(spacing: 0) {
                ForEach(steps.indices, id: \.self) { index in
                    if index > 0 {
                        // The neck: a narrow waist of the same glass, so the beads read as one string.
                        Color.clear
                            .frame(width: 8, height: gap + 6)
                            .liquidSurface(Rectangle(), tint: Theme.moon.opacity(index <= current ? 0.10 : 0))
                            .padding(.vertical, -3)
                    }
                    Color.clear
                        .frame(width: stop, height: stop)
                        .liquidSurface(.circle, tint: Theme.moon.opacity(index < current ? 0.10 : 0))
                        .pieceShake(trigger: shakes[index, default: 0], reduceMotion: reduceMotion)
                }
            }
        }
        .accessibilityHidden(true)
    }

    private var puck: some View {
        SpringEdge(value: top) { top in
            SpringEdge(value: bottom) { bottom in
                Capsule()
                    .fill(Theme.moon)
                    .shadow(color: Theme.moon.opacity(0.45), radius: 6)
                    .frame(width: stop - inset * 2, height: max(bottom - top, (stop - inset * 2) * 0.6))
                    .offset(x: inset, y: top)
            }
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    private func row(_ index: Int, _ title: String) -> some View {
        let state = state(of: index)
        let reachable = index <= reached && index != current
        return Button {
            if index <= reached { onSelect(index) } else { shakes[index, default: 0] += 1 }
        } label: {
            HStack(spacing: 12) {
                glyph(index, state)
                    .frame(width: stop, height: stop)
                Text(title)
                    .font(.callout.weight(state == .current ? .semibold : .regular))
                    .foregroundStyle(state == .upcoming ? Theme.moonDim.opacity(0.75) : Theme.moon)
                    .opacity(hovered == index && reachable ? 0.8 : 1)
                Spacer(minLength: 0)
            }
            .frame(height: stop)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .onHover { hovered = $0 ? index : (hovered == index ? nil : hovered) }
        .help(reachable ? "Go to \(title)" : "")
        .accessibilityLabel(title)
        .accessibilityValue(state == .done ? "Done" : state == .current ? "Current step" : index <= reached ? "Reached" : "Not reached yet")
        .accessibilityAddTraits(state == .current ? .isSelected : [])
    }

    @ViewBuilder private func glyph(_ index: Int, _ state: StepState) -> some View {
        let springs = PieceSprings(reduceMotion: reduceMotion)
        ZStack {
            if state == .done {
                Image(systemName: "checkmark")
                    .font(.system(size: 10, weight: .bold))
                    .foregroundStyle(Theme.moon)
                    .transition(springs.swap)
            } else {
                Text("\(index + 1)")
                    .font(.system(size: 11, weight: .semibold, design: .rounded))
                    .monospacedDigit()
                    .foregroundStyle(state == .current ? Theme.night : index <= reached ? Theme.moon : Theme.moonDim.opacity(0.7))
                    .transition(springs.swap)
            }
        }
        .animation(springs.morph, value: state)
    }

    private enum StepState { case done, current, upcoming }

    private func state(of index: Int) -> StepState {
        if index == current { return .current }
        return index < current ? .done : .upcoming
    }

    private func edges(_ index: Int) -> (top: CGFloat, bottom: CGFloat) {
        let y = CGFloat(index) * pitch
        return (y + inset, y + stop - inset)
    }

    private func place() {
        let target = edges(current)
        withoutAnimation {
            top = target.top
            bottom = target.bottom
        }
    }

    /// The end facing the new stop leads; the far end follows a beat later and gathers in.
    private func flow() {
        let target = edges(current)
        let down = target.top > top
        let springs = PieceSprings(reduceMotion: reduceMotion).flow(forward: down)
        // Slower than a control: the stretch across stops is the point.
        let lead: Animation = reduceMotion ? springs.leading : .spring(duration: 0.3, bounce: 0.1)
        let follow: Animation = reduceMotion ? springs.trailing : .spring(duration: 0.55, bounce: 0.3).delay(0.06)
        if down {
            withAnimation(lead) { bottom = target.bottom }
            withAnimation(follow) { top = target.top }
        } else {
            withAnimation(lead) { top = target.top }
            withAnimation(follow) { bottom = target.bottom }
        }
    }
}
