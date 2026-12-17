import ActivityKit
import AppIntents
import SwiftUI
import UIKit
import WidgetKit

/// The phone's version of the Mac's listening pill: a Live Activity in the Dynamic Island and on
/// the Lock Screen while you talk from the Action button, and the Control you put on it.
@main
struct NefarithWidgets: WidgetBundle {
    var body: some Widget {
        TalkLiveActivity()
        TalkControl()
    }
}

// MARK: The Control (Action button, Control Center, Lock Screen)

struct TalkControl: ControlWidget {
    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: "com.nefarith.ios.talk") {
            ControlWidgetButton(action: TalkToNefarithIntent()) {
                Label("Talk to Nefarith", systemImage: "waveform")
            }
        }
        .displayName("Talk to Nefarith")
        .description("Press and hold the Action button to talk. Press again to send.")
    }
}

// MARK: The Live Activity

/// Final 3 Live Activity and Dynamic Island. While you talk (Final 2): her mark, what you're
/// saying as you say it, a timer and Stop, over the three-ribbon wave (R1-A) drawn from the mic
/// levels the app pushes about once a second. Once you stop, a plain turn stays quiet: Thinking
/// under her name with what you said, then her reply. Only a turn that uses a connector shows her
/// steps (Thinking → the connector step the hub named → Replying) with her reply over them.
///
/// Her face is the small copy the app keeps in the App Group (`IslandFace`, `IslandFaces` in the
/// app), on her colour disc; the disc alone until there is one.
///
/// Sizes. Apple caps the Lock Screen and the expanded island at 160 pt high (taller is cut off).
/// The expanded island's top row is `.leading` (her face 36 × 36, her name over her status:
/// "Listening", "Thinking", "Working", "Replying") beside the camera, and `.trailing` (the listen
/// timer and wave, or Stop once she's working). `.center` is left empty: it sits under the camera,
/// which pushed her name below her face. Measured on the iPhone 17 simulator, `.leading` is about
/// 102 pt wide (the same on the iPhone 18 Pro), so the two lines are single, shrink to 80 %,
/// then truncate. Everything else is in `.bottom`: what you're saying (or
/// said, while she works), her reply (two lines), and her steps, each with explicit line limits.
/// Fonts are fixed point sizes, so Dynamic Type doesn't move the budget. Measured heights of the
/// whole expanded island: listening and working ≈ 127 pt, replying ≈ 147 pt.
struct TalkLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: TalkActivityAttributes.self) { context in
            LockScreenCard(state: context.state)
                .activityBackgroundTint(Color(red: 24 / 255, green: 23 / 255, blue: 30 / 255).opacity(0.74))
                .activitySystemActionForegroundColor(.white)
        } dynamicIsland: { context in
            let state = context.state
            let glow = Color(hex: CastLook.glow(state.agentId))
            let steps = TalkSteps.of(phase: state.phase, status: state.status)
            return DynamicIsland {
                // Her face, name and status together in the top row, left of the camera; only
                // fixed-size things on the right of it. Nothing in `.center`, which sits under
                // the camera and pushed her name below her face.
                DynamicIslandExpandedRegion(.leading, priority: 1) {
                    IslandHeader(state: state)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    // Stop sits beside the camera once she's working, so the bottom has room
                    // for her steps and her reply.
                    if steps != nil {
                        StopButton(size: 36).frame(width: 44, height: 44)
                    } else {
                        // The listen timer rides here, beside the wave: the row left of the camera
                        // has room for "Listening" under her name but not the timer too.
                        HStack(spacing: 6) {
                            if state.phase == "listening", let since = state.since {
                                Text(timerInterval: since...since.addingTimeInterval(15 * 60), countsDown: false)
                                    .font(.system(size: 13))
                                    .monospacedDigit()
                                    .foregroundStyle(.white.opacity(0.6))
                                    .multilineTextAlignment(.trailing)
                                    .frame(width: 36, alignment: .trailing)
                            }
                            RibbonWave(state: state, glow: glow, cycles: [1, 2, 1])
                                .frame(width: 56, height: 28)
                        }
                        .frame(height: 44)
                    }
                }
                DynamicIslandExpandedRegion(.bottom) {
                    Group {
                        if let steps {
                            VStack(alignment: .leading, spacing: 6) {
                                if state.phase == "speaking" {
                                    Words(state: state)
                                        .font(.system(size: 15))
                                        .lineLimit(2)
                                        // The island sizes the bottom by its ideal height; without
                                        // this her line stops at one line though two fit.
                                        .fixedSize(horizontal: false, vertical: true)
                                        .frame(maxWidth: .infinity, alignment: .leading)
                                } else if !state.caption.isEmpty {
                                    // What you said, while she works on it.
                                    Text(state.caption)
                                        .font(.system(size: 15))
                                        .foregroundStyle(.white.opacity(0.6))
                                        .lineLimit(1)
                                        .frame(maxWidth: .infinity, alignment: .leading)
                                }
                                StepLine(steps: steps, glow: glow)
                            }
                        } else {
                            HStack(alignment: .center, spacing: 10) {
                                Words(state: state)
                                    .font(.system(size: 17))
                                    .lineLimit(2)
                                    // As with the steps: without it her reply stops at one line.
                                    .fixedSize(horizontal: false, vertical: true)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                if isActive(state) { StopButton(size: 36) }
                            }
                        }
                    }
                    .padding(.horizontal, 4)
                    .padding(.top, 4)
                }
            } compactLeading: {
                HerMark(agentId: state.agentId).frame(width: 24, height: 24)
            } compactTrailing: {
                CompactTrailing(state: state, steps: steps, glow: glow)
            } minimal: {
                HerMark(agentId: state.agentId).frame(width: 22, height: 22)
            }
            .keylineTint(glow)
        }
    }
}

