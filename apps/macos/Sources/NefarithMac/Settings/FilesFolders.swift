import AppKit
import SwiftUI

/// Files: the folders she can read in, and the ones she can also write in. Only this app adds one (the
/// open panel, so the folder is always one you chose); the web page and a linked phone can see and
/// remove them. The hub checks every path inside them (docs/connectors/files.md).
struct FilesFoldersCard: View {
    let connectors: ConnectorsModel
    let connector: HubConnector
    @State private var confirmRemove: HubConnector.Folder?
    @State private var busy = false

    private var folders: [HubConnector.Folder] { connector.folders ?? [] }

    var body: some View {
        SettingsCard(
            title: "Folders",
            footer: "She reads text files in these folders and writes only in the ones marked Can write. Hidden files, keys, your Library folder and Nefarith's own files are always left alone."
        ) {
            if folders.isEmpty {
                CardRow {
                    VStack(alignment: .leading, spacing: 1) {
                        Text("No folders yet")
                        Text("Add one below. She can't see any of your files until you do.")
                            .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    }
                } trailing: { EmptyView() }
            }
            ForEach(folders) { folder in
                CardRow {
                    VStack(alignment: .leading, spacing: 1) {
                        Label(folder.name, systemImage: folder.problem == nil ? "folder" : "exclamationmark.triangle")
                        Text(folder.problem ?? folder.path)
                            .font(.caption)
                            .foregroundStyle(folder.problem == nil ? Color.secondary : Color.orange)
                            .lineLimit(folder.problem == nil ? 1 : 3)
                            .truncationMode(.middle)
                            .textSelection(.enabled)
                            .help(folder.path)
                    }
                } trailing: {
                    HStack(spacing: Theme.Space.s) {
                        Text(folder.canWrite ? "Can write" : "Read only")
                            .font(.caption.weight(.medium))
                            .foregroundStyle(.secondary)
                            .padding(.horizontal, 7)
                            .padding(.vertical, 2)
                            .background(Capsule().fill(Color.primary.opacity(0.07)))
                        Button("Remove…") { confirmRemove = folder }
                            .accessibilityLabel("Remove \(folder.name)")
                    }
                }
            }
            CardRow(divider: false) {
                VStack(alignment: .leading, spacing: 1) {
                    Text("Add a folder")
                    Text("For writing, she can add new text files, and edit text in existing ones after your yes.")
                        .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                }
            } trailing: {
                HStack(spacing: Theme.Space.s) {
                    Button("For Reading…") { pick(write: false) }
                    Button("For Writing…") { pick(write: true) }
                }
                .disabled(busy)
            }
        }
        .confirmationDialog("Remove “\(confirmRemove?.name ?? "")”?", isPresented: Binding(get: { confirmRemove != nil }, set: { if !$0 { confirmRemove = nil } })) {
            Button("Remove", role: .destructive) {
                guard let folder = confirmRemove else { return }
                Task { await connectors.removeFolder(folder) }
            }
        } message: {
            Text("She won't be able to reach it any more. The folder and its files stay as they are.")
        }
    }

    private func pick(write: Bool) {
        let panel = NSOpenPanel()
        panel.canChooseFiles = false
        panel.canChooseDirectories = true
        panel.allowsMultipleSelection = false
        panel.canCreateDirectories = write
        panel.prompt = write ? "Let Her Write Here" : "Let Her Read Here"
        panel.message = write
            ? "Choose a folder she can read and write text files in. Pick a small one, like a notes folder."
            : "Choose a folder she can read text files in."
        guard panel.runModal() == .OK, let url = panel.url else { return }
        busy = true
        Task {
            await connectors.addFolder(url, write: write)
            busy = false
        }
    }
}
