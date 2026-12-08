import AppKit
import SwiftUI

/// LifeOS: the folder it syncs through (picked only here, with the open panel, like a Files folder), its
/// last snapshot, and what became of the changes sent to it (docs/connectors/lifeos-nefarith.md). Looks
/// again every 30 seconds while the page is open, so a snapshot LifeOS just wrote shows up.
struct LifeOSFolderCard: View {
    let connectors: ConnectorsModel
    let connector: HubConnector
    let sync: HubConnector.Sync
    @State private var busy = false

    private var field: HubConnector.Field? { connector.config.first { $0.type == "folder" } }
    private var words: LifeOSWords { LifeOSWords(sync: sync) }

    var body: some View {
        SettingsCard(title: "Sync folder", footer: "LifeOS writes a snapshot of your events here, and picks up the changes you say yes to the next time it opens. Nothing else in the folder is touched.") {
            CardRow(divider: sync.state != "no_folder") {
                VStack(alignment: .leading, spacing: 1) {
                    Label(sync.folderName ?? "No folder yet", systemImage: sync.state == "folder_problem" ? "exclamationmark.triangle" : "folder")
                    Text(words.folderLine)
                        .font(.caption)
                        .foregroundStyle(words.folderWarns ? Color.orange : Color.secondary)
                        .lineLimit(words.folderWarns ? 3 : 1)
                        .truncationMode(.middle)
                        .textSelection(.enabled)
                        .help(sync.folder ?? "")
                }
            } trailing: {
                Button(sync.folder == nil ? "Choose Folder…" : "Change…", action: pick)
                    .disabled(busy || field == nil)
            }
            if sync.state != "no_folder" {
                CardRow(divider: !sync.receipts.isEmpty || sync.pending > 0 || sync.lastRejection != nil) {
                    VStack(alignment: .leading, spacing: 1) {
                        Text("Snapshot")
                        if let line = words.snapshotLine {
                            Text(line)
                                .font(.caption)
                                .foregroundStyle(words.snapshotWarns ? Color.orange : Color.secondary)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                } trailing: {
                    StatusLabel(text: words.snapshotBadge.text, tone: words.snapshotBadge.tone)
                }
            }
            if sync.pending > 0 || sync.lastRejection != nil || !sync.receipts.isEmpty {
                CardRow(divider: !sync.receipts.isEmpty) {
                    VStack(alignment: .leading, spacing: 1) {
                        Text("Changes sent")
                        Text(words.pendingLine).font(.caption).foregroundStyle(.secondary)
                        if let rejection = words.rejectionLine {
                            Text(rejection).font(.caption).foregroundStyle(.orange).fixedSize(horizontal: false, vertical: true)
                        }
                    }
                } trailing: { EmptyView() }
                ForEach(Array(sync.receipts.prefix(3).enumerated()), id: \.element.id) { i, receipt in
                    CardRow(divider: i < min(sync.receipts.count, 3) - 1) {
                        VStack(alignment: .leading, spacing: 1) {
                            Text(receipt.change ?? "A change from Nefarith")
                                .lineLimit(2)
                                .fixedSize(horizontal: false, vertical: true)
                            Text(LifeOSWords.receiptLine(receipt))
                                .font(.caption).foregroundStyle(.secondary)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    } trailing: {
                        StatusLabel(text: receipt.status == "applied" ? "Made" : "Turned down", tone: receipt.status == "applied" ? .ok : .warning)
                    }
                }
            }
        }
        .task(id: connector.id) {
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(30))
                if Task.isCancelled { break }
                await connectors.refresh()
            }
        }
    }

    private func pick() {
        guard let field else { return }
        let panel = NSOpenPanel()
        panel.canChooseFiles = false
        panel.canChooseDirectories = true
        panel.allowsMultipleSelection = false
        panel.canCreateDirectories = false
        panel.prompt = "Use This Folder"
        panel.message = "Choose the folder LifeOS syncs to, in iCloud Drive."
        if let current = sync.folder {
            panel.directoryURL = URL(fileURLWithPath: current).deletingLastPathComponent()
        } else if let drive = LifeOSWords.iCloudDrive {
            panel.directoryURL = drive
        }
        guard panel.runModal() == .OK, let url = panel.url else { return }
        busy = true
        Task {
            await connectors.saveConfig(connector, field, url.path)
            busy = false
        }
    }
}

/// What the LifeOS card says, from the hub's sync status. Plain words, the owner's side.
struct LifeOSWords {
    let sync: HubConnector.Sync
    var now = Date()

    /// iCloud Drive on this Mac, where the picker starts; nil when it isn't there.
    static var iCloudDrive: URL? {
        let url = FileManager.default.homeDirectoryForCurrentUser.appending(path: "Library/Mobile Documents/com~apple~CloudDocs", directoryHint: .isDirectory)
        return FileManager.default.fileExists(atPath: url.path) ? url : nil
    }

    var folderLine: String {
        switch sync.state {
        case "no_folder": "Pick the folder LifeOS syncs to."
        case "folder_problem": sync.problem ?? "That folder can't be read. Pick it again."
        default: sync.folder ?? ""
        }
    }

    var folderWarns: Bool { sync.state == "no_folder" || sync.state == "folder_problem" }

    var snapshotLine: String? {
        switch sync.state {
        case "waiting": return "Waiting for the first snapshot. Open LifeOS with sync on."
        case "newer": return "LifeOS's snapshot is a newer format than this Nefarith. Update Nefarith to read it."
        case "unreadable", "folder_problem": return sync.problem ?? "It couldn't be read."
        case "ready":
            guard let when = sync.exported else { return nil }
            let line = "From \(ConnectorTime.words(when, now: now))."
            return sync.stale ? "\(line) That's over a week old: open LifeOS to send a fresh one." : line
        default: return nil
        }
    }

    var snapshotWarns: Bool { sync.stale || ["newer", "unreadable", "folder_problem"].contains(sync.state) }

    var snapshotBadge: (text: String, tone: StatusLabel.Tone) {
        switch sync.state {
        case "ready": sync.stale ? ("Old", .warning) : ("Read", .ok)
        case "waiting": ("Waiting", .neutral)
        case "newer": ("Newer format", .warning)
        default: ("Can't read", .failed)
        }
    }

    var pendingLine: String {
        switch sync.pending {
        case 0: "None waiting for LifeOS."
        case 1: "1 waiting for LifeOS to open."
        default: "\(sync.pending) waiting for LifeOS to open."
        }
    }

    var rejectionLine: String? {
        guard let rejection = sync.lastRejection else { return nil }
        let reason = rejection.reason.trimmingCharacters(in: .whitespacesAndNewlines)
        return reason.isEmpty ? "LifeOS rejected the last change." : "LifeOS rejected the last change: \(reason)"
    }

    static func receiptLine(_ receipt: HubConnector.Sync.Receipt, now: Date = Date()) -> String {
        let when = receipt.at.flatMap(ConnectorTime.date).map { ConnectorTime.words($0, now: now) }
        let reason = receipt.reason.trimmingCharacters(in: .whitespacesAndNewlines)
        let what = receipt.status == "applied" ? "LifeOS made it" : (reason.isEmpty ? "LifeOS turned it down" : "LifeOS turned it down: \(reason)")
        let said = what.hasSuffix(".") ? what : "\(what)."
        return when.map { "\(said) \($0)" } ?? said
    }
}