private func isActive(_ state: TalkActivityAttributes.ContentState) -> Bool {
    state.phase != "done" && state.phase != "trouble"
}

/// The expanded island's top row, left of the camera: her face, and beside it her name over her
/// status. Measured on the iPhone 17 simulator, the leading region beside the camera is about
/// 102 pt wide (the camera housing is ~125 pt), so the face is 36 pt and both lines are single,
/// shrink a little, then truncate.
private struct IslandHeader: View {
    let state: TalkActivityAttributes.ContentState

    var body: some View {
        HStack(alignment: .center, spacing: 6) {
            HerMark(agentId: state.agentId)
                .frame(width: 36, height: 36)
            VStack(alignment: .leading, spacing: 0) {
                Text(CastLook.name(state.agentId))
                    .font(.system(size: 15, weight: .semibold))
                    .lineLimit(1)
                IslandSubtitle(state: state)
                    .font(.system(size: 13))
                    .foregroundStyle(.white.opacity(0.6))
                    .lineLimit(1)
            }
            // "Amethyst" is the widest name: about 64 pt at 15 pt semibold, a little over what's
            // left beside a 36-pt face on iPhone 17, so the names may shrink a touch first.
            .minimumScaleFactor(0.8)
            .layoutPriority(1)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    }
}

/// The island's second line: "Listening", "Thinking", "Working", "Replying" (the listen timer
/// is on the right, by the wave).
private struct IslandSubtitle: View {
    let state: TalkActivityAttributes.ContentState

    var body: some View {
        Text(headline(state, withName: false))
    }
}

/// Compact trailing: the wave while listening, thinking and speaking (Final 2), her steps as dots
/// while a connector step runs, a slashed mic when a press couldn't get the mic. Nothing where the island is limited in
/// width (iOS 27, landscape): the system then hides this side and her mark fits the 28-pt circle.
private struct CompactTrailing: View {
    let state: TalkActivityAttributes.ContentState
    let steps: [TalkStep]?
    let glow: Color

    var body: some View {
        if #available(iOS 27.0, *) {
            LimitedWidthGate { content }
        } else {
            content
        }
    }

    @ViewBuilder private var content: some View {
        if state.phase == "trouble" {
            // A press that couldn't get the mic ("Mic busy"): said here, not by opening the app.
            Image(systemName: "mic.slash.fill")
                .font(.system(size: 14, weight: .semibold))
                .foregroundStyle(.white.opacity(0.8))
                .frame(width: 40, height: 20)
                .accessibilityLabel(state.caption.isEmpty ? "Stopped" : state.caption)
        } else if let steps, state.phase != "speaking" {
            StepDots(steps: steps, glow: glow).frame(width: 40, height: 20)
        } else {
            RibbonWave(state: state, glow: glow, cycles: [1, 2, 1]).frame(width: 40, height: 20)
        }
    }
}

@available(iOS 27.0, *)
private struct LimitedWidthGate<Content: View>: View {
    @Environment(\.isDynamicIslandLimitedInWidth) private var limited
    @ViewBuilder let content: Content

    var body: some View {
        if !limited { content }
    }
}

private struct LockScreenCard: View {
    let state: TalkActivityAttributes.ContentState

