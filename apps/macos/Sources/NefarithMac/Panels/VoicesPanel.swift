import AppKit
import SwiftUI

/// See which voice models are on this Mac, download, check and repair them. Used by setup
/// and Settings → Voice. Everything comes from the voice CLI (`services/voice/models.py`).
struct VoicesPanel: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        let voices = model.voices
        VStack(alignment: .leading, spacing: Theme.Space.l) {
            SettingsCard(title: "What's included") {
                ForEach(voices.items) { item in
                    VoiceFileRow(item: item, state: voices.rowState(item), busy: voices.phase.isBusy) {
                        download(keys: [item.key])
                    }
                }
                if let refs = voices.status?.references {
                    ReferencesRow(refs: refs)
                }
                FolderRow(path: voices.status?.root, canCheck: voices.environmentReady && !voices.phase.isBusy) {
                    check()
                }
            }

            actionRow
        }
        .task {
            await model.voices.refresh(repo: model.repo)
        }
    }

    @ViewBuilder
    private var actionRow: some View {
        let voices = model.voices
        HStack(spacing: Theme.Space.m) {
            switch voices.phase {
            case .creatingEnvironment:
                ProgressView().controlSize(.small)
                Text("Creating the voice environment…").foregroundStyle(.secondary)
            case .installingPackages(let status):
                ProgressView().controlSize(.small)
                Text(status).foregroundStyle(.secondary).lineLimit(1)
            case .downloading:
                ProgressView().controlSize(.small)
                Text(voices.current.map { "Downloading \(voices.title(of: $0))…" } ?? "Downloading…")
                    .foregroundStyle(.secondary).lineLimit(1)
            case .checking:
                ProgressView().controlSize(.small)
                Text("Checking and loading each model…").foregroundStyle(.secondary)
            case .failed(let why):
                Image(systemName: "xmark.circle.fill").foregroundStyle(.red)
                Text(why).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            case .idle, .done:
                if voices.isReady {
                    StatusLabel(text: "Ready", tone: .ok)
                }
            }
            Spacer()
            if voices.phase.isBusy {
                Button("Cancel") { model.voices.cancel() }
            } else if !voices.isReady {
                Button(mainLabel) { download(keys: nil) }
                    .buttonStyle(.glassProminent)
                    .tint(model.onStage.controlTint)
            }
            if case .failed = voices.phase {
                Button("Show Log") { NSWorkspace.shared.open(ManagedProcess.logsDirectory.appending(path: "voice-install.log")) }
            }
        }
        .buttonStyle(.glass)
    }

    private var mainLabel: String {
        let voices = model.voices
        let states = voices.items.map { voices.rowState($0) }
        let bytes = ByteCountFormatter.string(fromByteCount: voices.downloadBytes, countStyle: .file)
        if states.contains(where: { $0.action == "Repair" }) { return "Repair" }
        if states.contains(where: { $0.action == "Resume" }) { return "Resume (\(bytes) left)" }
        if states.contains(where: { $0.action == "Download" }) { return "Download \(bytes)" }
        return "Set Up Voices"
    }

    private func download(keys: [String]?) {
        let services = model.services
        let repo = model.repo
        Task {
            await model.voices.install(keys: keys, repo: repo) {
                await services.restartVoice(repo: repo)
                if !services.voice.isUp { await services.startAll(repo: repo) }
            }
        }
    }

    private func check() {
        let repo = model.repo
        Task { await model.voices.check(repo: repo) }
    }
}

/// A model: what it does, its state and size, and the one action it needs.
private struct VoiceFileRow: View {
    let item: VoiceItem
    let state: VoiceRowState
    let busy: Bool
    let act: () -> Void

