import SwiftUI

/// Every permission Nefarith may use, with its state, a way to grant it, and a quick test
/// for the mic and camera. In Settings each also gets an in-app switch, since macOS only
/// lets the owner revoke a permission in System Settings.
struct PermissionsPanel: View {
    @Environment(AppModel.self) private var model
    var showSwitches = false
    /// "Let her control apps and windows" turned on from a phone or a page, waiting for Confirm (PendingSwitchCard).
    @State private var pendingBridges: HubSettings.PendingSwitch?

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Space.l) {
            SettingsCard(title: "To talk") {
                PermissionRow(capability: .microphone, showSwitch: showSwitches, last: true)
            }
            SettingsCard(title: "For later", footer: "Nothing here is used until you turn on a feature that needs it.") {
                let rest = Capability.allCases.filter { !$0.isEssential }
                ForEach(Array(rest.enumerated()), id: \.element) { i, c in
                    PermissionRow(capability: c, showSwitch: showSwitches, last: false)
                }
                SpeechRecognitionRow()
            }
            if showSwitches {
                if let pendingBridges {
                    PendingSwitchCard(setting: "bridges", pending: pendingBridges) {
                        // Confirmed: this Mac's own switch follows, so the next reconcile doesn't turn it off again.
                        model.prefs.controlApps = true
                        model.prefs.unsentSettings.remove("bridges")
                    } reload: {
                        let next = (try? await SharedSettings.fetch())?.bridgesPending
                        withAnimation(Theme.settle) { self.pendingBridges = next }
                    }
                    .transition(.opacity)
                }
                ControlAppsCard()
                SystemControlsCard()
                LookCard()
            }
        }
        .onAppear {
            model.permissions.refresh()
            model.refreshSpeechPermission()
        }
        .watchHubSettings { settings in
            guard showSwitches else { return }
            if settings?.bridgesPending != pendingBridges { withAnimation(Theme.settle) { pendingBridges = settings?.bridgesPending } }
        }
    }
}

/// The kill switch for opening apps and changing windows on this Mac (owner's plan r9).
private struct ControlAppsCard: View {
    @Environment(AppModel.self) private var model
    /// The hub was started with NEF_BRIDGES=0.
    private var hubOff: Bool { model.prefs.controlAppsHubOff }

    var body: some View {
        SettingsCard(title: "Apps and windows", footer: "When off, the companions can't open, arrange or quit apps on this Mac. Nefarith's own screens still open.") {
            CardRow(divider: false) {
                VStack(alignment: .leading, spacing: 1) {
                    Text("Let her control apps and windows")
                    Text(hubOff ? "Turned off for this hub." : "Opening apps, moving and arranging windows when you ask.")
                        .font(.caption).foregroundStyle(.secondary)
                }
            } trailing: {
                Toggle(
                    "Let her control apps and windows",
                    isOn: Binding(get: { model.prefs.controlApps && !hubOff }, set: { SharedSettings.setControlApps($0, model: model) })
                )
                .labelsHidden()
                .toggleStyle(.flow)
                .disabled(hubOff)
            }
        }
    }
}

/// Sound, screen and music on this Mac: one switch for all of it, then how her voice treats the music
/// and whether headphones are noticed. Only this app can turn the first on (the hub refuses a phone).
private struct SystemControlsCard: View {
    @Environment(AppModel.self) private var model
    private var hubOff: Bool { model.prefs.systemControlsHubOff }
    private var on: Bool { model.prefs.systemControls && !hubOff }

