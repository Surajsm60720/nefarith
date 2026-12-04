import SwiftUI

/// What a companion is doing, as the menu bar, the HUD and the setup tour show it.
enum PresencePhase: String, Codable, Sendable {
    case idle, listening, thinking, speaking
}

/// The presence mark: one shape per state, the same for every companion, in her colour.
/// Resting: a still, flat ribbon. Listening: the ribbon waves with your voice. Thinking: small
/// lights roam. Speaking: bars in a speech rhythm. Drawn in a Canvas so it costs one layer and
/// nothing when idle. `level` is the live mic level (0...1) while listening.
struct ListeningAnimation: View {
    let companion: Companion
    var phase: PresencePhase = .listening
    var level: Double = 0
    /// Draw on a dark surface (the HUD, the night stage) rather than a light one.
    var onDark = true

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        TimelineView(.animation(minimumInterval: 1.0 / 30, paused: reduceMotion || phase == .idle)) { context in
            let t = reduceMotion ? 0.6 : context.date.timeIntervalSinceReferenceDate
            Canvas { gc, size in
                let energy = Self.energy(phase: phase, level: level, t: t)
                let tint = onDark ? companion.glow : companion.accent
                ListeningStyles.draw(companion, in: &gc, size: size, t: t, energy: energy, phase: phase, tint: tint)
            }
        }
        .accessibilityElement()
        .accessibilityLabel(Self.label(companion, phase))
    }

    /// How lively the mark is: the mic while listening, a soft speech rhythm while speaking,
    /// a low hum while thinking.
    static func energy(phase: PresencePhase, level: Double, t: Double) -> Double {
        switch phase {
        case .idle: return 0.08
        case .thinking: return 0.18 + 0.06 * sin(t * 2.2)
        case .speaking:
            let syllables = abs(sin(t * 7.3)) * 0.55 + abs(sin(t * 3.1 + 1.2)) * 0.35
            return 0.25 + 0.6 * syllables
        case .listening: return 0.16 + 0.84 * min(1, max(0, level))
        }
    }

    static func label(_ companion: Companion, _ phase: PresencePhase) -> String {
        switch phase {
        case .idle: "\(companion.shortName) is resting"
        case .listening: "\(companion.shortName) is listening"
        case .thinking: "\(companion.shortName) is thinking"
        case .speaking: "\(companion.shortName) is speaking"
        }
    }
}

/// One piece of the mark: a path, filled or stroked, at an opacity of the tint.
struct MarkShape {
    enum Paint { case fill, stroke(width: CGFloat) }
    let path: Path
    let paint: Paint
    let opacity: Double
}

enum ListeningStyles {
    /// The mark as plain shapes, so SwiftUI (`draw`) and Core Graphics (the menu bar, `MenuBarIcon`)
    /// draw the same thing. The companion only sets the colour; the state picks the shape.
    static func shapes(size: CGSize, t: Double, energy: Double, phase: PresencePhase) -> [MarkShape] {
        switch phase {
        case .idle, .listening: ribbon(size, t, energy)
        case .thinking: fireflies(size, t)
        case .speaking: spark(size, t, energy)
        }
    }

    static func draw(
        _ companion: Companion,
        in gc: inout GraphicsContext,
        size: CGSize,
        t: Double,
        energy: Double,
        phase: PresencePhase,
        tint: Color
    ) {
        for shape in shapes(size: size, t: t, energy: energy, phase: phase) {
            switch shape.paint {
            case .fill:
                gc.fill(shape.path, with: .color(tint.opacity(shape.opacity)))
            case .stroke(let width):
                gc.stroke(shape.path, with: .color(tint.opacity(shape.opacity)), style: StrokeStyle(lineWidth: width, lineCap: .round, lineJoin: .round))
            }
        }
    }

