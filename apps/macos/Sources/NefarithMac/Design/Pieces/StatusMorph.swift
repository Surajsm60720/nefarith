// Adapted from SwiftPieces "status-morph" (https://swiftpieces.com/docs/components/feedback/status-morph), MIT + Commons Clause; see LICENSE-SwiftPieces.txt in this folder.

import SwiftUI

/// One stroke that tells a short story: a spinning arc while something is on its way, then the ring
/// closes, floods into a solid disc and draws a check or a cross. Used for "Reminder set" in the
/// popover and for a talk that didn't go through in the pill.
///
/// Nothing ticks unless the state is `.loading`: the ring, flood and mark are spring animations,
/// and the spin's `TimelineView` is paused otherwise. Under Reduce Motion the arc holds still and
/// breathes, and the parts land together as a fade.
struct StatusMorph: View {
    enum State: Hashable, Sendable { case idle, loading, success, failure }

    var state: State
    var size: CGFloat = 18
    var lineWidth: CGFloat = 2
    var success: Color = .green
    var failure: Color = .red
    var stroke: Color = .primary
    var ink: Color = .white

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @SwiftUI.State private var shown: State = .idle
    @SwiftUI.State private var ringTrim: CGFloat = 0
    @SwiftUI.State private var flood: CGFloat = 0
    @SwiftUI.State private var markTrim: CGFloat = 0
    @SwiftUI.State private var spinStart = Date()
    @SwiftUI.State private var pop = false

    /// The parts of an outcome arrive one beat apart so they read as one stroke.
    private let beat = 0.12

    var body: some View {
        let settled = shown == .success || shown == .failure
        let block = shown == .failure ? failure : success
        ZStack {
            Circle()
                .stroke(stroke.opacity(0.15), lineWidth: lineWidth)
                .opacity(settled ? 0 : 1)
            Flood(level: flood).fill(block, style: FillStyle(eoFill: true))
            TimelineView(.animation(minimumInterval: 1.0 / 60, paused: shown != .loading)) { context in
                let t = context.date.timeIntervalSince(spinStart)
                Circle()
                    .trim(from: 0, to: ringTrim)
                    .stroke(settled ? block : stroke, style: StrokeStyle(lineWidth: lineWidth, lineCap: .round))
                    .rotationEffect(.degrees(reduceMotion ? -90 : t * 400 - 90))
                    .opacity(reduceMotion && shown == .loading ? 0.725 + 0.275 * cos(t * 5.2) : 1)
            }
            Mark(cross: shown == .failure, progress: markTrim)
                .stroke(ink, style: StrokeStyle(lineWidth: max(lineWidth, size * 0.11), lineCap: .round, lineJoin: .round))
                .padding(size * (shown == .failure ? 0.32 : 0.27))
                .opacity(markTrim > 0.02 ? 1 : 0)
        }
        .padding(lineWidth / 2)
        .frame(width: size, height: size)
        .scaleEffect(pop && !reduceMotion ? 1.12 : 1)
        .onAppear { apply(state, animated: false) }
        .onChange(of: state) { _, new in apply(new, animated: true) }
        .accessibilityHidden(true)
    }

    private func apply(_ new: State, animated: Bool) {
        let settled = new == .success || new == .failure
        guard animated else {
            shown = new
            ringTrim = settled ? 1 : (new == .loading ? 0.72 : 0)
            flood = settled ? 1 : 0
            markTrim = settled ? 1 : 0
            return
        }
        let morph: Animation = reduceMotion ? .easeOut(duration: 0.2) : .spring(duration: 0.4, bounce: 0.2)
        let delayed = { (i: Double) in reduceMotion ? morph : morph.delay(i * beat) }
        if new == .loading { spinStart = .now }
        // A mark that no longer applies un-draws first, quickly.
        withAnimation(.spring(duration: 0.25, bounce: 0)) { markTrim = 0 }
        withAnimation(new == .idle ? .spring(duration: 0.3, bounce: 0.08) : morph) {
            shown = new
            ringTrim = settled ? 1 : (new == .loading ? 0.72 : 0)
            if !settled { flood = 0 }
        }
        guard settled else { return }
        withAnimation(delayed(1)) { flood = 1 }
        withAnimation(delayed(2)) { markTrim = 1 } completion: {
            guard !reduceMotion else { return }
            withAnimation(.spring(duration: 0.18, bounce: 0)) { pop = true } completion: {
                withAnimation(.spring(duration: 0.4, bounce: 0.4)) { pop = false }
            }
        }
    }

    /// The disc, filled inward from the ring: 0 is nothing, 1 solid. Fill it even-odd.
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
            // Shut by 80% so a spring's tail never leaves a speck in the middle.
            let depth = min(level / 0.8, 1) * min(rect.width, rect.height) / 2
            let hole = rect.insetBy(dx: depth, dy: depth)
            if !hole.isEmpty { path.addEllipse(in: hole) }
            return path
        }
    }

    private struct Mark: Shape {
        var cross: Bool
        var progress: CGFloat
        var animatableData: CGFloat {
            get { progress }
            set { progress = newValue }
        }

        func path(in rect: CGRect) -> Path {
            var path = Path()
            if cross {
                path.move(to: CGPoint(x: rect.minX, y: rect.minY))
                path.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY))
                path.move(to: CGPoint(x: rect.maxX, y: rect.minY))
                path.addLine(to: CGPoint(x: rect.minX, y: rect.maxY))
            } else {
                path.move(to: CGPoint(x: rect.minX, y: rect.midY + rect.height * 0.04))
                path.addLine(to: CGPoint(x: rect.minX + rect.width * 0.36, y: rect.maxY - rect.height * 0.1))
                path.addLine(to: CGPoint(x: rect.maxX, y: rect.minY + rect.height * 0.12))
            }
            return path.trimmedPath(from: 0, to: progress)
        }
    }
}

/// A label that changes letter by letter: letters both strings share hold still, the rest blur out
/// and the new ones blur in a few milliseconds apart, so "Listening" becomes "Thinking" in place.
/// Under Reduce Motion it cross-fades. VoiceOver reads the whole string.
struct MorphText: View {
    var text: String

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let glyphs = Array(text)
        HStack(spacing: 0) {
            ForEach(glyphs.indices, id: \.self) { i in
                Text(String(glyphs[i]))
                    .id("\(i)\(glyphs[i])")
                    .transition(transition(i))
            }
        }
        // Reading order, whatever the layout direction.
        .environment(\.layoutDirection, .leftToRight)
        .fixedSize()
        .animation(reduceMotion ? .easeOut(duration: 0.15) : .spring(duration: 0.4, bounce: 0.2), value: text)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(text)
    }

    private func transition(_ i: Int) -> AnyTransition {
        guard !reduceMotion else { return .opacity }
        // Long strings arrive together past the first dozen letters, so a sentence never trickles in.
        return AnyTransition(.blurReplace(.downUp)).combined(with: .scale(scale: 0.7, anchor: .bottom))
            .animation(.spring(duration: 0.38, bounce: 0.25).delay(Double(min(i, 12)) * 0.018))
    }
}
