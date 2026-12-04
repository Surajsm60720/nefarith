// Adapted from SwiftPieces "outcome-screen" (https://swiftpieces.com/docs/components/feedback/outcome-screen), MIT + Commons Clause; see LICENSE-SwiftPieces.txt in this folder.

import SwiftUI

/// The finish of a flow as one stamp: a ring is drawn, colour pools inward from it into a
/// solid disc, the mark is pressed in, and one ripple spreads as it lands. Then the copy
/// rises, and whatever sits under it a beat behind.
///
/// `.waiting` keeps the ring turning, partly drawn, until the outcome is known; it is the
/// only part that moves on its own, and it leaves the tree once the stamp lands. A new
/// outcome restamps in place: the old mark lifts as the disc recolours, then the new one
/// lands. Under Reduce Motion the stamp fades in whole.
struct OutcomeStamp<Mark: View, Copy: View, Below: View>: View {
    typealias Outcome = StampOutcome

    let outcome: Outcome
    /// The disc's colour for each landed outcome.
    var successFill: Color = Theme.night
    var failureFill: Color = .orange
    /// The ring's colour while it draws.
    var ink: Color = .primary
    var size: CGFloat = 112
    /// Drawn inside the disc on success (her mark).
    @ViewBuilder var mark: Mark
    @ViewBuilder var copy: Copy
    @ViewBuilder var below: Below

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var ringTrim: CGFloat = 0
    @State private var pooled = false
    @State private var flood: CGFloat = 0
    @State private var markIn = false
    @State private var crossDrawn: CGFloat = 0
    @State private var landed: Outcome?
    @State private var landings = 0
    @State private var copyVisible = false
    @State private var belowVisible = false

    var body: some View {
        let rise: CGFloat = reduceMotion ? 0 : 1
        VStack(spacing: Theme.Space.l) {
            stamp
                .accessibilityHidden(true)
            copy
                .multilineTextAlignment(.center)
                .opacity(copyVisible ? 1 : 0)
                .offset(y: copyVisible ? 0 : 12 * rise)
            below
                .opacity(belowVisible ? 1 : 0)
                .offset(y: belowVisible ? 0 : 10 * rise)
        }
        .frame(maxWidth: .infinity)
        .task(id: outcome) { await play(outcome) }
    }

    private var fill: Color {
        (landed ?? outcome) == .failure ? failureFill : successFill
    }

    private var stamp: some View {
        let line = max(3, size * 0.03)
        let ripples = !reduceMotion
        let still = reduceMotion
        return ZStack {
            Circle()
                .stroke(landed == .failure ? failureFill : ink.opacity(0.6), lineWidth: 2)
                .keyframeAnimator(initialValue: CGFloat(1), trigger: landings) { ring, spread in
                    ring.scaleEffect(1 + 0.45 * spread).opacity(ripples ? 1 - spread : 0)
                } keyframes: { _ in
                    KeyframeTrack {
                        MoveKeyframe(0)
                        SpringKeyframe(1, duration: 0.8, spring: PieceSprings.calm)
                    }
                }
            ZStack {
                Flood(level: flood).fill(fill, style: FillStyle(eoFill: true))
                if outcome == .waiting && !pooled {
                    WaitingRing(lineWidth: line, color: ink)
                } else {
                    Circle()
                        .trim(from: 0, to: ringTrim)
                        .stroke(pooled ? fill : ink, style: StrokeStyle(lineWidth: line, lineCap: .round))
                        .rotationEffect(.degrees(-90))
                        .padding(line / 2)
                }
                mark
                    .padding(size * 0.22)
                    .scaleEffect(markIn ? 1 : 0.6)
                    .opacity(markIn ? 1 : 0)
                Cross(progress: crossDrawn)
                    .stroke(.white, style: StrokeStyle(lineWidth: size * 0.07, lineCap: .round))
                    .padding(size * 0.34)
            }
            .modifier(LandingPop(trigger: landings, still: still))
        }
        .frame(width: size, height: size)
    }

