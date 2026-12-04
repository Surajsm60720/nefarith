import SwiftUI

/// What a companion is doing, as the menu bar, the HUD and the setup tour show it.
enum PresencePhase: String, Codable, Sendable {
    case idle, listening, thinking, speaking
}

/// Each companion's own "I'm listening" mark, drawn in a Canvas so it costs one layer
/// and nothing when idle. `level` is the live mic level (0...1) while listening.
///
/// Nef: Tide (slow rings). Yuri: Ribbon (silk waves). Ellie: Spark (snappy bars).
/// Amy: Fireflies (shy orbiting lights). Sunny: Sunburst (bouncing rays).
struct ListeningAnimation: View {
    let companion: Companion
    var phase: PresencePhase = .listening
    var level: Double = 0
    /// Draw on a dark surface (the HUD, the night stage) rather than a light one.
    var onDark = true

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        TimelineView(.animation(minimumInterval: 1.0 / 60, paused: reduceMotion || phase == .idle)) { context in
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

enum ListeningStyles {
    static func draw(
        _ companion: Companion,
        in gc: inout GraphicsContext,
        size: CGSize,
        t: Double,
        energy: Double,
        phase: PresencePhase,
        tint: Color
    ) {
        switch companion {
        case .nef: tide(&gc, size, t, energy, phase, tint)
        case .yuri: ribbon(&gc, size, t, energy, phase, tint)
        case .capella: spark(&gc, size, t, energy, phase, tint)
        case .amethyst: fireflies(&gc, size, t, energy, phase, tint)
        case .sonora: sunburst(&gc, size, t, energy, phase, tint)
        }
    }

    // Nef: rings rise from the centre like a slow tide; the core breathes with your voice.
    private static func tide(_ gc: inout GraphicsContext, _ size: CGSize, _ t: Double, _ e: Double, _ phase: PresencePhase, _ tint: Color) {
        let c = CGPoint(x: size.width / 2, y: size.height / 2)
        let maxR = min(size.width, size.height) / 2
        let speed = phase == .thinking ? 0.18 : 0.38
        for i in 0..<3 {
            let p = (t * speed + Double(i) / 3).truncatingRemainder(dividingBy: 1)
            let r = maxR * (0.28 + 0.72 * p)
            let alpha = (1 - p) * (0.25 + 0.6 * e)
            let ring = Path(ellipseIn: CGRect(x: c.x - r, y: c.y - r, width: r * 2, height: r * 2))
            gc.stroke(ring, with: .color(tint.opacity(alpha)), lineWidth: max(1, maxR * 0.06 * (1 - p * 0.5)))
        }
        let core = maxR * (0.22 + 0.16 * e)
        gc.fill(Path(ellipseIn: CGRect(x: c.x - core, y: c.y - core, width: core * 2, height: core * 2)), with: .color(tint.opacity(0.9)))
    }

    // Yuri: three silk ribbons, phase-shifted, rising with your voice.
    private static func ribbon(_ gc: inout GraphicsContext, _ size: CGSize, _ t: Double, _ e: Double, _ phase: PresencePhase, _ tint: Color) {
        let mid = size.height / 2
        let amp = size.height * (0.08 + 0.32 * e)
        let speed = phase == .thinking ? 0.9 : 2.0
        for k in 0..<3 {
            var path = Path()
            let offset = Double(k) * 0.9
            let steps = 48
            for s in 0...steps {
                let x = size.width * CGFloat(s) / CGFloat(steps)
                let u = Double(s) / Double(steps)
                // Taper at both ends so the ribbon looks held, not cut.
                let envelope = sin(u * .pi)
                let y = mid + CGFloat(sin(u * .pi * 2.4 + t * speed + offset) * envelope) * amp * CGFloat(1 - Double(k) * 0.22)
                if s == 0 { path.move(to: CGPoint(x: x, y: y)) } else { path.addLine(to: CGPoint(x: x, y: y)) }
            }
            gc.stroke(path, with: .color(tint.opacity(0.9 - Double(k) * 0.28)), style: StrokeStyle(lineWidth: max(1.2, size.height * 0.05), lineCap: .round, lineJoin: .round))
        }
    }

    // Ellie: five bars that snap to attention, quick and a little impatient.
    private static func spark(_ gc: inout GraphicsContext, _ size: CGSize, _ t: Double, _ e: Double, _ phase: PresencePhase, _ tint: Color) {
        let count = 5
        let gap = size.width * 0.07
        let barW = (size.width - gap * CGFloat(count - 1)) / CGFloat(count) * 0.7
        let total = barW * CGFloat(count) + gap * CGFloat(count - 1)
        let x0 = (size.width - total) / 2
        let tick = phase == .thinking ? 3.0 : 9.0
        for i in 0..<count {
            // Stepped, not smooth: each bar jumps to a new height a few times a second.
            let step = floor(t * tick + Double(i) * 0.37)
            let jitter = 0.5 + 0.5 * sin(step * 12.9898 + Double(i) * 78.233)
            let centreBias = 1 - abs(Double(i) - 2) / 3.2
            let h = size.height * CGFloat(0.16 + 0.78 * e * (0.45 + 0.55 * jitter) * centreBias)
            let rect = CGRect(x: x0 + CGFloat(i) * (barW + gap), y: (size.height - h) / 2, width: barW, height: h)
            gc.fill(Path(roundedRect: rect, cornerRadius: barW / 2), with: .color(tint.opacity(0.95)))
        }
    }

    // Amy: small lights that drift shyly, then gather in when she hears you.
    private static func fireflies(_ gc: inout GraphicsContext, _ size: CGSize, _ t: Double, _ e: Double, _ phase: PresencePhase, _ tint: Color) {
        let c = CGPoint(x: size.width / 2, y: size.height / 2)
        let maxR = min(size.width, size.height) / 2
        let count = 6
        let speed = phase == .thinking ? 0.25 : 0.5
        for i in 0..<count {
            let base = Double(i) / Double(count) * .pi * 2
            // A hesitant orbit: the angle eases forward and pauses.
            let hesitate = sin(t * 1.3 + Double(i)) * 0.35
            let a = base + t * speed + hesitate
            let gather = 1 - 0.45 * e
            let r = maxR * CGFloat(0.62 * gather + 0.08 * sin(t * 2 + Double(i) * 1.7))
            let p = CGPoint(x: c.x + cos(a) * r, y: c.y + sin(a) * r)
            let glow = 0.35 + 0.65 * (0.5 + 0.5 * sin(t * 3 + Double(i) * 2.1)) * (0.4 + 0.6 * e)
            let d = maxR * 0.17
            gc.fill(Path(ellipseIn: CGRect(x: p.x - d, y: p.y - d, width: d * 2, height: d * 2)), with: .color(tint.opacity(glow * 0.3)))
            let core = d * 0.5
            gc.fill(Path(ellipseIn: CGRect(x: p.x - core, y: p.y - core, width: core * 2, height: core * 2)), with: .color(tint.opacity(glow)))
        }
    }

    // Sunny: a little sun whose rays bounce around it in a wave.
    private static func sunburst(_ gc: inout GraphicsContext, _ size: CGSize, _ t: Double, _ e: Double, _ phase: PresencePhase, _ tint: Color) {
        let c = CGPoint(x: size.width / 2, y: size.height / 2)
        let maxR = min(size.width, size.height) / 2
        let core = maxR * (0.3 + 0.06 * e)
        gc.fill(Path(ellipseIn: CGRect(x: c.x - core, y: c.y - core, width: core * 2, height: core * 2)), with: .color(tint))
        let rays = 10
        let speed = phase == .thinking ? 1.5 : 5.0
        for i in 0..<rays {
            let a = Double(i) / Double(rays) * .pi * 2 + t * 0.4
            let bounce = 0.5 + 0.5 * sin(t * speed - Double(i) * 0.9)
            let inner = core + maxR * 0.1
            let outer = inner + maxR * CGFloat(0.12 + 0.42 * e * bounce)
            var ray = Path()
            ray.move(to: CGPoint(x: c.x + cos(a) * inner, y: c.y + sin(a) * inner))
            ray.addLine(to: CGPoint(x: c.x + cos(a) * outer, y: c.y + sin(a) * outer))
            gc.stroke(ray, with: .color(tint.opacity(0.85)), style: StrokeStyle(lineWidth: max(1.2, maxR * 0.1), lineCap: .round))
        }
    }
}

#Preview("Listening marks") {
    HStack(spacing: 24) {
        ForEach(Companion.allCases) { c in
            VStack {
                ListeningAnimation(companion: c, level: 0.5).frame(width: 64, height: 64)
                Text(c.shortName).foregroundStyle(.white)
            }
        }
    }
    .padding(32)
    .background(Theme.night)
}