    var body: some View {
        CardRow {
            VStack(alignment: .leading, spacing: 2) {
                Text(item.title)
                Text(item.role).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                Text(detail)
                    .font(.caption)
                    .foregroundStyle(tone)
                    .monospacedDigit()
                    .fixedSize(horizontal: false, vertical: true)
            }
            .accessibilityElement(children: .combine)
        } trailing: {
            switch state {
            case .downloading(let done, let total, _):
                VStack(alignment: .trailing, spacing: 2) {
                    ProgressView(value: total > 0 ? min(1, Double(done) / Double(total)) : 0).frame(width: 90)
                    Text(total > 0 ? (Double(done) / Double(total)).formatted(.percent.precision(.fractionLength(0))) : "")
                        .font(.caption2).foregroundStyle(.secondary).monospacedDigit()
                }
            case .checking:
                ProgressView().controlSize(.small)
            case .checked:
                Image(systemName: "checkmark.circle.fill").foregroundStyle(.green).accessibilityLabel("Installed and checked")
            case .installed:
                Image(systemName: "checkmark.circle").foregroundStyle(.secondary).accessibilityLabel("Installed")
            default:
                if let action = state.action {
                    Button(action, action: act).disabled(busy)
                }
            }
        }
    }

    private var size: String { ByteCountFormatter.string(fromByteCount: item.bytesTotal, countStyle: .file) }

    private func bytes(_ n: Int64) -> String { ByteCountFormatter.string(fromByteCount: n, countStyle: .file) }

    private var detail: String {
        switch state {
        case .downloading(let done, let total, let phase):
            switch phase {
            case "metadata": return "Getting the file list…"
            case "repairing": return "Replacing broken files…"
            case "verifying": return "Checking the files…"
            case "installing": return "Installing…"
            default: return "Downloading · \(bytes(done)) of \(bytes(total))"
            }
        case .checking: return "Checking…"
        case .checked: return "Installed and checked · \(size)"
        case .installed: return "Installed · \(size)"
        case .partial(let done, let total): return "Partly downloaded · \(bytes(done)) of \(bytes(total))"
        case .missing: return "Not downloaded · \(size)"
        case .different(let why): return "Different version. \(why)"
        case .failed(let why): return "Check failed: \(why)"
        }
    }

    private var tone: Color {
        switch state {
        case .failed, .different: .orange
        default: .secondary
        }
    }
}

/// Whether each companion's designed voice is saved. A missing one is made again,
/// and sounds different, so the owner hears it here first.
private struct ReferencesRow: View {
    let refs: VoiceReferences

    var body: some View {
        CardRow {
            VStack(alignment: .leading, spacing: 2) {
                Text("Saved voices")
                Text(text).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
            .accessibilityElement(children: .combine)
        } trailing: {
            if refs.missing.isEmpty {
                Image(systemName: "checkmark.circle.fill").foregroundStyle(.green).accessibilityLabel("All saved")
            } else {
                Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange).accessibilityLabel("Some missing")
            }
        }
    }

    private var text: String {
        if refs.missing.isEmpty {
            return "Each companion's designed voice is saved (\(refs.present) of \(refs.expected)). Downloading or repairing models never changes them."
        }
        let names = refs.missing.map { Companion(rawValue: $0)?.fullName ?? $0 }
        let who = ListFormatter.localizedString(byJoining: names)
        let one = names.count == 1
        return "No saved voice for \(who). The first time \(one ? "she speaks" : "each speaks"), a new voice is designed, and \(one ? "she" : "they") will sound different."
    }
}

/// Where the files are, with Show in Finder and Check Again.
private struct FolderRow: View {
    let path: String?
    let canCheck: Bool
    let check: () -> Void

    var body: some View {
        CardRow(divider: false) {
            VStack(alignment: .leading, spacing: 2) {
                Text("Stored in")
                Text(path.map { ($0 as NSString).abbreviatingWithTildeInPath } ?? "Looking…")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    .truncationMode(.middle)
                    .textSelection(.enabled)
                    .help(path ?? "")
            }
        } trailing: {
            HStack(spacing: Theme.Space.s) {
                Button("Show in Finder") {
                    guard let path else { return }
                    NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: path)])
                }
                .disabled(path == nil)
                Button("Check Again", action: check)
                    .disabled(!canCheck)
                    .help("Checks every file and loads each model once.")
            }
        }
    }
}
