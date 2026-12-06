import SwiftUI

// MARK: - Connectors

/// Settings › Connectors: the master switch and a token field for each secret the hub's
/// connectors ask for. Tokens stay in the Keychain and go to the hub over a write-only route;
/// a saved token is never shown again. Each connector's switch and address live in the
/// window's Connectors tab.
struct ConnectorsPane: View {
    @Environment(AppModel.self) private var model
    let actions: AppDelegate

    var body: some View {
        ConnectorsSettings(connectors: model.connectors) { actions.openView(PageView.connectors.rawValue) }
            .task(id: model.services.hub.isUp) { await model.connectors.refresh() }
    }
}

/// The pane's content, apart from the app so it can be drawn with a stand-in hub.
struct ConnectorsSettings: View {
    let connectors: ConnectorsModel
    var openTab: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Space.l) {
            masterCard
            switch connectors.load {
            case .loaded:
                if let list = connectors.list { cards(list.connectors) }
            case .unreachable:
                SettingsCard {
                    CardRow(divider: false) {
                        VStack(alignment: .leading, spacing: 1) {
                            Text("The hub isn't running")
                            Text("Connectors show up here once it is. Tokens you saved are sent when it starts.")
                                .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                        }
                    } trailing: { EmptyView() }
                }
            case .idle, .loading:
                ProgressView().controlSize(.small).frame(maxWidth: .infinity)
            }
            if let problem = connectors.problem {
                Text(problem).font(.caption).foregroundStyle(.orange).padding(.horizontal, Theme.Space.xs)
            }
        }
    }

    private var masterCard: some View {
        let state = connectors.master
        return SettingsCard(footer: "Tokens are kept in your Keychain. Nefarith never shows them again.") {
            CardRow {
                VStack(alignment: .leading, spacing: 1) {
                    Text("Let them use connectors")
                    Text(state?.note ?? "Needs the hub.")
                        .font(.caption).foregroundStyle(.secondary)
                }
            } trailing: {
                Toggle(
                    "Let them use connectors",
                    isOn: Binding(get: { state?.on ?? false }, set: { on in Task { await connectors.setMaster(on) } })
                )
                .labelsHidden()
                .toggleStyle(.flow)
                .disabled(state == nil || state?.locked == true)
            }
            CardRow(divider: false) {
                VStack(alignment: .leading, spacing: 1) {
                    Text("Switches and addresses")
                    Text("Turn each one on or off in the window's Connectors tab.")
                        .font(.caption).foregroundStyle(.secondary)
                }
            } trailing: {
                Button("Open Connectors", action: openTab)
            }
        }
    }

    @ViewBuilder
    private func cards(_ all: [HubConnector]) -> some View {
        let withTokens = all.filter { !$0.secrets.isEmpty }
        let without = all.filter { $0.secrets.isEmpty }
        ForEach(withTokens) { connector in
            SettingsCard(title: connector.name) {
                CardRow {
                    Text(connector.blurb)
                        .font(.callout).foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                } trailing: {
                    ConnectorStatus(connector: connector)
                }
                ForEach(Array(connector.secrets.enumerated()), id: \.element.id) { i, secret in
                    TokenRow(connectors: connectors, connector: connector, secret: secret, last: i == connector.secrets.count - 1)
                }
            }
        }
        if !without.isEmpty {
            SettingsCard(title: "No token needed") {
                ForEach(Array(without.enumerated()), id: \.element.id) { i, connector in
                    CardRow(divider: i < without.count - 1) {
                        VStack(alignment: .leading, spacing: 1) {
                            Text(connector.name)
                            Text(connector.blurb).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                        }
                    } trailing: {
                        ConnectorStatus(connector: connector)
                    }
                }
            }
        }
        if all.isEmpty {
            Text("The hub has no connectors yet.").font(.callout).foregroundStyle(.secondary).padding(.horizontal, Theme.Space.xs)
        }
    }
}

/// The hub's status for a connector, in its words.
struct ConnectorStatus: View {
    let connector: HubConnector

    var body: some View {
        StatusLabel(text: connector.statusText.trimmingCharacters(in: CharacterSet(charactersIn: ".")), tone: tone)
            .lineLimit(1)
            .help(connector.statusText)
    }

    private var tone: StatusLabel.Tone {
        switch connector.status {
        case "ready": .ok
        case "needs_secret", "needs_config": .warning
        case "error": .failed
        default: .neutral
        }
    }
}

/// One token: saved (Replace, Remove), set on the hub by its environment, or a field to paste it.
private struct TokenRow: View {
    let connectors: ConnectorsModel
    let connector: HubConnector
    let secret: HubConnector.Secret
    let last: Bool

    @State private var draft = ""
    @State private var replacing = false
    @State private var confirmRemove = false

    private var stored: Bool { connectors.isStored(connector, secret) }

    var body: some View {
        CardRow(divider: !last) {
            VStack(alignment: .leading, spacing: 1) {
                Text(secret.label)
                if let detail {
                    Text(detail).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                }
            }
        } trailing: {
            if stored && !replacing {
                HStack(spacing: Theme.Space.s) {
                    Label(secret.set ? "Saved" : "Saved, not sent yet", systemImage: "lock.fill")
                        .font(.callout)
                        .foregroundStyle(.secondary)
                    Button("Replace…") { replacing = true }
                    Button("Remove", role: .destructive) { confirmRemove = true }
                        .confirmationDialog("Remove the \(connector.name) token from this Mac?", isPresented: $confirmRemove) {
                            Button("Remove Token", role: .destructive) {
                                Task { await connectors.clearToken(connector, secret) }
                            }
                        } message: {
                            Text("\(connector.name) stops working until you add a token again.")
                        }
                }
            } else if fromEnvironment && !replacing {
                HStack(spacing: Theme.Space.s) {
                    Label("Set on the hub", systemImage: "checkmark.circle")
                        .font(.callout)
                        .foregroundStyle(.secondary)
                    Button("Replace…") { replacing = true }
                }
            } else {
                HStack(spacing: 6) {
                    KeyField(label: "\(connector.name) \(secret.label)", text: $draft, prompt: "Paste token", onSave: save)
                        .frame(width: 230)
                    if replacing {
                        Button("Cancel") { replacing = false; draft = "" }
                    }
                }
            }
        }
    }

    private var fromEnvironment: Bool { secret.set && secret.source == "env" }

    private var detail: String? {
        if fromEnvironment && !stored, let env = secret.envName { return "From \(env) on the hub." }
        if let help = secret.help, !help.isEmpty { return help }
        return nil
    }

    private func save() {
        let value = draft
        draft = ""
        replacing = false
        Task { await connectors.saveToken(connector, secret, value) }
    }
}