    // Listening (and, still, resting): three silk ribbons, phase-shifted, rising with your voice.
    private static func ribbon(_ size: CGSize, _ t: Double, _ e: Double) -> [MarkShape] {
        let mid = size.height / 2
        let amp = size.height * (0.08 + 0.32 * e)
        let speed = 2.0
        let steps = size.width > 40 ? 48 : 20
        return (0..<3).map { k in
            var path = Path()
            let offset = Double(k) * 0.9
            for s in 0...steps {
                let x = size.width * CGFloat(s) / CGFloat(steps)
                let u = Double(s) / Double(steps)
                // Taper at both ends so the ribbon looks held, not cut.
                let envelope = sin(u * .pi)
                let y = mid + CGFloat(sin(u * .pi * 2.4 + t * speed + offset) * envelope) * amp * CGFloat(1 - Double(k) * 0.22)
                if s == 0 { path.move(to: CGPoint(x: x, y: y)) } else { path.addLine(to: CGPoint(x: x, y: y)) }
            }
            return MarkShape(path: path, paint: .stroke(width: max(1.2, size.height * 0.05)), opacity: 0.9 - Double(k) * 0.28)
        }
    }

    // Speaking: five bars that jump in a syllable rhythm.
    private static func spark(_ size: CGSize, _ t: Double, _ e: Double) -> [MarkShape] {
        let count = 5
        let gap = size.width * 0.07
        let barW = (size.width - gap * CGFloat(count - 1)) / CGFloat(count) * 0.7
        let total = barW * CGFloat(count) + gap * CGFloat(count - 1)
        let x0 = (size.width - total) / 2
        let tick = 9.0
        return (0..<count).map { i in
            // Stepped, not smooth: each bar jumps to a new height a few times a second.
            let step = floor(t * tick + Double(i) * 0.37)
            let jitter = 0.5 + 0.5 * sin(step * 12.9898 + Double(i) * 78.233)
            let centreBias = 1 - abs(Double(i) - 2) / 3.2
            let h = size.height * CGFloat(0.16 + 0.78 * e * (0.45 + 0.55 * jitter) * centreBias)
            let rect = CGRect(x: x0 + CGFloat(i) * (barW + gap), y: (size.height - h) / 2, width: barW, height: h)
            return MarkShape(path: Path(roundedRect: rect, cornerRadius: barW / 2), paint: .fill, opacity: 0.95)
        }
    }

    // Thinking: small lights roam inside the space, each on its own slow wandering path.
    private static func fireflies(_ size: CGSize, _ t: Double) -> [MarkShape] {
        let c = CGPoint(x: size.width / 2, y: size.height / 2)
        let maxR = min(size.width, size.height) / 2
        var out: [MarkShape] = []
        for i in 0..<6 {
            let k = Double(i)
            // Two unrelated frequencies per light: a path that never quite repeats.
            let x = sin(t * (0.53 + k * 0.07) + k * 2.1) * 0.6 + sin(t * (0.91 + k * 0.05) + k) * 0.25
            let y = cos(t * (0.47 + k * 0.06) + k * 1.3) * 0.6 + sin(t * (0.77 + k * 0.04) + k * 2.7) * 0.25
            let p = CGPoint(x: c.x + CGFloat(x) * maxR * 0.78, y: c.y + CGFloat(y) * maxR * 0.78)
            let glow = 0.4 + 0.6 * (0.5 + 0.5 * sin(t * 2.4 + k * 2.1))
            let d = maxR * 0.17
            out.append(MarkShape(path: Path(ellipseIn: CGRect(x: p.x - d, y: p.y - d, width: d * 2, height: d * 2)), paint: .fill, opacity: glow * 0.3))
            let core = d * 0.5
            out.append(MarkShape(path: Path(ellipseIn: CGRect(x: p.x - core, y: p.y - core, width: core * 2, height: core * 2)), paint: .fill, opacity: glow))
        }
        return out
    }
}

#Preview("Presence marks") {
    HStack(spacing: 24) {
        ForEach([PresencePhase.idle, .listening, .thinking, .speaking], id: \.self) { phase in
            VStack {
                ListeningAnimation(companion: .nef, phase: phase, level: 0.5).frame(width: 64, height: 64)
                Text(phase.rawValue).foregroundStyle(.white)
            }
        }
    }
    .padding(32)
    .background(Theme.night)
}
