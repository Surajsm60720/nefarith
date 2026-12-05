import SwiftUI

/// Every permission Nefarith may use, with its state, a way to grant it, and a quick test
/// for the mic and camera. In Settings each also gets an in-app switch, since macOS only
/// lets the owner revoke a permission in System Settings.
struct PermissionsPanel: View {
    @Environment(AppModel.self) private var model
    var showSwitches = false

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
                ControlAppsCard()
            }
        }
        .onAppear {
            model.permissions.refresh()
            model.refreshSpeechPermission()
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
                    Text(mic.running ? "Say something. \(model.prefs.activeCompanion.shortName) reacts as she hears you." : "Couldn't open the microphone.")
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