    var body: some View {
        @Bindable var prefs = model.prefs
        SettingsCard(
            title: "Sound, screen and music",
            footer: "Music and Spotify: macOS asks once to let Nefarith control each. Music or video in a browser can't be seen or paused. Do Not Disturb has no switch apps can use: make two shortcuts in the Shortcuts app named “\(FocusShortcuts.on)” and “\(FocusShortcuts.off)”, each one “Set Focus” action, and she runs them."
        ) {
            CardRow {
                VStack(alignment: .leading, spacing: 1) {
                    Text("Let her change sound, screen and music")
                    Text(hubOff ? "Turned off for this hub." : "The volume, brightness, the keyboard light, Music and Spotify, Do Not Disturb, and what's playing, when you ask.")
                        .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                }
            } trailing: {
                Toggle(
                    "Let her change sound, screen and music",
                    isOn: Binding(get: { on }, set: { SharedSettings.setSystemControls($0, model: model) })
                )
                .labelsHidden()
                .toggleStyle(.flow)
                .disabled(hubOff)
            }
            CardRow {
                VStack(alignment: .leading, spacing: 1) {
                    Text("While she talks")
                    Text("Whatever is playing pauses each time she speaks and comes back after, unless you changed it meanwhile. Apps other than Music and Spotify get the play/pause key, which needs Accessibility, and pause even with Lower volume.")
                        .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                }
            } trailing: {
                GlassSegments(options: TalkPause.Mode.allCases, selection: $prefs.whileTalking, label: { mode in
                    switch mode {
                    case .pause: "Pause music"
                    case .duck: "Lower volume"
                    case .off: "Leave it"
                    }
                })
                .frame(width: 290)
                .disabled(!on)
            }
            CardRow(divider: false) {
                VStack(alignment: .leading, spacing: 1) {
                    Text("Notice headphones")
                    Text("The stage shows it, and she may mention it once when you next talk. She never speaks up just for that.")
                        .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                }
            } trailing: {
                Toggle("Notice headphones", isOn: $prefs.noticeHeadphones)
                    .labelsHidden()
                    .toggleStyle(.flow)
                    .disabled(!on)
            }
        }
    }
}

/// Screen and camera questions (owner's plan r22): two switches, off until turned on here. Only
/// this app can turn them on; a page or a phone can only turn them off.
private struct LookCard: View {
    @Environment(AppModel.self) private var model
    @State private var problem: String?
    @State private var destination: LookDestination?

    private var footer: String {
        let to = destination.map { " at \($0.phrase)" } ?? ""
        return "Only when you ask on this Mac, never from your phone. The picture goes to your chat model (\(model.llm.active.title))\(to) for that one answer; Nefarith doesn't keep it. Changing the chat model on a phone or a web page turns both off. macOS asks for permission the first time."
    }

    var body: some View {
        SettingsCard(title: "Screen and camera", footer: problem ?? footer) {
            row(.screen, title: "Look at your screen when you ask", detail: "“What's on my screen?” One picture of the screen you're using. Nefarith's own windows are left out.", divider: true)
            row(.camera, title: "Look at you through the camera when you ask", detail: "“How do I look?” or “Can you see this?”, typed or said. One photo, then the camera turns off. Say “keep the camera on”, or use the camera button on the stage, to keep it on while you talk; it turns off after 10 quiet minutes.", divider: false)
        }
        .task { destination = await SharedSettings.reconcileLooks(model) }
        // The chat model changed here: the footer names its host.
        .onChange(of: model.llm.active.title) { Task { destination = await SharedSettings.reconcileLooks(model) } }
    }

    private func row(_ kind: CaptureKind, title: String, detail: String, divider: Bool) -> some View {
        CardRow(divider: divider) {
            VStack(alignment: .leading, spacing: 1) {
                Text(title)
                Text(detail).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
        } trailing: {
            Toggle(title, isOn: Binding(
                get: { kind == .screen ? model.prefs.lookScreen : model.prefs.lookCamera },
                set: { on in Task { problem = await SharedSettings.setLook(kind, on, model: model) } }))
                .labelsHidden()
                .toggleStyle(.flow)
        }
    }
}

/// Speech Recognition, for wake phrases only. Not a `Capability`: nothing else uses it, and
/// the in-app switch for it is the wake phrase toggle in Shortcuts.
private struct SpeechRecognitionRow: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        let state = model.speechPermission
        HStack(alignment: .center, spacing: Theme.Space.m) {
            Image(systemName: "waveform.badge.mic")
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(.white)
                .frame(width: 26, height: 26)
                .background(.teal, in: .rect(cornerRadius: 6))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text("Speech Recognition")
                Text("So saying “Hey Yuri” can wake her. Only if you turn on wake phrases in Shortcuts.")
                    .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                StatusLabel(state).font(.caption)
            }
            Spacer(minLength: Theme.Space.m)
            switch state {
            case .notAsked, .asked:
                Button("Allow") {
                    Task {
                        _ = await SpeechPermission.request()
                        model.refreshSpeechPermission()
                    }
                }
            case .denied:
                Button("Open System Settings") { NSWorkspace.shared.open(SpeechPermission.settingsURL) }
            case .granted:
                EmptyView()
            }
        }
        .padding(.vertical, 9)
    }
}

