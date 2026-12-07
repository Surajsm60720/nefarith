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

struct TalkLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: TalkActivityAttributes.self) { context in
            LockScreenPill(state: context.state, hub: context.attributes.hubName)
                .activityBackgroundTint(Color(red: 0x14 / 255, green: 0x12 / 255, blue: 0x1B / 255).opacity(0.92))
                .activitySystemActionForegroundColor(.white)
        } dynamicIsland: { context in
            let glow = Color(hex: CastLook.glow(context.state.agentId))
            return DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    PhaseMark(phase: context.state.phase, glow: glow)
                        .frame(width: 34, height: 34)
                        .padding(.leading, 4)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    if context.state.phase != "done" {
                        Button(intent: StopTalkingIntent()) {
                            Image(systemName: "stop.fill")
                                .font(.system(size: 14, weight: .semibold))
                                .frame(width: 34, height: 34)
                        }
                        .buttonStyle(.plain)
                        .background(Circle().fill(.white.opacity(0.14)))
                        .accessibilityLabel("Stop")
                    }
                }
                DynamicIslandExpandedRegion(.center) {
                    Text(CastLook.name(context.state.agentId))
                        .font(.system(.subheadline, design: .rounded, weight: .semibold))
                        .foregroundStyle(glow)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    Text(captionText(context.state))
                        .font(.callout)
                        .foregroundStyle(.white.opacity(0.92))
                        .lineLimit(3)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .contentTransition(.opacity)
                }
            } compactLeading: {
                PhaseMark(phase: context.state.phase, glow: glow).frame(width: 22, height: 18)
            } compactTrailing: {
                Text(phaseWord(context.state.phase))
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(glow)
            } minimal: {
                PhaseMark(phase: context.state.phase, glow: glow).frame(width: 18, height: 16)
            }
            .keylineTint(glow)
        }
    }
}

private struct LockScreenPill: View {
    let state: TalkActivityAttributes.ContentState
    let hub: String

    var body: some View {
        let glow = Color(hex: CastLook.glow(state.agentId))
        HStack(alignment: .center, spacing: 14) {
            PhaseMark(phase: state.phase, glow: glow).frame(width: 40, height: 36)
            VStack(alignment: .leading, spacing: 3) {
                Text("\(CastLook.name(state.agentId)) · \(phaseWord(state.phase))")
                    .font(.system(.subheadline, design: .rounded, weight: .semibold))
                    .foregroundStyle(glow)
                Text(captionText(state))
                    .font(.callout)
                    .foregroundStyle(.white.opacity(0.92))
                    .lineLimit(2)
            }
            Spacer(minLength: 0)
            if state.phase != "done" {
                Button(intent: StopTalkingIntent()) {
                    Image(systemName: "stop.fill").font(.system(size: 13, weight: .semibold)).frame(width: 32, height: 32)
                }
                .buttonStyle(.plain)
                .background(Circle().fill(.white.opacity(0.14)))
                .accessibilityLabel("Stop")
            }
        }
        .padding(16)
    }
}

/// The presence mark as a still glyph per state (DESIGN-SYSTEM: ribbons listening, lights
/// thinking, bars speaking), in her colour. Live Activities can't run a continuous animation.
private struct PhaseMark: View {
    let phase: String
    let glow: Color

    var body: some View {
        Canvas { context, size in
            let w = size.width, h = size.height
            switch phase {
            case "listening":
                for (i, amp) in [0.55, 0.9, 0.65].enumerated() {
                    var path = Path()
                    let y = h * (0.3 + 0.2 * Double(i))
                    path.move(to: CGPoint(x: 0, y: y))
                    path.addCurve(to: CGPoint(x: w, y: y), control1: CGPoint(x: w * 0.33, y: y - h * 0.28 * amp), control2: CGPoint(x: w * 0.66, y: y + h * 0.28 * amp))
                    context.stroke(path, with: .color(glow.opacity(1 - Double(i) * 0.25)), lineWidth: max(1.5, h * 0.09))
                }
            case "thinking", "sending":
                let points: [(Double, Double)] = [(0.2, 0.35), (0.45, 0.2), (0.75, 0.4), (0.3, 0.7), (0.6, 0.65), (0.85, 0.8)]
                for (i, p) in points.enumerated() {
                    let r = h * (i % 2 == 0 ? 0.11 : 0.08)
                    context.fill(Path(ellipseIn: CGRect(x: w * p.0 - r, y: h * p.1 - r, width: r * 2, height: r * 2)), with: .color(glow.opacity(i % 2 == 0 ? 1 : 0.6)))
                }
            case "speaking":
                let heights = [0.45, 0.75, 1.0, 0.7, 0.4]
                let bar = w / 9
                for (i, height) in heights.enumerated() {
                    let bh = h * height
                    let rect = CGRect(x: bar * (Double(i) * 2), y: (h - bh) / 2, width: bar, height: bh)
                    context.fill(Path(roundedRect: rect, cornerRadius: bar / 2), with: .color(glow))
                }
            case "trouble":
                var path = Path()
                path.move(to: CGPoint(x: w * 0.3, y: h * 0.3))
                path.addLine(to: CGPoint(x: w * 0.7, y: h * 0.7))
                path.move(to: CGPoint(x: w * 0.7, y: h * 0.3))
                path.addLine(to: CGPoint(x: w * 0.3, y: h * 0.7))
                context.stroke(path, with: .color(.orange), style: StrokeStyle(lineWidth: max(2, h * 0.1), lineCap: .round))
            default:
                var path = Path()
                path.move(to: CGPoint(x: 0, y: h / 2))
                path.addLine(to: CGPoint(x: w, y: h / 2))
                context.stroke(path, with: .color(glow.opacity(0.8)), style: StrokeStyle(lineWidth: max(1.5, h * 0.09), lineCap: .round))
            }
        }
        .accessibilityLabel(phaseWord(phase))
    }
}

private func phaseWord(_ phase: String) -> String {
    switch phase {
    case "listening": "Listening"
    case "thinking", "sending": "Thinking"
    case "speaking": "Speaking"
    case "trouble": "Stopped"
    default: "Done"
    }
}

private func captionText(_ state: TalkActivityAttributes.ContentState) -> String {
    state.caption.isEmpty ? phaseWord(state.phase) : state.caption
}

private extension Color {
    init(hex: UInt32) {
        self.init(red: Double((hex >> 16) & 0xFF) / 255, green: Double((hex >> 8) & 0xFF) / 255, blue: Double(hex & 0xFF) / 255)
    }
}
