import AppKit
@preconcurrency import AVFoundation
import SwiftUI

// MARK: - Status

/// A small coloured status mark with a label, as System Settings shows "On" / "Off".
struct StatusLabel: View {
    enum Tone { case ok, warning, failed, neutral, busy }
    let text: String
    let tone: Tone

    var body: some View {
        HStack(spacing: 5) {
            if tone == .busy {
                ProgressView().controlSize(.mini)
            } else {
                Image(systemName: symbol).foregroundStyle(color).imageScale(.small)
            }
            Text(text).foregroundStyle(.secondary)
        }
        .font(.callout)
        .accessibilityElement(children: .combine)
    }

    private var symbol: String {
        switch tone {
        case .ok: "checkmark.circle.fill"
        case .warning: "exclamationmark.triangle.fill"
        case .failed: "xmark.circle.fill"
        case .neutral, .busy: "circle.dashed"
        }
    }

    private var color: Color {
        switch tone {
        case .ok: .green
        case .warning: .orange
        case .failed: .red
        case .neutral, .busy: .secondary
        }
    }
}

extension StatusLabel {
    init(_ state: Services.State, upText: String = "Running") {
        switch state {
        case .running: self.init(text: upText, tone: .ok)
        case .attached: self.init(text: "\(upText) (started in Terminal)", tone: .ok)
        case .starting: self.init(text: "Starting…", tone: .busy)
        case .stopped: self.init(text: "Not running", tone: .neutral)
        case .failed(let why): self.init(text: why, tone: .failed)
        }
    }

    init(_ state: PermissionState) {
        switch state {
        case .granted: self.init(text: state.label, tone: .ok)
        case .denied: self.init(text: state.label, tone: .warning)
        case .asked: self.init(text: "macOS doesn't show apps this one; check System Settings", tone: .neutral)
        case .notAsked: self.init(text: state.label, tone: .neutral)
        }
    }

    init(_ result: ConnectionResult) {
        switch result {
        case .untested: self.init(text: "Not tested", tone: .neutral)
        case .testing: self.init(text: "Testing…", tone: .busy)
        case .ok(let models): self.init(text: models.isEmpty ? "Connected" : "Connected · \(models.count) models", tone: .ok)
        case .failed(let why): self.init(text: why, tone: .failed)
        }
    }
}

// MARK: - Companion emblem

/// Her listening mark on a night disc: how a companion appears anywhere in native UI.
struct CompanionEmblem: View {
    let companion: Companion
    var phase: PresencePhase = .idle
    var level: Double = 0
    var size: CGFloat = 44

    var body: some View {
        ZStack {
            Circle().fill(Theme.night)
            Circle().strokeBorder(companion.glow.opacity(0.35), lineWidth: 1)
            ListeningAnimation(companion: companion, phase: phase, level: level)
                .padding(size * 0.2)
        }
        .frame(width: size, height: size)
    }
}

// MARK: - Shortcut recorder

/// Click, then press the keys. Escape cancels, Delete clears. Global shortcuts are paused
/// while recording so pressing the current one doesn't trigger it.
struct ShortcutRecorder: View {
    @Binding var shortcut: KeyShortcut?
    var placeholder = "Record Shortcut"
    var allowsClear = true
    var onCommit: () -> Void = {}

    @State private var recording = false
    @State private var monitor: Any?
    @State private var problem: String?

    var body: some View {
        VStack(alignment: .trailing, spacing: 4) {
            HStack(spacing: 6) {
                Button(action: toggle) {
                    Text(label)
                        .monospacedDigit()
                        .frame(minWidth: 120)
                        .foregroundStyle(recording ? Color.accentColor : (shortcut == nil ? .secondary : .primary))
                }
                .buttonStyle(.bordered)
                .accessibilityLabel(recording ? "Recording shortcut. Press keys, or Escape to cancel." : "Shortcut \(shortcut?.displayString ?? "none")")
                if allowsClear && shortcut != nil && !recording {
                    Button {
                        shortcut = nil
                        onCommit()
                    } label: {
                        Image(systemName: "xmark.circle.fill").foregroundStyle(.tertiary)
                    }
                    .buttonStyle(.plain)
                    .help("Remove shortcut")
                    .accessibilityLabel("Remove shortcut")
                }
            }
            if let problem {
                Text(problem).font(.caption).foregroundStyle(.orange)
            }
        }
        .onDisappear(perform: stop)
    }

    private var label: String {
        if recording { return "Type shortcut…" }
        return shortcut?.displayString ?? placeholder
    }

    private func toggle() { recording ? stop() : start() }

    private func start() {
        problem = nil
        recording = true
        HotKeyCenter.shared.suspend()
        monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { event in
            switch Int(event.keyCode) {
            case 53: // Escape
                stop()
                return nil
            case 51, 117: // Delete, Forward Delete
                shortcut = nil
                stop()
                return nil
            default:
                guard let candidate = KeyShortcut(event: event) else { return nil }
                guard candidate.isUsableGlobally else {
                    problem = "Include ⌘, ⌥ or ⌃ so it doesn't get in the way of typing."
                    return nil
                }
                problem = candidate.knownConflict
                shortcut = candidate
                stop()
                return nil
            }
        }
    }