private struct PermissionRow: View {
    @Environment(AppModel.self) private var model
    let capability: Capability
    let showSwitch: Bool
    let last: Bool

    @State private var testing = false
    @State private var mic = MicTester()

    var body: some View {
        let state = model.permissions.state(capability)
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .center, spacing: Theme.Space.m) {
                Image(systemName: capability.symbol)
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(.white)
                    .frame(width: 26, height: 26)
                    .background(tileColor, in: .rect(cornerRadius: 6))
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(capability.title)
                    Text(capability.reason).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    StatusLabel(state).font(.caption)
                    if capability == .screenRecording, state == .denied {
                        // macOS keeps answering "not allowed" until the app starts again.
                        Text("Allowed it already? macOS only notices after Nefarith reopens.")
                            .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    }
                }
                Spacer(minLength: Theme.Space.m)
                actions(state)
            }
            .padding(.vertical, 9)

            if testing {
                testArea
                    .padding(.bottom, Theme.Space.m)
                    .transition(.opacity.combined(with: .move(edge: .top)))
            }
            if !last { Divider() }
        }
        .onDisappear { mic.stop() }
        .onChange(of: testing) {
            if capability == .microphone { testing ? mic.start() : mic.stop() }
        }
    }

    @ViewBuilder
    private func actions(_ state: PermissionState) -> some View {
        HStack(spacing: Theme.Space.s) {
            switch state {
            case .notAsked:
                Button("Allow") { Task { await model.permissions.request(capability) } }
            case .denied, .asked:
                Button("Open System Settings") { model.permissions.open(capability) }
                if capability == .screenRecording, state == .denied {
                    Button("Reopen") { AppRelaunch.now() }
                }
            case .granted:
                if capability == .microphone || capability == .camera {
                    Button(testing ? "Stop Test" : "Test") {
                        withAnimation(Theme.settle) { testing.toggle() }
                    }
                }
            }
            if showSwitch {
                Toggle("Use in Nefarith", isOn: Binding(
                    get: { model.prefs.isEnabled(capability) },
                    set: { model.prefs.setEnabled(capability, $0) }))
                    .labelsHidden()
                    .toggleStyle(.flow)
                    .help("Turn off to stop Nefarith using this, even though macOS allows it.")
            }
        }
    }

    @ViewBuilder
    private var testArea: some View {
        switch capability {
        case .microphone:
            HStack(spacing: Theme.Space.m) {
                CompanionEmblem(companion: model.prefs.activeCompanion, phase: .listening, level: mic.level, size: 48)
                VStack(alignment: .leading, spacing: 4) {
                    Text(mic.running ? "Say something. \(model.prefs.activeCompanion.fullName) reacts as she hears you." : "Couldn't open the microphone.")
                        .font(.callout)
                    ProgressView(value: mic.level)
                        .frame(maxWidth: 220)
                        .accessibilityLabel("Microphone level")
                    Text(mic.deviceName).font(.caption).foregroundStyle(.secondary)
                }
            }
            .padding(.leading, 38)
        case .camera:
            CameraPreview()
                .frame(width: 240, height: 135)
                .clipShape(.rect(cornerRadius: Theme.Radius.control))
                .padding(.leading, 38)
                .accessibilityLabel("Camera preview")
        default:
            EmptyView()
        }
    }

    private var tileColor: Color {
        switch capability {
        case .microphone: .orange
        case .camera: .green
        case .screenRecording: .purple
        case .systemAudio: .pink
        case .accessibility: .blue
        case .notifications: .red
        }
    }
}

/// Quits and starts Nefarith again: macOS reads a new Screen Recording answer only at launch.
enum AppRelaunch {
    @MainActor static func now() {
        let path = Bundle.main.bundleURL.path
        let task = Process()
        task.executableURL = URL(fileURLWithPath: "/bin/sh")
        // Waits for this copy to finish quitting (and its hub to stop), then opens the app again.
        task.arguments = ["-c", "while /bin/kill -0 \(ProcessInfo.processInfo.processIdentifier) 2>/dev/null; do /bin/sleep 0.3; done; /usr/bin/open \"$0\"", path]
        try? task.run()
        NSApp.terminate(nil)
    }
}
