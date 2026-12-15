import Foundation
import QuartzCore
import UIKit
internal import NitroModules
internal import NitroUIRenderer

/// The JavaScript face of the voice wave (`VoiceWaveView` in src/VoiceWaveView.nitro.ts). Props
/// arrive on the main thread from the renderer; the drawing is in `VoiceWaveLayerView`.
final class HybridVoiceWaveView: HybridVoiceWaveViewSpec {
    typealias AllowedChildrenType = Never

    let view = VoiceWaveLayerView(frame: .zero)
    let layoutNode = LayoutNode()
    var parentReference: (any HybridViewSpec)?
    var gestureRecognizers: [any HybridGestureRecognizerSpec] = []

    var color: String {
        get { view.colorHex }
        set { view.colorHex = newValue }
    }

    var active: Bool {
        get { view.active }
        set { view.active = newValue }
    }

    var variant: String {
        get { view.variant }
        set { view.variant = newValue }
    }
}

/// Three silk ribbons, phase-shifted, rising with your voice: `ListeningStyles.ribbon` in the Mac
/// app (apps/macos/Sources/NefarithMac/Design/ListeningAnimation.swift), the reference for every
/// port. Keep the formulas identical. One shape layer per ribbon; a display link at 30 fps runs
/// only while active, on screen and with Reduce Motion off.
final class VoiceWaveLayerView: UIView {
    var colorHex = "" {
        didSet { if colorHex != oldValue { applyColor() } }
    }

    var active = false {
        didSet { if active != oldValue { update() } }
    }

    /// `mark` (the Mac's ribbons) or `line` (the full-width talking wave on her colour line).
    var variant = "mark" {
        didSet { if variant != oldValue { applyVariant() } }
    }
    private var isLine: Bool { variant == "line" }
    /// The line's ends fade out (only for `line`).
    private var fade: CAGradientLayer?

    private let ribbons: [CAShapeLayer] = (0..<3).map { _ in CAShapeLayer() }
    private var link: CADisplayLink?
    private var listenerId: UUID?
    /// The latest mic level from the engine (0...1), and what's drawn, eased towards it.
    private var level: Double = 0
    private var shown: Double = 0
    private var lastFrame: CFTimeInterval = 0

    /// Where a still ribbon is drawn (the Mac draws at this time with Reduce Motion on).
    private static let stillT = 0.6

