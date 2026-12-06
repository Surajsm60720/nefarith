import SwiftUI

// MARK: - Connections

/// Settings › Connections: everything about connectors in one place. The master switch, then a
/// card per connector the hub lists: its switch, what she can look up, its address and tokens
/// when it has them, and its status with a Check. Tokens stay in the Keychain and go to the hub
/// over a write-only route; a saved token is never shown again. Addresses for connectors with a
/// token are set here, not in a page, so a page can't send the token elsewhere.
struct ConnectorsPane: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        ConnectorsSettings(connectors: model.connectors)
            .task(id: model.services.hub.isUp) { await model.connectors.refresh() }
    }
}

/// The pane's content, apart from the app so it can be drawn with a stand-in hub.
struct ConnectorsSettings: View {
    let connectors: ConnectorsModel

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
            CardRow(divider: false) {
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
        }
    }

    @ViewBuilder
    private func cards(_ all: [HubConnector]) -> some View {
        let masterOn = connectors.master?.on ?? false
        ForEach(all) { connector in
            ConnectorCard(connectors: connectors, connector: connector, masterOn: masterOn)
        }
        if all.isEmpty {
            Text("The hub has no connectors yet.").font(.callout).foregroundStyle(.secondary).padding(.horizontal, Theme.Space.xs)
        }
    }
}

/// One connector: its switch, what she can look up, its address and tokens if it has them, and
/// its status, last use and a Check.
private struct ConnectorCard: View {
    let connectors: ConnectorsModel
    let connector: HubConnector
    let masterOn: Bool

    private var on: Bool { connectors.isEnabled(connector) }

    var body: some View {
        SettingsCard {
            CardRow {
                VStack(alignment: .leading, spacing: 1) {
                    Text(connector.name)
                    if !connector.blurb.isEmpty {
                        Text(connector.blurb).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    }
                }
            } trailing: {
                Toggle(
                    connector.name,
                    isOn: Binding(get: { on }, set: { value in Task { await connectors.setEnabled(connector, value) } })
                )
                .labelsHidden()
                .toggleStyle(.flow)
                .disabled(!masterOn)
                .accessibilityLabel("Use \(connector.name)")
            }
            if !connector.reads.isEmpty {
                CardRow {
                    VStack(alignment: .leading, spacing: 3) {
                        Text("What she can look up")
                        ForEach(connector.reads) { action in
                            Text(action.description.isEmpty ? action.id : action.description)
                                .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                        }
                    }
                } trailing: { EmptyView() }
            }
            ForEach(connector.config) { field in
                ConfigRow(connectors: connectors, connector: connector, field: field)
            }
            ForEach(connector.secrets) { secret in
                TokenRow(connectors: connectors, connector: connector, secret: secret)
            }
            statusRow
        }
    }

    private var statusRow: some View {
        let checking = connectors.isChecking(connector)
        let result = connectors.checkResult(connector)
        return CardRow(divider: false) {
            VStack(alignment: .leading, spacing: 2) {
                ConnectorStatus(connector: connector)
                Text(usedLine).font(.caption).foregroundStyle(.secondary)
                if let error = connector.lastErrorLine, result?.ok != false {
                    Text("Last error: \(error)").font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                }
                if let result {
                    Label(result.line, systemImage: result.ok ? "checkmark" : "xmark")
                        .font(.caption)
                        .foregroundStyle(result.ok ? Color.green : Color.red)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        } trailing: {
            Button(checking ? "Checking…" : "Check") { Task { await connectors.check(connector) } }
                .disabled(checking || !on || !masterOn)
                .help(on ? "Reach it now and see if it answers." : "Turn it on first.")
                .accessibilityLabel("Check \(connector.name)")
        }
    }

    private var usedLine: String {
        guard let when = connector.lastUsed else { return "Not used yet" }
        return "Last used \(ConnectorTime.words(when))"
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

/// One address for a connector with a token: edited here and sent as the app, since a page
/// can't change where a token goes.
private struct ConfigRow: View {
    let connectors: ConnectorsModel
    let connector: HubConnector
    let field: HubConnector.Field

    @State private var draft: String?
    @State private var saving = false

    private var text: Binding<String> {
        Binding(get: { draft ?? field.value }, set: { draft = $0 })
    }

    private var changed: Bool {
        guard let draft else { return false }
        return draft.trimmingCharacters(in: .whitespacesAndNewlines) != field.value
    }

    var body: some View {
        CardRow {
            VStack(alignment: .leading, spacing: 1) {
                Text(field.label)
                if let detail {
                    Text(detail).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                }
            }
        } trailing: {
            HStack(spacing: 6) {
                TextField(field.label, text: text, prompt: Text(field.placeholder ?? ""))
                    .labelsHidden()
                    .textFieldStyle(.roundedBorder)
                    .autocorrectionDisabled()
                    .frame(width: 230)
                    .onSubmit(save)
                    .accessibilityLabel("\(connector.name) \(field.label)")
                if changed {
                    Button("Save", action: save).disabled(saving)
                }
            }
        }
    }

    private var detail: String? {
        if field.source == "env", draft == nil, let env = field.envName { return "From \(env) on the hub." }
        if field.required && field.value.isEmpty { return "Needed." }
        return nil
    }

    private func save() {
        guard changed, !saving, let value = draft else { return }
        saving = true
        Task {
            if await connectors.saveConfig(connector, field, value) { draft = nil }
            saving = false
        }
    }
}

/// One token: saved (Replace, Remove), set on the hub by its environment, or a field to paste it.
private struct TokenRow: View {
    let connectors: ConnectorsModel
    let connector: HubConnector
    let secret: HubConnector.Secret

    @State private var draft = ""
    @State private var replacing = false
    @State private var confirmRemove = false

    private var stored: Bool { connectors.isStored(connector, secret) }

    var body: some View {
        CardRow {
            VStack(alignment: .leading, spacing: 1) {
                Text(secret.label)
                if let detail {
                    Text(detail).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                }
            }
        } trailing: {
            if stored && !replacing {
                HStack(spacing: Theme.Space.s) {
                    Label(storedLabel, systemImage: "lock.fill")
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

    /// "Saved" only when the hub is using the one from this Mac.
    private var storedLabel: String {
        if secret.set && secret.source == "mac" { return "Saved" }
        if fromEnvironment { return "Saved, not in use" }
        return "Saved, not sent yet"
    }

    private var detail: String? {
        if fromEnvironment && !stored, let env = secret.envName { return "From \(env) on the hub." }
        if fromEnvironment && stored, let env = secret.envName {
            return "The hub is using \(env) instead. Restart the hub to send this one."
        }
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
