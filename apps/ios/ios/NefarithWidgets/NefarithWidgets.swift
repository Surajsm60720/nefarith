import ActivityKit
import AppIntents
import SwiftUI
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

/// Final 2 Live Activity and Dynamic Island: her mark, what you're saying as you say it, a timer
/// and Stop, over the three-ribbon wave (R1-A) drawn from the mic levels the app pushes about once
/// a second while listening. One `RibbonWave` in all three places, scaled.
struct TalkLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: TalkActivityAttributes.self) { context in
            LockScreenCard(state: context.state)
                .activityBackgroundTint(Color(red: 24 / 255, green: 23 / 255, blue: 30 / 255).opacity(0.74))
                .activitySystemActionForegroundColor(.white)
        } dynamicIsland: { context in
            let state = context.state
            let glow = Color(hex: CastLook.glow(state.agentId))
            return DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    HerMark(agentId: state.agentId)
                        .frame(width: 44, height: 44)
                        .padding(.leading, 4)
                }
                DynamicIslandExpandedRegion(.center) {
                    VStack(alignment: .leading, spacing: 1) {
                        Text(CastLook.name(state.agentId))
                            .font(.system(size: 15, weight: .semibold))
                        Text(headline(state, withName: false))
                            .font(.system(size: 15))
                            .foregroundStyle(.white.opacity(0.6))
                            .lineLimit(1)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    RibbonWave(state: state, glow: glow, cycles: [1, 2, 1])
                        .frame(width: 92, height: 34)
                        .padding(.trailing, 4)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    VStack(alignment: .leading, spacing: 8) {
                        Words(state: state)
                            .font(.system(size: 17))
                            .lineLimit(2)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        HStack {
                            ListenTimer(state: state)
                            Spacer(minLength: 0)
                            if state.phase != "done" && state.phase != "trouble" { StopButton(size: 36) }
                        }
                    }
                    .padding(.horizontal, 4)
                }
            } compactLeading: {
                HerMark(agentId: state.agentId).frame(width: 24, height: 24)
            } compactTrailing: {
                // A press that couldn't get the mic ("Mic busy"): said here, not by opening the app.
                if state.phase == "trouble" {
                    Image(systemName: "mic.slash.fill")
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundStyle(.white.opacity(0.8))
                        .frame(width: 40, height: 20)
                        .accessibilityLabel(state.caption.isEmpty ? "Stopped" : state.caption)
                } else {
                    RibbonWave(state: state, glow: glow, cycles: [1, 2, 1]).frame(width: 40, height: 20)
                }
            } minimal: {
                HerMark(agentId: state.agentId).frame(width: 22, height: 22)
            }
            .keylineTint(glow)
        }
    }
}

private struct LockScreenCard: View {
    let state: TalkActivityAttributes.ContentState

    var body: some View {
        let glow = Color(hex: CastLook.glow(state.agentId))
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .center, spacing: 12) {
                HerMark(agentId: state.agentId).frame(width: 40, height: 40)
                VStack(alignment: .leading, spacing: 1) {
                    Text(headline(state, withName: true))
                        .font(.system(size: 15, weight: .semibold))
                        .lineLimit(1)
                    ListenTimer(state: state)
                }
                Spacer(minLength: 0)
                if state.phase != "done" && state.phase != "trouble" { StopButton(size: 44) }
            }
            Words(state: state)
                .font(.system(size: 17))
                .lineLimit(2)
                .padding(.top, 10)
                .padding(.horizontal, 2)
                .frame(maxWidth: .infinity, alignment: .leading)
            RibbonWave(state: state, glow: glow, cycles: [2, 3, 1])
                .frame(height: 30)
                .padding(.top, 6)
        }
        .foregroundStyle(.white)
        .padding(.horizontal, 14)
        .padding(.top, 14)
        .padding(.bottom, 10)
    }
}

/// Her mark: a disc lit in her colour, as the app's screens draw it until faces exist. Face
/// stills from her model can't ship in the app (the model licences).
private struct HerMark: View {
    let agentId: String

    var body: some View {
        let glow = Color(hex: CastLook.glow(agentId))
        GeometryReader { proxy in
            let side = min(proxy.size.width, proxy.size.height)
            ZStack {
                Circle().fill(LinearGradient(colors: [glow.mix(with: .white, by: 0.25), glow], startPoint: .top, endPoint: .bottom))
                Circle().strokeBorder(.white.opacity(0.25), lineWidth: 0.5)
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

/// "Nefarith is listening", "Checking your calendar", "Nefarith is speaking"…
private func headline(_ state: TalkActivityAttributes.ContentState, withName: Bool) -> String {
    let name = CastLook.name(state.agentId)
    switch state.phase {
    case "listening": return withName ? "\(name) is listening" : "Listening"
    case "thinking", "sending":
        if !state.status.isEmpty { return state.status }
        return withName ? "\(name) is thinking" : "Thinking"
    case "speaking": return withName ? "\(name) is speaking" : "Speaking"
    case "trouble": return "Stopped"
    default: return withName ? name : "Done"
    }
}

private extension Color {
    init(hex: UInt32) {
        self.init(red: Double((hex >> 16) & 0xFF) / 255, green: Double((hex >> 8) & 0xFF) / 255, blue: Double(hex & 0xFF) / 255)
    }
}
