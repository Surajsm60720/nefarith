// Adapted from SwiftPieces "voice-recorder" (https://swiftpieces.com/docs/components/media/voice-recorder), MIT + Commons Clause; see LICENSE-SwiftPieces.txt in this folder.

import SwiftUI

/// The big Talk control: click to talk hands-free (she sends when you stop), or press and hold to
/// talk and let go to send. While she listens the capsule fills with her colour, the elapsed time
/// counts up and your voice scrolls past as bars; while she thinks or talks, a click stops her or
/// cuts in, the same as the talk shortcut.
///
/// The Mac version keeps the piece's hold beat (a quick click never counts as a hold) and its live
/// bars, and drops recording, the slide-to-cancel bin and the lock lane: the app's talk session owns
/// the audio, and Escape already cancels.
struct TalkButton: View {
    let companion: Companion
    let phase: PresencePhase
    let level: Double
    /// "⌥Space", or nil when the talk shortcut is off.
    var shortcut: String?
    /// The talk shortcut's action: start, send, stop or cut in, depending on the phase.
    let onTalk: () -> Void

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var pressed = false
    @State private var holdTask: Task<Void, Never>?
    /// The current press started a talk after the hold beat, so letting go sends it.
    @State private var holding = false
    @State private var listeningSince = Date()
    /// Recent mic levels, oldest first; filled from the 15 Hz level the talk session publishes.
    @State private var levels: [Double] = Array(repeating: 0, count: Self.barCount)

    private static let barCount = 16
    /// How long a press must last to count as hold-to-talk.
    private static let holdBeat: Duration = .milliseconds(320)

    var body: some View {
        let active = phase != .idle
        HStack(spacing: 10) {
            // At rest the mic sits on a disc of her colour; while she's with you the colour floods
            // the whole capsule and the disc melts into it.
            Image(systemName: icon)
                .font(.system(size: 15, weight: .semibold))
                .foregroundStyle(Theme.night)
                .contentTransition(.symbolEffect(.replace))
                .frame(width: 34, height: 34)
                .background(companion.glow.opacity(active ? 0 : 1), in: .circle)
            VStack(alignment: .leading, spacing: 1) {
                MorphText(text: title)
                    .font(.system(.body, design: .rounded).weight(.semibold))
                Text(hint)
                    .font(.caption)
                    .lineLimit(1)
                    .fixedSize()
                    .opacity(0.72)
                    .contentTransition(.opacity)
            }
            Spacer(minLength: 4)
            trailing
        }
        .foregroundStyle(active ? Theme.night : .primary)
        .padding(.leading, 10)
        .padding(.trailing, 16)
        .frame(height: 54)
        .frame(maxWidth: .infinity)
        .contentShape(.capsule)
        .glassSurface(.capsule, tint: active ? companion.glow : nil, interactive: true, pressed: pressed)
        .animation(reduceMotion ? .easeOut(duration: 0.2) : .spring(duration: 0.4, bounce: 0.2), value: phase)
        .gesture(press)
        .onChange(of: phase) { old, new in
            if new == .listening, old != .listening {
                listeningSince = .now
                levels = Array(repeating: 0, count: Self.barCount)
            }
        }
        .onChange(of: level) { _, value in
            guard phase == .listening else { return }
            levels.removeFirst()
            levels.append(value)
        }
        .onDisappear { holdTask?.cancel() }
        .accessibilityElement(children: .ignore)
        .accessibilityAddTraits(.isButton)
        .accessibilityLabel(title)
        .accessibilityHint(hint)
        .accessibilityAction { onTalk() }
    }

    @ViewBuilder private var trailing: some View {
        switch phase {
        case .listening:
            HStack(spacing: 8) {
                bars
                Text(timerInterval: listeningSince...Date.distantFuture, countsDown: false)
                    .font(.caption.monospacedDigit().weight(.semibold))
                    .frame(minWidth: 30, alignment: .trailing)
            }
            .transition(.opacity.combined(with: .scale(scale: 0.9, anchor: .trailing)))
        case .idle:
            if let shortcut {
                Text(shortcut)
                    .font(.callout.weight(.medium))
                    .foregroundStyle(.secondary)
                    .transition(.opacity)
            }
        case .thinking, .speaking:
            EmptyView()
        }
    }

    /// Your voice as bars scrolling toward the leading edge, newest on the right.
    private var bars: some View {
        HStack(alignment: .center, spacing: 2) {
            ForEach(levels.indices, id: \.self) { i in
                Capsule()
                    .frame(width: 2, height: 3 + 17 * min(1, levels[i]))
                    .opacity(0.35 + 0.65 * Double(i) / Double(Self.barCount))
            }
        }
        .frame(height: 20)
        .animation(reduceMotion ? nil : .linear(duration: 1.0 / 15), value: levels)
    }

    /// A press that lasts past the hold beat starts a talk and letting go sends it; anything shorter
    /// is a click, which does whatever the talk shortcut would.
    private var press: some Gesture {
        DragGesture(minimumDistance: 0)
            .onChanged { _ in
                guard !pressed else { return }
                pressed = true
                holding = false
                guard phase == .idle else { return }
                holdTask = Task { @MainActor in
                    try? await Task.sleep(for: Self.holdBeat)
                    guard !Task.isCancelled, pressed else { return }
                    holding = true
                    onTalk()
                }
            }
            .onEnded { _ in
                pressed = false
                holdTask?.cancel()
                holdTask = nil
                if holding {
                    holding = false
                    if phase == .listening { onTalk() }
                } else {
                    onTalk()
                }
            }
    }

    private var icon: String {
        switch phase {
        case .idle: "mic.fill"
        case .listening: "waveform"
        case .thinking: "stop.fill"
        case .speaking: "hand.raised.fill"
        }
    }

    private var title: String {
        switch phase {
        case .idle: "Talk to \(companion.shortName)"
        case .listening: holding ? "Let go to send" : "Listening"
        case .thinking: "Thinking"
        case .speaking: "\(companion.shortName) is talking"
        }
    }

    private var hint: String {
        switch phase {
        case .idle: "Click, or hold to talk"
        case .listening: holding ? "She's listening" : "Click to send"
        case .thinking: "Click to stop"
        case .speaking: "Click to cut in"
        }
    }
}