    private func play(_ outcome: Outcome) async {
        let springs = PieceSprings(reduceMotion: reduceMotion)
        guard outcome != .waiting else {
            // Nothing to stamp yet: the ring turns; copy shows so the wait is explained.
            if landed == nil { withAnimation(springs.reveal) { copyVisible = true; belowVisible = true } }
            return
        }
        guard landed != outcome else { return }
        // The other mark lifts first, quickly.
        withAnimation(springs.dismiss) {
            if outcome != .success { markIn = false }
            if outcome != .failure { crossDrawn = 0 }
        }
        if pooled {
            withAnimation(springs.morph) { landed = outcome; ringTrim = 1; flood = 1 }
        } else if reduceMotion {
            withoutAnimation { ringTrim = 1; pooled = true; flood = 1 }
            withAnimation(springs.reveal) { landed = outcome }
        } else {
            withAnimation(springs.reveal) { ringTrim = 1 }
            guard await beat(0.42) else { return }
            withAnimation(springs.morph) { pooled = true; flood = 1; landed = outcome }
        }
        guard await beat(0.16) else { return }
        withAnimation(springs.morph) {
            if outcome == .success { markIn = true } else { crossDrawn = 1 }
        }
        guard await beat(0.24) else { return }
        landings += 1
        withAnimation(springs.reveal) { copyVisible = true }
        withAnimation(springs.reveal.delay(0.12)) { belowVisible = true }
    }

    private func beat(_ seconds: Double) async -> Bool {
        try? await Task.sleep(for: .seconds(seconds))
        return !Task.isCancelled
    }

    /// The disc, pooled inward from the ring: 0 is nothing, 1 solid. Fill it even-odd.
    private struct Flood: Shape {
        var level: CGFloat
        var animatableData: CGFloat {
            get { level }
            set { level = newValue }
        }
        func path(in rect: CGRect) -> Path {
            var path = Path()
            guard level > 0 else { return path }
            path.addEllipse(in: rect)
            // The centre closes by 90%, so the spring's tail never leaves a speck under the mark.
            let depth = min(level / 0.9, 1) * min(rect.width, rect.height) / 2
            let hole = rect.insetBy(dx: depth, dy: depth)
            if !hole.isEmpty { path.addEllipse(in: hole) }
            return path
        }
    }

    private struct Cross: Shape {
        var progress: CGFloat
        var animatableData: CGFloat {
            get { progress }
            set { progress = newValue }
        }
        func path(in rect: CGRect) -> Path {
            var path = Path()
            path.move(to: CGPoint(x: rect.minX, y: rect.minY))
            path.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY))
            path.move(to: CGPoint(x: rect.maxX, y: rect.minY))
            path.addLine(to: CGPoint(x: rect.minX, y: rect.maxY))
            return path.trimmedPath(from: 0, to: progress)
        }
    }
}

/// The thud as an outcome lands: pressed in, then back with a little give.
private struct LandingPop: ViewModifier {
    let trigger: Int
    let still: Bool

    func body(content: Content) -> some View {
        let still = self.still
        return content.keyframeAnimator(initialValue: CGFloat(1), trigger: trigger) { view, scale in
            view.scaleEffect(still ? 1 : scale)
        } keyframes: { _ in
            KeyframeTrack {
                SpringKeyframe(0.94, duration: 0.08, spring: PieceSprings.tight)
                SpringKeyframe(1, duration: 0.4, spring: PieceSprings.elastic)
            }
        }
    }
}

/// What an `OutcomeStamp` shows: still waiting, or how it landed.
enum StampOutcome: Equatable { case waiting, success, failure }

/// A partly drawn ring that turns while the outcome isn't known. A still arc under Reduce Motion.
private struct WaitingRing: View {
    let lineWidth: CGFloat
    let color: Color
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var turning = false

    var body: some View {
        Circle()
            .trim(from: 0, to: 0.28)
            .stroke(color.opacity(0.8), style: StrokeStyle(lineWidth: lineWidth, lineCap: .round))
            .padding(lineWidth / 2)
            .background { Circle().stroke(color.opacity(0.12), lineWidth: lineWidth).padding(lineWidth / 2) }
            .rotationEffect(.degrees(turning ? 270 : -90))
            .onAppear {
                guard !reduceMotion else { return }
                withAnimation(.linear(duration: 1.1).repeatForever(autoreverses: false)) { turning = true }
            }
    }
}