    private func stop() {
        if let monitor { NSEvent.removeMonitor(monitor) }
        monitor = nil
        if recording {
            recording = false
            onCommit()
        }
    }
}

// MARK: - Microphone test

/// Listens to the default input and reports a level, to show the mic works before the
/// first conversation. Nothing is recorded or kept.
@MainActor
@Observable
final class MicTester {
    private(set) var level: Double = 0
    private(set) var running = false
    private(set) var deviceName = ""
    private let engine = AVAudioEngine()

    func start() {
        guard !running else { return }
        let input = engine.inputNode
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0 else { return }
        deviceName = AVCaptureDevice.default(for: .audio)?.localizedName ?? "Microphone"
        input.installTap(onBus: 0, bufferSize: 1024, format: format, block: Self.levelTap { [weak self] shown in
            Task { @MainActor in
                guard let self else { return }
                self.level = self.level * 0.6 + shown * 0.4
            }
        })
        do {
            try engine.start()
            running = true
        } catch {
            input.removeTap(onBus: 0)
        }
    }

    /// Built outside the main actor: Core Audio calls it on its own thread.
    nonisolated private static func levelTap(_ report: @escaping @Sendable (Double) -> Void) -> AVAudioNodeTapBlock {
        { buffer, _ in
            guard let data = buffer.floatChannelData?[0] else { return }
            let n = Int(buffer.frameLength)
            var sum: Float = 0
            for i in 0..<n { sum += data[i] * data[i] }
            let rms = sqrt(sum / Float(max(n, 1)))
            // Same feel as the theatre's meter: speech lands around 0.4–0.8.
            report(min(1, Double(rms) * 9))
        }
    }

    func stop() {
        guard running else { return }
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
        running = false
        level = 0
    }
}

// MARK: - Camera preview

/// A live preview from the default camera, for the permission test. Stops when removed.
struct CameraPreview: NSViewRepresentable {
    func makeNSView(context: Context) -> PreviewView { PreviewView() }
    func updateNSView(_ view: PreviewView, context: Context) {}
    static func dismantleNSView(_ view: PreviewView, coordinator: ()) { view.stop() }

    final class PreviewView: NSView {
        private let session = AVCaptureSession()

        override init(frame: NSRect) {
            super.init(frame: frame)
            wantsLayer = true
            layer?.backgroundColor = NSColor.black.cgColor
            let preview = AVCaptureVideoPreviewLayer(session: session)
            preview.videoGravity = .resizeAspectFill
            preview.frame = bounds
            preview.autoresizingMask = [.layerWidthSizable, .layerHeightSizable]
            layer?.addSublayer(preview)
            if let device = AVCaptureDevice.default(for: .video), let input = try? AVCaptureDeviceInput(device: device),
               session.canAddInput(input) {
                session.addInput(input)
                let session = self.session
                DispatchQueue.global(qos: .userInitiated).async { session.startRunning() }
            }
        }

        required init?(coder: NSCoder) { fatalError("not used") }

        func stop() {
            let session = self.session
            DispatchQueue.global(qos: .userInitiated).async { session.stopRunning() }
        }
    }
}

// MARK: - Layout helpers

/// A titled group in a setup step or settings pane.
struct SettingsCard<Content: View>: View {
    var title: String?
    var footer: String?
    @ViewBuilder var content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Space.s) {
            if let title {
                SectionHeader(title)
            }
            VStack(alignment: .leading, spacing: 0) { content }
                .groupedSurface()
            if let footer {
                Text(footer).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, Theme.Space.xs)
            }
        }
    }
}

/// The title over a group: a touch smaller and quieter than a headline, set in from the card's
/// edge so it lines up with the rows inside.
struct SectionHeader: View {
    let title: String
    init(_ title: String) { self.title = title }

    var body: some View {
        Text(title)
            .font(.system(size: 13, weight: .semibold))
            .foregroundStyle(.secondary)
            .padding(.horizontal, Theme.Space.xs)
            .accessibilityAddTraits(.isHeader)
    }
}

/// A row inside a SettingsCard with a hairline between rows.
struct CardRow<Leading: View, Trailing: View>: View {
    var divider = true
    @ViewBuilder var leading: Leading
    @ViewBuilder var trailing: Trailing

    var body: some View {
        VStack(spacing: 0) {
            HStack(alignment: .center, spacing: Theme.Space.m) {
                leading
                Spacer(minLength: Theme.Space.m)
                // Every action in a card is a Liquid Glass capsule, so Settings and setup share
                // one button look; a button that sets its own style keeps it.
                trailing.layoutPriority(1).buttonStyle(.glass)
            }
            .padding(.vertical, 8)
            if divider { Divider() }
        }
    }
}