    var body: some View {
        let glow = Color(hex: CastLook.glow(state.agentId))
        let steps = TalkSteps.of(phase: state.phase, status: state.status)
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .center, spacing: 12) {
                HerMark(agentId: state.agentId).frame(width: 40, height: 40)
                VStack(alignment: .leading, spacing: 1) {
                    Text(headline(state, withName: true))
                        .font(.system(size: 15, weight: .semibold))
                        .lineLimit(1)
                    if steps == nil {
                        ListenTimer(state: state)
                    } else if state.phase != "speaking", !state.caption.isEmpty {
                        // What you said, while she works on it.
                        Text(state.caption)
                            .font(.system(size: 15))
                            .foregroundStyle(.white.opacity(0.6))
                            .lineLimit(1)
                    }
                }
                Spacer(minLength: 0)
                if isActive(state) { StopButton(size: 44) }
            }
            .frame(height: 44)
            if let steps {
                if state.phase == "speaking" {
                    Words(state: state)
                        .font(.system(size: 17))
                        .lineLimit(2)
                        .padding(.top, 8)
                        .padding(.horizontal, 2)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                StepLine(steps: steps, glow: glow)
                    .padding(.top, state.phase == "speaking" ? 8 : 12)
                    .padding(.horizontal, 2)
            } else {
                Words(state: state)
                    .font(.system(size: 17))
                    .lineLimit(2)
                    .padding(.top, 8)
                    .padding(.horizontal, 2)
                    .frame(maxWidth: .infinity, alignment: .leading)
                RibbonWave(state: state, glow: glow, cycles: [2, 3, 1])
                    .frame(height: 24)
                    .padding(.top, 6)
            }
        }
        .foregroundStyle(.white)
        .padding(.horizontal, 14)
        .padding(.top, 14)
        .padding(.bottom, 10)
    }
}

// MARK: Her steps

/// Thinking → Checking your calendar → Replying: done ones ticked, the current one bold in her
/// glow, upcoming greyed. One line, always: when the whole line doesn't fit the width, done steps
/// drop to their tick, then upcoming ones to their ring, and the current label truncates last.
private struct StepLine: View {
    let steps: [TalkStep]
    let glow: Color

    private enum Detail { case full, doneAsTicks, currentOnly }

    var body: some View {
        ViewThatFits(in: .horizontal) {
            row(.full)
            row(.doneAsTicks)
            row(.currentOnly)
        }
        .font(.system(size: 13))
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(TalkSteps.spoken(steps))
    }

    private func row(_ detail: Detail) -> some View {
        HStack(spacing: 6) {
            ForEach(Array(steps.enumerated()), id: \.offset) { index, step in
                if index > 0 {
                    Capsule()
                        .fill(.white.opacity(0.22))
                        .frame(width: detail == .currentOnly ? 6 : 10, height: 1)
                }
                let labelled = switch detail {
                case .full: true
                case .doneAsTicks: step.mark != .done
                case .currentOnly: step.mark == .current
                }
                StepChip(step: step, glow: glow, labelled: labelled, shrinks: detail == .currentOnly)
            }
        }
    }
}

private struct StepChip: View {
    let step: TalkStep
    let glow: Color
    let labelled: Bool
    /// Only the last fallback lets the current label truncate; the others keep their ideal width
    /// so ViewThatFits can tell when they don't fit.
    let shrinks: Bool

    var body: some View {
        HStack(spacing: 4) {
            Group {
                switch step.mark {
                case .done:
                    Image(systemName: "checkmark.circle.fill")
                        .font(.system(size: 12))
                        .foregroundStyle(.white.opacity(0.55))
                case .current:
                    Circle().fill(glow).frame(width: 7, height: 7)
                case .upcoming:
                    Circle().strokeBorder(.white.opacity(0.35), lineWidth: 1).frame(width: 9, height: 9)
                }
            }
            .frame(width: 13, height: 13)
            if labelled {
                Text(step.label)
                    .fontWeight(step.mark == .current ? .semibold : .regular)
                    .foregroundStyle(step.mark == .current ? glow : .white.opacity(step.mark == .done ? 0.6 : 0.38))
                    .lineLimit(1)
                    .truncationMode(.tail)
                    .fixedSize(horizontal: !shrinks, vertical: false)
            }
        }
        .layoutPriority(step.mark == .current ? 1 : 0)
        .fixedSize(horizontal: !(shrinks && step.mark == .current), vertical: false)
    }
}

/// The steps as dots, for the compact island: done dim, current bright and larger, upcoming grey.
private struct StepDots: View {
    let steps: [TalkStep]
    let glow: Color

