import SwiftUI

/// Choose a voice set, see what's installed, download what's missing. Used by setup and
/// Settings → Voice.
struct VoicesPanel: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        @Bindable var prefs = model.prefs
        VStack(alignment: .leading, spacing: Theme.Space.l) {
            HStack(spacing: Theme.Space.m) {
                ForEach(VoicePack.allCases) { pack in
                    PackCard(pack: pack, selected: prefs.voicePack == pack, installed: model.voices.missing(for: pack).isEmpty) {
                        withAnimation(Theme.snap) { prefs.voicePack = pack }
                    }
                }
            }

            SettingsCard(title: "What's included", footer: footer) {
                let models = prefs.voicePack.models
                ForEach(Array(models.enumerated()), id: \.element) { i, m in
                    ModelRow(model: m, installed: model.voices.isInstalled(m), progress: model.voices.progress(m),
                             downloading: model.voices.phase == .downloading, last: i == models.count - 1)
                }
            }

            actionRow
        }
        .task {
            model.voices.refresh(repo: model.repo)
        }
    }

    @ViewBuilder
    private var actionRow: some View {
        let missing = model.voices.missing(for: model.prefs.voicePack)
        HStack(spacing: Theme.Space.m) {
            switch model.voices.phase {
            case .creatingEnvironment:
                ProgressView().controlSize(.small)
                Text("Creating the voice environment…").foregroundStyle(.secondary)
            case .installingPackages(let status):
                ProgressView().controlSize(.small)
                Text(status).foregroundStyle(.secondary).lineLimit(1)
            case .dictionary:
                ProgressView().controlSize(.small)
                Text("Getting the Japanese dictionary…").foregroundStyle(.secondary)
            case .downloading:
                ProgressView().controlSize(.small)
                Text("Downloading voices…").foregroundStyle(.secondary)
            case .failed(let why):
                Image(systemName: "xmark.circle.fill").foregroundStyle(.red)
                Text(why).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            case .idle, .done:
                if missing.isEmpty && model.voices.environmentReady {
                    StatusLabel(text: "Installed", tone: .ok)
                }
            }
            Spacer()
            if model.voices.phase.isBusy {
                Button("Cancel") { model.voices.cancel() }
            } else if !missing.isEmpty || !model.voices.environmentReady {
                Button(downloadLabel(missing)) { download() }
                    .buttonStyle(.borderedProminent)
            } else if case .failed = model.voices.phase {
                Button("Try Again") { download() }
            }
            if case .failed = model.voices.phase {
                Button("Show Log") { NSWorkspace.shared.open(ManagedProcess.logsDirectory.appending(path: "voice-install.log")) }
            }
        }
    }

    private var footer: String {
        "Downloads go to the Nefarith folder (tmp/kokoro) and never into git. ElevenLabs cloud voices are coming in a later update."
    }

    private func downloadLabel(_ missing: [VoiceModel]) -> String {
        let bytes = model.voices.downloadBytes(for: model.prefs.voicePack)
        if missing.isEmpty { return "Set Up Voices" }
        return "Download \(ByteCountFormatter.string(fromByteCount: bytes, countStyle: .file))"
    }

    private func download() {
        let pack = model.prefs.voicePack
        let services = model.services
        let repo = model.repo
        Task {
            await model.voices.install(pack: pack, repo: repo) {
                await services.restartVoice(repo: repo)
                if !services.voice.isUp { await services.startAll(repo: repo) }
            }
        }
    }
}

private struct PackCard: View {
    let pack: VoicePack
    let selected: Bool
    let installed: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            VStack(alignment: .leading, spacing: 6) {
                HStack {
                    Image(systemName: selected ? "largecircle.fill.circle" : "circle")
                        .foregroundStyle(selected ? Color.accentColor : .secondary)
                    Text(pack.title).font(.headline)
                    Spacer()
                    Text(installed ? "Installed" : ByteCountFormatter.string(fromByteCount: pack.approxBytes, countStyle: .file))
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                Text(pack.detail)
                    .font(.callout)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(Theme.Space.m)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .background(.background.secondary, in: .rect(cornerRadius: Theme.Radius.card))
            .overlay {
                RoundedRectangle(cornerRadius: Theme.Radius.card)
                    .strokeBorder(selected ? Color.accentColor : Color(nsColor: .separatorColor), lineWidth: selected ? 2 : 0.5)
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

private struct ModelRow: View {
    let model: VoiceModel
    let installed: Bool
    let progress: Double
    let downloading: Bool
    let last: Bool

    var body: some View {
        CardRow(divider: !last) {
            VStack(alignment: .leading, spacing: 2) {
                Text(model.title)
                Text(model.role).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
        } trailing: {
            if installed {
                Image(systemName: "checkmark.circle.fill").foregroundStyle(.green).accessibilityLabel("Installed")
            } else if downloading || progress > 0.01 {
                VStack(alignment: .trailing, spacing: 2) {
                    ProgressView(value: progress).frame(width: 90)
                    Text(progress.formatted(.percent.precision(.fractionLength(0)))).font(.caption2).foregroundStyle(.secondary).monospacedDigit()
                }
            } else {
                Text(ByteCountFormatter.string(fromByteCount: model.approxBytes, countStyle: .file))
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        }
    }
}
