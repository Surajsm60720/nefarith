import AppKit
import SwiftUI
import TalkCore

/// The unlock window: a small panel over everything, opened when the owner reaches something the
/// lock hides (a reminder to add, Settings › Your voice) or from "Unlock…". Touch ID, the passcode,
/// or saying two words the hub just gave this Mac. Closes itself once unlocked.
@MainActor
final class UnlockWindowController: NSObject, NSWindowDelegate {
    private let model: AppModel
    private var panel: NSPanel?
    private var hosting: NSHostingView<AnyView>?
    /// Callers waiting on this window: told true once it unlocks, false if it's closed first.
    private var waiting: [@MainActor (Bool) -> Void] = []
    private var passcodeOnly = false

    init(model: AppModel) {
        self.model = model
    }

    func show(reason: String?, passcodeOnly: Bool = false, done: (@MainActor (Bool) -> Void)? = nil) {
        if let done { waiting.append(done) }
        // One that needs the passcode itself wins over a plain unlock already showing.
        self.passcodeOnly = self.passcodeOnly || passcodeOnly
        if let panel {
            hosting?.rootView = view(reason: reason)
            NSApp.activate()
            panel.makeKeyAndOrderFront(nil)
            return
        }
        let panel = NSPanel(
            contentRect: NSRect(x: 0, y: 0, width: 340, height: 300),
            styleMask: [.titled, .closable, .fullSizeContentView],
            backing: .buffered, defer: false)
        panel.titleVisibility = .hidden
        panel.titlebarAppearsTransparent = true
        panel.isFloatingPanel = true
        panel.level = .floating
        panel.isReleasedWhenClosed = false
        panel.hidesOnDeactivate = false
        panel.isMovableByWindowBackground = true
        panel.title = "Unlock"
        panel.delegate = self
        let hosting = NSHostingView(rootView: view(reason: reason))
        hosting.sizingOptions = [.preferredContentSize]
        panel.contentView = hosting
        self.hosting = hosting
        self.panel = panel
        panel.center()
        NSApp.activate()
        panel.makeKeyAndOrderFront(nil)
    }

    func close() {
        panel?.close()
    }

    private func unlocked() {
        finish(true)
        panel?.close()
    }

    private func finish(_ ok: Bool) {
        let callers = waiting
        waiting.removeAll()
        passcodeOnly = false
        callers.forEach { $0(ok) }
    }

    func windowWillClose(_ notification: Notification) {
        hosting?.rootView = AnyView(EmptyView())
        panel = nil
        hosting = nil
        finish(false)
    }

    private func view(reason: String?) -> AnyView {
        AnyView(UnlockView(reason: reason, passcodeOnly: passcodeOnly, onDone: { [weak self] in self?.unlocked() }).environment(model))
    }
}

