// Adapted from SwiftPieces "liquid-switch" (https://swiftpieces.com/docs/components/controls/liquid-switch), MIT + Commons Clause; see LICENSE-SwiftPieces.txt in this folder.

import SwiftUI

/// A switch whose thumb moves like liquid: the edge facing where it's going leads and the
/// far edge follows, so it stretches across the track and gathers in, while the accent
/// floods the track out of it. Mac-sized (40 × 24), click or drag, Space when focused.
///
/// Use it as a toggle style so `Toggle` keeps its accessibility. Like the switches in
/// System Settings rows, it draws the switch alone: the row carries the visible title, and
/// the toggle's label is what VoiceOver reads.
/// `Toggle("Open at login", isOn: $on).toggleStyle(.flow)`.
struct FlowSwitchStyle: ToggleStyle {
    func makeBody(configuration: Configuration) -> some View {
        FlowSwitch(isOn: configuration.$isOn)
        // VoiceOver gets a plain switch with the toggle's own label.
        .accessibilityRepresentation {
            Toggle(isOn: configuration.$isOn) { configuration.label }
        }
    }
}

extension ToggleStyle where Self == FlowSwitchStyle {
    static var flow: FlowSwitchStyle { FlowSwitchStyle() }
}

struct FlowSwitch: View {
    @Binding var isOn: Bool

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.isEnabled) private var isEnabled
    @Environment(\.controlActiveState) private var activeState
    @State private var lower: CGFloat
    @State private var upper: CGFloat
    @State private var touching = false
    @State private var dragging = false
    @FocusState private var focused: Bool

    private static let width: CGFloat = 40
    private static let height: CGFloat = 24
    private static let inset: CGFloat = 2
    private static var thumb: CGFloat { height - inset * 2 }
    /// How much wider the thumb grows under the pointer, toward the middle.
    private static let swell: CGFloat = 5

    init(isOn: Binding<Bool>) {
        _isOn = isOn
        let rest = Self.rest(isOn.wrappedValue, pressed: false)
        _lower = State(initialValue: rest.lower)
        _upper = State(initialValue: rest.upper)
    }

    var body: some View {
        SpringEdge(value: lower) { lo in
            SpringEdge(value: upper) { up in fill(lo: lo, up: up) }
        }
        .contentShape(.capsule)
        .gesture(drag, including: isEnabled ? .all : .none)
        .focusable(isEnabled, interactions: .activate)
        .focused($focused)
        .focusEffectDisabled()
        .overlay {
            Capsule()
                .strokeBorder(Color.accentColor.opacity(0.5), lineWidth: 3)
                .padding(-3)
                .opacity(focused ? 1 : 0)
        }
        .onKeyPress(.space) {
            flip(to: !isOn)
            return .handled
        }
        .opacity(isEnabled ? 1 : 0.45)
        .onChange(of: isOn) { _, on in
            // A drag owns the thumb until it lets go; the release lands it.
            if !dragging { flow(to: on) }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityValue(isOn ? "On" : "Off")
        .accessibilityAddTraits(.isToggle)
        .accessibilityAction { if isEnabled { flip(to: !isOn) } }
    }

    /// The flood and the thumb for one frame of the flow.
    private func fill(lo: CGFloat, up: CGFloat) -> some View {
        let w = Self.width, h = Self.height, inset = Self.inset, thumb = Self.thumb
        // How far on the thumb is, read from its leading edge so the tint arrives with it.
        let on = min(max((up - inset - thumb) / (w - inset * 2 - thumb), 0), 1)
        let tint = activeState == .inactive ? Color.secondary : Color.accentColor
        return ZStack(alignment: .leading) {
            Capsule().fill(.quaternary)
            Capsule()
                .fill(tint)
                .frame(width: max(up + inset, h))
                .opacity(on)
            Capsule()
                .fill(.white)
                .frame(width: max(up - lo, thumb * 0.6), height: thumb)
                .shadow(color: .black.opacity(0.22), radius: 1.5, y: 1)
                .overlay { Capsule().strokeBorder(.black.opacity(0.06), lineWidth: 0.5) }
                .offset(x: lo)
        }
        .frame(width: w, height: h, alignment: .leading)
        .overlay { Capsule().strokeBorder(.black.opacity(0.08), lineWidth: 0.5) }
    }

    private var drag: some Gesture {
        let w = Self.width, inset = Self.inset, thumb = Self.thumb
        let start = isOn ? w - inset - thumb / 2 : inset + thumb / 2
        return DragGesture(minimumDistance: 0)
            .onChanged { value in
                if !touching {
                    touching = true
                    let pressed = Self.rest(isOn, pressed: true)
                    withAnimation(PieceSprings(reduceMotion: reduceMotion).press) {
                        lower = pressed.lower
                        upper = pressed.upper
                    }
                }
                guard dragging || abs(value.translation.width) > 3 else { return }
                dragging = true
                // Under the pointer, never through an animation, with a little give past either end.
                let low = inset + thumb / 2, high = w - inset - thumb / 2
                var center = start + value.translation.width
                if center < low { center = low + PieceSprings.rubberBand(center - low, limit: 3) }
                if center > high { center = high + PieceSprings.rubberBand(center - high, limit: 3) }
                let half = (thumb + Self.swell) / 2
                withoutAnimation {
                    lower = center - half
                    upper = center + half
                }
            }
            .onEnded { value in
                touching = false
                guard dragging else { return flip(to: !isOn) }
                dragging = false
                let on = start + value.predictedEndTranslation.width > w / 2
                if on == isOn { flow(to: on) } else { flip(to: on) }
            }
    }

    private func flip(to on: Bool) {
        guard on != isOn else { return flow(to: on) }
        isOn = on
    }

    private func flow(to on: Bool) {
        let target = Self.rest(on, pressed: false)
        let springs = PieceSprings(reduceMotion: reduceMotion).flow(forward: target.lower > lower)
        if target.lower > lower {
            withAnimation(springs.leading) { upper = target.upper }
            withAnimation(springs.trailing) { lower = target.lower }
        } else {
            withAnimation(springs.leading) { lower = target.lower }
            withAnimation(springs.trailing) { upper = target.upper }
        }
    }

    /// The thumb's edges at rest, swollen toward the middle while pressed.
    private static func rest(_ on: Bool, pressed: Bool) -> (lower: CGFloat, upper: CGFloat) {
        let grow = pressed ? swell : 0
        return on ? (width - inset - thumb - grow, width - inset) : (inset, inset + thumb + grow)
    }
}