    var body: some View {
        HStack(spacing: 4) {
            ForEach(Array(steps.enumerated()), id: \.offset) { _, step in
                let current = step.mark == .current
                Circle()
                    .fill(current ? glow : step.mark == .done ? glow.opacity(0.45) : .white.opacity(0.25))
                    .frame(width: current ? 7 : 5, height: current ? 7 : 5)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(TalkSteps.spoken(steps))
    }
}

// MARK: Pieces

/// Her face on a disc lit in her colour, as the app's lists draw it (`Face` in ui.tsx). The face
/// is the small copy the app keeps in the App Group (`IslandFace`); until it has one (or in a
/// build signed without the group) the disc alone, her colour mark.
private struct HerMark: View {
    let agentId: String

    var body: some View {
        let glow = Color(hex: CastLook.glow(agentId))
        let face = IslandFace.url(for: agentId).flatMap { UIImage(contentsOfFile: $0.path) }
        GeometryReader { proxy in
            let side = min(proxy.size.width, proxy.size.height)
            ZStack {
                Circle().fill(LinearGradient(
                    stops: [.init(color: glow.mix(with: .white, by: 0.45), location: 0),
                            .init(color: glow, location: 0.55),
                            .init(color: glow.mix(with: .black, by: 0.35), location: 1)],
                    startPoint: UnitPoint(x: 0.25, y: 0), endPoint: UnitPoint(x: 0.75, y: 1)))
                if let face {
                    Image(uiImage: face)
                        .resizable()
                        .interpolation(.high)
                        .scaledToFill()
                        .frame(width: side, height: side)
                        .clipShape(Circle())
                }
                Circle().strokeBorder(.white.opacity(0.2), lineWidth: 0.5)
            }
            .frame(width: side, height: side)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .accessibilityHidden(true)
    }
}

/// What you're saying (the newest words dimmer, still settling), what she's saying, or a notice.
private struct Words: View {
    let state: TalkActivityAttributes.ContentState

    var body: some View {
        let text = state.caption
        if text.isEmpty {
            Text(state.phase == "listening" ? "Say something…" : headline(state, withName: false))
                .foregroundStyle(.white.opacity(0.5))
        } else if state.phase == "listening" {
            let words = text.split(separator: " ", omittingEmptySubsequences: true)
            if words.count > 3 {
                let settling = Text(words.suffix(2).joined(separator: " ")).foregroundStyle(.white.opacity(0.5))
                Text("\(words.dropLast(2).joined(separator: " ")) \(settling)")
            } else {
                Text(text)
            }
        } else if state.phase == "thinking" || state.phase == "sending" {
            // What you said, quieter, while she gets ready to answer.
            Text(text).foregroundStyle(.white.opacity(0.6))
        } else {
            Text(text).foregroundStyle(.white.opacity(0.92))
        }
    }
}

/// How long this listen has run; nothing once she's answering.
private struct ListenTimer: View {
    let state: TalkActivityAttributes.ContentState

    var body: some View {
        Group {
            if let since = state.since, state.phase == "listening" {
                Text(timerInterval: since...since.addingTimeInterval(15 * 60), countsDown: false)
                    .monospacedDigit()
            } else {
                Text(" ")
            }
        }
        .font(.system(size: 15))
        .foregroundStyle(.white.opacity(0.6))
    }
}

private struct StopButton: View {
    let size: CGFloat

    var body: some View {
        Button(intent: StopTalkingIntent()) {
            Image(systemName: "stop.fill")
                .font(.system(size: 14, weight: .semibold))
                .frame(width: size, height: size)
        }
        .buttonStyle(.plain)
        .background(Circle().fill(.white.opacity(0.16)))
        .accessibilityLabel("Stop")
    }
}

// MARK: The ribbon wave

/// Three ribbons (R1-A): sines of different lengths, the front one brightest, rising where your
/// voice was loud. While listening the pushed levels shape them along their length; while she
/// thinks they lie low, while she speaks they hold a gentle swell, and when done they rest flat.
private struct RibbonWave: View {
    let state: TalkActivityAttributes.ContentState
    let glow: Color
    /// Waves across each ribbon, front to back.
    let cycles: [Double]

    var body: some View {
        let levels = WaveLevels(shaping(state))
        // Moves each push, so the ribbons drift as well as rise.
        let phase = state.levels.reduce(0, +) * 2.3
        ZStack {
            RibbonShape(levels: levels, share: 0.36, cycles: cycles[0], phase: phase)
                .stroke(glow, style: StrokeStyle(lineWidth: 2.2, lineCap: .round))
            RibbonShape(levels: levels, share: 0.24, cycles: cycles[1], phase: phase * 0.7 + 1.3)
                .stroke(glow.opacity(0.55), style: StrokeStyle(lineWidth: 1.5, lineCap: .round))
            RibbonShape(levels: levels, share: 0.16, cycles: cycles[2], phase: phase * 1.3 + 2.1)
                .stroke(glow.opacity(0.35), style: StrokeStyle(lineWidth: 1.2, lineCap: .round))
        }
        .mask(LinearGradient(stops: [.init(color: .clear, location: 0), .init(color: .black, location: 0.18),
                                     .init(color: .black, location: 0.82), .init(color: .clear, location: 1)],
                             startPoint: .leading, endPoint: .trailing))
        .animation(.easeInOut(duration: 1), value: levels)
        .accessibilityHidden(true)
    }

    private func shaping(_ state: TalkActivityAttributes.ContentState) -> [Double] {
        switch state.phase {
        case "listening": state.levels.isEmpty ? [0.15] : state.levels.map { min(1, $0 * 1.6) }
        case "thinking", "sending": [0.12]
        case "speaking": [0.45, 0.6, 0.5, 0.65, 0.45]
        default: [0]
        }
    }
}

/// One ribbon: a sine across the width whose height follows the levels along it.
private struct RibbonShape: Shape {
    var levels: WaveLevels
    let share: Double
    let cycles: Double
    var phase: Double

    var animatableData: AnimatablePair<WaveLevels, Double> {
        get { AnimatablePair(levels, phase) }
        set { levels = newValue.first; phase = newValue.second }
    }

    func path(in rect: CGRect) -> Path {
        var path = Path()
        let steps = max(16, Int(rect.width / 3))
        let mid = rect.midY
        for s in 0...steps {
            let u = Double(s) / Double(steps)
            let energy = 0.14 + 0.86 * levels.at(u)
            let y = mid + rect.height * share * energy * sin(u * cycles * 2 * .pi + phase)
            let point = CGPoint(x: rect.minX + rect.width * u, y: y)
            if s == 0 { path.move(to: point) } else { path.addLine(to: point) }
        }
        return path
    }
}

/// The pushed levels as a fixed-length vector SwiftUI can interpolate between updates.
private struct WaveLevels: VectorArithmetic {
    static let count = 16
    var values: [Double]

    init(_ source: [Double]) {
        // Stretch whatever came (1...16 values) over 16 slots.
        let input = source.isEmpty ? [0] : source
        values = (0..<Self.count).map { i in
            let x = Double(i) / Double(Self.count - 1) * Double(input.count - 1)
            let lo = Int(x.rounded(.down)), hi = min(input.count - 1, lo + 1)
            return input[lo] + (input[hi] - input[lo]) * (x - Double(lo))
        }
    }

    private init(values: [Double]) { self.values = values }

    /// Smoothly between slots, at `u` in 0...1.
    func at(_ u: Double) -> Double {
        let x = min(1, max(0, u)) * Double(Self.count - 1)
        let lo = Int(x.rounded(.down)), hi = min(Self.count - 1, lo + 1)
        let f = x - Double(lo)
        let eased = f * f * (3 - 2 * f)
        return values[lo] + (values[hi] - values[lo]) * eased
    }

    static var zero: WaveLevels { WaveLevels(values: Array(repeating: 0, count: count)) }
    static func + (a: WaveLevels, b: WaveLevels) -> WaveLevels { WaveLevels(values: zip(a.values, b.values).map(+)) }
    static func - (a: WaveLevels, b: WaveLevels) -> WaveLevels { WaveLevels(values: zip(a.values, b.values).map(-)) }
    mutating func scale(by rhs: Double) { values = values.map { $0 * rhs } }
    var magnitudeSquared: Double { values.reduce(0) { $0 + $1 * $1 } }
}

/// "Nefarith is listening", "Nefarith is working", "Replying"…
private func headline(_ state: TalkActivityAttributes.ContentState, withName: Bool) -> String {
    let name = CastLook.name(state.agentId)
    switch state.phase {
    case "listening": return withName ? "\(name) is listening" : "Listening"
    case "thinking", "sending":
        if !state.status.isEmpty { return withName ? "\(name) is working" : "Working" }
        return withName ? "\(name) is thinking" : "Thinking"
    case "speaking": return withName ? "\(name) is replying" : "Replying"
    case "trouble": return "Stopped"
    default: return withName ? name : "Done"
    }
}

private extension Color {
    init(hex: UInt32) {
        self.init(red: Double((hex >> 16) & 0xFF) / 255, green: Double((hex >> 8) & 0xFF) / 255, blue: Double(hex & 0xFF) / 255)
    }
}