/// What the unlock window shows. Touch ID is offered first when the Mac has it.
struct UnlockView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let reason: String?
    /// The hub wants the passcode itself (wider access needs it fresh): no Touch ID or phrase.
    var passcodeOnly = false
    let onDone: () -> Void

    @State private var passcode = ""
    @State private var problem: String?
    @State private var busy = false
    /// The words given to say, once asked for (set up front only for screenshots).
    @State var phrase: UnlockPhrase?
    @State private var recorder = LineRecorder()
    @State private var listening = false
    /// The recording in progress; cancelling it (Use passcode, or the window closing) throws the clip away.
    @State private var take: PhraseTake?
    @FocusState private var passcodeFocused: Bool

    var body: some View {
        let lock = model.lock
        VStack(spacing: Theme.Space.m) {
            Image(systemName: lock.state.hidesPrivate ? "lock.fill" : "lock.open.fill")
                .font(.system(size: 28, weight: .medium))
                .foregroundStyle(.secondary)
                .contentTransition(.symbolEffect(.replace))
                .padding(.top, Theme.Space.s)
            VStack(spacing: 4) {
                Text(phrase == nil ? "Enter your passcode" : "Say these words").font(.title3.weight(.semibold))
                if let reason, phrase == nil {
                    Text(reason).font(.callout).foregroundStyle(.secondary).multilineTextAlignment(.center)
                }
            }
            if let phrase {
                phraseView(phrase)
            } else {
                SecureField("Passcode", text: Binding(get: { passcode }, set: { passcode = PasscodeRules.clean($0) }))
                    .textFieldStyle(.roundedBorder)
                    .font(.system(.title3, design: .monospaced))
                    .multilineTextAlignment(.center)
                    .frame(width: 200)
                    .focused($passcodeFocused)
                    .onSubmit(unlockWithPasscode)
                    .disabled(busy)
            }
            if let problem {
                Text(problem).font(.callout).foregroundStyle(.orange).multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                    .transition(.opacity)
            }
            if phrase == nil {
                // The passcode's own button sits under its field; the other ways in get a row of their own,
                // so neither label is ever cut short.
                Button(action: unlockWithPasscode) { Text("Unlock").frame(width: 176) }
                    .buttonStyle(.glassProminent)
                    .keyboardShortcut(.defaultAction)
                    .disabled(!PasscodeRules.valid(passcode) || busy)
                let touch = lock.touchIDAvailable && !passcodeOnly
                let voice = (model.lock.voices?.enabled ?? true) && !passcodeOnly
                if touch || voice {
                    HStack(spacing: Theme.Space.s) {
                        if touch {
                            Button { touchID() } label: { Label("Touch ID", systemImage: "touchid").fixedSize() }
                        }
                        if voice {
                            Button { sayPhrase() } label: { Label("Say the phrase", systemImage: "waveform").fixedSize() }
                        }
                    }
                    .buttonStyle(.glass)
                }
            }
        }
        .padding(Theme.Space.l)
        .frame(width: 340)
        .animation(reduceMotion ? nil : Theme.settle, value: phrase)
        .animation(.easeOut(duration: 0.15), value: problem)
        .onAppear { passcodeFocused = true }
        .onDisappear { cancelRecording() }
        .task { if lock.voices == nil { await lock.refreshVoices() } }
    }

    @ViewBuilder
    private func phraseView(_ phrase: UnlockPhrase) -> some View {
        VStack(spacing: Theme.Space.s) {
            VStack(spacing: 2) {
                Text(phrase.phrase)
                    .font(.system(size: 26, weight: .semibold, design: .rounded))
                    .accessibilityLabel("Say: \(phrase.phrase)")
                // Japanese words come with their romaji; VoiceOver reads it after them.
                if let reading = phrase.reading, !reading.isEmpty {
                    Text(reading)
                        .font(.callout)
                        .foregroundStyle(.secondary)
                }
            }
            .multilineTextAlignment(.center)
            LevelBar(level: listening ? recorder.level : 0, progress: listening ? recorder.elapsed / recorder.limit : 0)
                .frame(width: 200, height: 6)
            Text(listening ? "Listening…" : busy ? "Checking…" : " ").font(.caption).foregroundStyle(.secondary)
            HStack {
                Button("Use passcode") {
                    cancelRecording()
                    self.phrase = nil
                    passcodeFocused = true
                }
                .buttonStyle(.glass)
                if !listening, !busy {
                    Button("Try again") { sayPhrase() }.buttonStyle(.glass)
                }
            }
        }
    }

    /// Stops the mic and marks the clip as thrown away, so it never reaches the hub or uses up a try.
    private func cancelRecording() {
        take?.cancelled = true
        take = nil
        recorder.stop()
    }

    private func finish() {
        problem = nil
        NotificationCenter.default.post(name: .nefarithHubDataChanged, object: nil)
        onDone()
    }

    private func unlockWithPasscode() {
        guard PasscodeRules.valid(passcode), !busy else { return }
        busy = true
        problem = nil
        Task {
            do {
                try await model.lock.unlock(passcode: passcode)
                busy = false
                finish()
            } catch {
                busy = false
                passcode = ""
                problem = error.localizedDescription
                passcodeFocused = true
            }
        }
    }

    private func touchID() {
        guard !busy else { return }
        busy = true
        problem = nil
        Task {
            do {
                try await model.lock.unlockWithTouchID()
                busy = false
                finish()
            } catch is CancellationError {
                busy = false
            } catch {
                busy = false
                problem = error.localizedDescription
            }
        }
    }

    /// New words from the hub, then the mic until they stop talking (up to 6 s).
    private func sayPhrase() {
        guard !busy else { return }
        problem = nil
        busy = true
        let take = PhraseTake()
        self.take = take
        Task {
            do {
                let given = try await LockAPI.phrase()
                guard !take.cancelled else { busy = false; return }
                phrase = given
                busy = false
                listening = true
                let samples = try await recorder.record(seconds: 6, stopOnSilence: true, minSeconds: 1)
                listening = false
                guard !take.cancelled else { return }
                busy = true
                try await model.lock.unlock(phraseWAV: LineRecorder.wav(samples))
                busy = false
                finish()
            } catch {
                listening = false
                busy = false
                if !take.cancelled { problem = error.localizedDescription }
            }
        }
    }
}

/// One phrase recording. A reference, so the task still sees `cancelled` after the view has gone.
@MainActor
final class PhraseTake {
    var cancelled = false
}