    override init(frame: CGRect) {
        super.init(frame: frame)
        isUserInteractionEnabled = false
        backgroundColor = .clear
        for (k, layer) in ribbons.enumerated() {
            layer.fillColor = nil
            layer.lineCap = .round
            layer.lineJoin = .round
            layer.opacity = Float(0.9 - Double(k) * 0.28)
            // Paths change every frame; no implicit animation between them.
            layer.actions = ["path": NSNull(), "lineWidth": NSNull(), "opacity": NSNull(), "strokeColor": NSNull()]
            self.layer.addSublayer(layer)
        }
        NotificationCenter.default.addObserver(self, selector: #selector(update), name: UIAccessibility.reduceMotionStatusDidChangeNotification, object: nil)
        applyColor()
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    deinit {
        link?.invalidate()
        if let id = listenerId {
            DispatchQueue.main.async { MainActor.assumeIsolated { TalkEngine.shared.removeListener(id) } }
        }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        for layer in ribbons { layer.frame = bounds }
        fade?.frame = bounds
        draw(t: currentT)
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        update()
    }

    private var stillMotion: Bool { UIAccessibility.isReduceMotionEnabled }
    private var currentT: Double { link == nil ? Self.stillT : CACurrentMediaTime() }

    /// Starts or stops listening to the engine and the frame clock to match the view's state.
    @objc private func update() {
        let live = active && window != nil
        if live, listenerId == nil {
            listenerId = MainActor.assumeIsolated {
                TalkEngine.shared.addListener { [weak self] name, data in
                    guard name == "level" || name == "phase" else { return }
                    self?.heard(name, data)
                }
            }
        } else if !live, let id = listenerId {
            listenerId = nil
            MainActor.assumeIsolated { TalkEngine.shared.removeListener(id) }
            level = 0
            shown = 0
        }
        let animate = live && !stillMotion
        if animate, link == nil {
            let made = CADisplayLink(target: WeakTarget(self), selector: #selector(WeakTarget.tick))
            made.preferredFrameRateRange = CAFrameRateRange(minimum: 15, maximum: 30, preferred: 30)
            made.add(to: .main, forMode: .common)
            link = made
            lastFrame = 0
        } else if !animate, let link {
            link.invalidate()
            self.link = nil
        }
        if !animate { drawStill() }
    }

    private func heard(_ name: String, _ data: String) {
        if name == "phase" {
            // Between turns and while she answers, the ribbons settle.
            if !data.contains("\"listening\"") { level = 0 }
        } else if let object = try? JSONSerialization.jsonObject(with: Data(data.utf8)) as? [String: Any],
                  let value = object["level"] as? Double {
            level = min(1, max(0, value))
        }
        if link == nil { drawStill() }
    }

    fileprivate func tick() {
        let now = CACurrentMediaTime()
        let dt = lastFrame == 0 ? 1.0 / 30 : min(0.1, now - lastFrame)
        lastFrame = now
        // The engine sends the level 15 times a second; ease between readings so the rise is smooth.
        shown += (level - shown) * min(1, dt * 14)
        draw(t: now)
    }

    /// Reduce Motion (or not animating): the ribbons hold still at a middle height and your voice
    /// shows as their brightness, like the ring it replaces.
    private func drawStill() {
        let lit = active ? 0.45 + 0.55 * min(1, level * 1.6) : 1
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        layer.opacity = Float(lit)
        CATransaction.commit()
        shown = 0.3
        draw(t: Self.stillT)
    }

    private func draw(t: Double) {
        let size = bounds.size
        guard size.width > 0, size.height > 0 else { return }
        if isLine { return drawLine(t: t, size: size) }
        let energy = 0.16 + 0.84 * min(1, max(0, shown * 1.6))
        let mid = size.height / 2
        let amp = size.height * CGFloat(0.08 + 0.32 * energy)
        let speed = 2.0
        let steps = size.width > 40 ? 48 : 20
        let width = max(1.2, size.height * 0.05)
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        if link != nil { layer.opacity = 1 }
        for (k, ribbon) in ribbons.enumerated() {
            let path = UIBezierPath()
            let offset = Double(k) * 0.9
            for s in 0...steps {
                let u = Double(s) / Double(steps)
                let x = size.width * CGFloat(u)
                // Taper at both ends so the ribbon looks held, not cut.
                let envelope = sin(u * .pi)
                let y = mid + CGFloat(sin(u * .pi * 2.4 + t * speed + offset) * envelope) * amp * CGFloat(1 - Double(k) * 0.22)
                if s == 0 { path.move(to: CGPoint(x: x, y: y)) } else { path.addLine(to: CGPoint(x: x, y: y)) }
            }
            ribbon.path = path.cgPath
            ribbon.lineWidth = width
        }
        CATransaction.commit()
    }

    /// The talking wave across the screen (Final 2 Stage talking): three sines of 2, 3 and 1
    /// waves, each drifting at its own pace, lower and fainter behind; they rise with your voice
    /// and fade out at both ends.
    private func drawLine(t: Double, size: CGSize) {
        let energy = 0.2 + 0.8 * min(1, max(0, shown * 1.6))
        let mid = size.height / 2
        let steps = max(24, Int(size.width / 6))
        // amplitude (of the height), waves across, phase, opacity, width, seconds per drift
        let shapes: [(Double, Double, Double, Float, CGFloat, Double)] = [
            (0.36, 2, 0, 1, 2.2, 2.6), (0.24, 3, 1.3, 0.55, 1.5, 3.4), (0.16, 1, 2.1, 0.35, 1.2, 2.0),
        ]
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        if link != nil { layer.opacity = 1 }
        for (k, ribbon) in ribbons.enumerated() {
            let (ampShare, cycles, offset, opacity, width, period) = shapes[k]
            let amp = Double(size.height) * ampShare * energy
            let drift = t / period * 2 * .pi
            let path = UIBezierPath()
            for s in 0...steps {
                let u = Double(s) / Double(steps)
                let y = mid + CGFloat(amp * sin(u * cycles * 2 * .pi + offset - drift * cycles))
                let point = CGPoint(x: size.width * CGFloat(u), y: y)
                if s == 0 { path.move(to: point) } else { path.addLine(to: point) }
            }
            ribbon.path = path.cgPath
            ribbon.lineWidth = width
            ribbon.opacity = opacity
        }
        CATransaction.commit()
    }

    private func applyVariant() {
        if isLine {
            let gradient = fade ?? CAGradientLayer()
            gradient.startPoint = CGPoint(x: 0, y: 0.5)
            gradient.endPoint = CGPoint(x: 1, y: 0.5)
            gradient.colors = [UIColor.clear.cgColor, UIColor.black.cgColor, UIColor.black.cgColor, UIColor.clear.cgColor]
            gradient.locations = [0, 0.18, 0.82, 1]
            gradient.frame = bounds
            fade = gradient
            layer.mask = gradient
        } else {
            layer.mask = nil
            fade = nil
            for (k, ribbon) in ribbons.enumerated() { ribbon.opacity = Float(0.9 - Double(k) * 0.28) }
        }
        draw(t: currentT)
    }

    private func applyColor() {
        let color = Self.color(colorHex).cgColor
        for layer in ribbons { layer.strokeColor = color }
    }

    static func color(_ hex: String) -> UIColor {
        var text = hex.trimmingCharacters(in: .whitespaces)
        if text.hasPrefix("#") { text.removeFirst() }
        guard text.count >= 6, let value = UInt32(text.prefix(6), radix: 16) else { return UIColor(white: 0.93, alpha: 1) }
        return UIColor(
            red: CGFloat((value >> 16) & 0xFF) / 255,
            green: CGFloat((value >> 8) & 0xFF) / 255,
            blue: CGFloat(value & 0xFF) / 255,
            alpha: 1
        )
    }
}

/// A display link holds its target strongly; this keeps the view free to go.
private final class WeakTarget: NSObject {
    weak var view: VoiceWaveLayerView?
    init(_ view: VoiceWaveLayerView) { self.view = view }
    @objc func tick() { view?.tick() }
}
