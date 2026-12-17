import SwiftUI

/// One connector's page: what it is and its switch; the account signed in (picture, name,
/// handle or email, Sign Out; Add Account for services with several); its setup (client ID and
/// secret, addresses, tokens); Allow changes; what she can look up and change; and a Check with
/// its last use and last error.
struct ConnectorPage: View {
    let connectors: ConnectorsModel
    let connector: HubConnector

    private var on: Bool { connectors.isEnabled(connector) }
    private var masterOn: Bool { connectors.master?.on ?? false }

    var body: some View {
        // Cards fill whichever column is shorter, in reading order, so neither side sits empty.
        SettingsColumns {
            header
                .settingsColumn(.span)
            if let held = connector.held {
                HeldChangeCard(
                    caption: HeldSource.caption(device: held.device),
                    summary: HubConnector.heldSummary(held, name: connector.name, fields: connector.config),
                    note: "Nothing of this applies until you confirm. Confirm only if you asked for it yourself."
                ) {
                    EmptyView()
                } decide: { confirm in
                    try await connectors.decideHeld(connector, confirm: confirm)
                }
                .id(held.at)
                .settingsColumn(.span)
            }
            if connector.auth.isOAuth {
                AccountCard(connectors: connectors, connector: connector).settingsColumn(.auto)
            }
            if connector.readsMacCalendar { calendarAccessCard.settingsColumn(.auto) }
            if let mcp = connector.mcp { McpServerCard(connectors: connectors, connector: connector, mcp: mcp).settingsColumn(.auto) }
            else if connector.isFromFile { fromFileCard.settingsColumn(.auto) }
            if connector.usesFolders { FilesFoldersCard(connectors: connectors, connector: connector).settingsColumn(.auto) }
            if let sync = connector.sync { LifeOSFolderCard(connectors: connectors, connector: connector, sync: sync).settingsColumn(.auto) }
            if hasSetup { setup.settingsColumn(.auto) }
            if connector.usesMacLocation {
                WeatherLocationCard(location: connectors.location).settingsColumn(.auto)
                WeatherPlacesCard(connectors: connectors, connector: connector).settingsColumn(.auto)
            }
            if !connector.changes.isEmpty { changesCard.settingsColumn(.auto) }
            if let mcp = connector.mcp, !mcp.tools.isEmpty {
                McpToolsCard(connectors: connectors, connector: connector, mcp: mcp).settingsColumn(.auto)
            }
            if !connector.reads.isEmpty && !connector.isMcp {
                SettingsCard(title: "What she can look up") {
                    ForEach(Array(connector.reads.enumerated()), id: \.element.id) { i, action in
                        CardRow(divider: i < connector.reads.count - 1) {
                            Text(action.label)
                                .fixedSize(horizontal: false, vertical: true)
                        } trailing: { EmptyView() }
                    }
                }
                .settingsColumn(.auto)
            }
            if !connector.changes.isEmpty && !connector.isMcp {
                SettingsCard(title: "What she can change") {
                    ForEach(Array(connector.changes.enumerated()), id: \.element.id) { i, action in
                        CardRow(divider: i < connector.changes.count - 1) {
                            Text(action.label)
                                .fixedSize(horizontal: false, vertical: true)
                        } trailing: {
                            Text(action.tier == "write" ? "Asks first" : "Draft")
                                .font(.caption.weight(.medium))
                                .foregroundStyle(.secondary)
                                .padding(.horizontal, 7)
                                .padding(.vertical, 2)
                                .background(Capsule().fill(Color.primary.opacity(0.07)))
                        }
                    }
                }
                .settingsColumn(.auto)
            }
            statusCard
                .settingsColumn(.auto)
            if let problem = connectors.problem {
                Text(problem).font(.caption).foregroundStyle(.orange).padding(.horizontal, Theme.Space.xs)
                    .settingsColumn(.span)
            }
        }
    }

    // MARK: Header

    private var header: some View {
        HStack(alignment: .center, spacing: Theme.Space.m) {
            ConnectorLogo(connector: connector, size: 48)
                .shadow(color: .black.opacity(0.14), radius: 8, y: 3)
            VStack(alignment: .leading, spacing: 2) {
                Text(connector.name)
                    .font(.system(size: 22, weight: .bold))
                    .accessibilityAddTraits(.isHeader)
                Text(connector.blurb)
                    .font(.callout).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: Theme.Space.m)
            Toggle(
                "Use \(connector.name)",
                isOn: Binding(get: { on }, set: { value in Task { await connectors.setEnabled(connector, value) } })
            )
            .labelsHidden()
            .toggleStyle(.flow)
            .disabled(!masterOn)
            .help(masterOn ? (on ? "Turn \(connector.name) off" : "Turn \(connector.name) on") : "Connectors are turned off in Connections.")
        }
        .padding(.horizontal, Theme.Space.xs)
    }

    // MARK: From a file

    @State private var confirmRemove = false

    private var fromFileCard: some View {
        let plugin = connector.plugin
        let host = plugin?.host ?? ""
        return SettingsCard(title: "From a file", footer: "Added from a manifest file. It only reads, and only from this address.") {
            CardRow {
                VStack(alignment: .leading, spacing: 1) {
                    Text("Connects to")
                    if plugin?.ownerTyped == true {
                        Text(host.isEmpty ? "Type its address in Setup: something on your network." : "The address you typed in Setup.")
                            .font(.caption).foregroundStyle(host.isEmpty ? .orange : .secondary)
                    }
                }
            } trailing: {
                Text(host.isEmpty ? "No address yet" : host)
                    .font(.callout.monospaced())
                    .foregroundStyle(host.isEmpty ? .secondary : .primary)
                    .textSelection(.enabled)
                    .lineLimit(1)
                    .truncationMode(.middle)
            }
            if let line = sendsLine {
                CardRow {
                    VStack(alignment: .leading, spacing: 1) {
                        Text("Sends words she chooses")
                        Text(line).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    }
                } trailing: { EmptyView() }
            }
            CardRow(divider: false) {
                VStack(alignment: .leading, spacing: 1) {
                    Text("Remove \(connector.name)")
                    Text(addedLine).font(.caption).foregroundStyle(.secondary)
                }
            } trailing: {
                Button("Remove…", role: .destructive) { confirmRemove = true }
                    .disabled(connectors.manifestBusy)
            }
        }
        .confirmationDialog("Remove \(connector.name)?", isPresented: $confirmRemove) {
            Button("Remove", role: .destructive) { Task { await connectors.remove(connector) } }
        } message: {
            Text(connector.secrets.isEmpty ? "You can add the file again later." : "Its tokens are removed from your Keychain too. You can add the file again later.")
        }
    }

    /// Which reads send words she chooses to its host, one per line; nil when none do.
    private var sendsLine: String? {
        let host = connector.plugin?.host ?? ""
        let destination = host.isEmpty ? "the address you type" : host
        let lines = connector.actions.compactMap { action -> String? in
            guard let line = ConnectorWords.sendsLine(action.sendsWords ?? [], to: destination) else { return nil }
            return "\(action.id): \(line)"
        }
        guard !lines.isEmpty else { return nil }
        return lines.joined(separator: "\n") + "\nIn a reply that has already read your other data, it won't send them."
    }

    private var addedLine: String {
        guard let when = connector.plugin?.installedAt.flatMap(ConnectorTime.date) else { return "Added from a file" }
        return "Added \(ConnectorTime.words(when))"
    }

    // MARK: Calendar access (Apple Calendar)

    private var calendarAccessCard: some View {
        let calendar = connectors.calendar
        let access = calendar.access
        return SettingsCard(
            title: "Calendar access",
            footer: access.granted
                ? "Change it in System Settings › Privacy & Security › Calendars."
                : "macOS asks you once. You can change it later in System Settings › Privacy & Security › Calendars."
        ) {
            CardRow(divider: false) {
                VStack(alignment: .leading, spacing: 1) {
                    Text("Calendars on this Mac")
                    Text(access.granted ? "Allowed. She can see every calendar in the Calendar app." : access.line)
                        .font(.caption).foregroundStyle(access.granted ? Color.secondary : Color.orange)
                        .fixedSize(horizontal: false, vertical: true)
                }
            } trailing: {
                switch access {
                case .full:
                    Image(systemName: "checkmark.circle.fill").foregroundStyle(.green).accessibilityLabel("Allowed")
                case .notAsked:
                    Button(calendar.asking ? "Waiting…" : "Allow Calendar Access") { Task { await calendar.requestAccess() } }
                        .buttonStyle(.glass)
                        .disabled(calendar.asking)
                        .help("Shows the macOS prompt for Calendar access.")
                case .writeOnly, .denied, .restricted:
                    if let url = AppleCalendar.privacySettings {
                        Link("Open Privacy Settings", destination: url).buttonStyle(.glass)
                    }
                }
            }
        }
        .onAppear { calendar.refreshAccess() }
    }

    // MARK: Setup

    private var hasSetup: Bool {
        !setupRows.isEmpty || Self.setupSteps[connector.id] != nil
    }

    private var setup: some View {
        SettingsCard(title: "Setup", footer: setupFooter) {
            if let steps = Self.setupSteps[connector.id] {
                CardRow(divider: !setupRows.isEmpty || connector.docsURL != nil) {
                    VStack(alignment: .leading, spacing: 4) {
                        ForEach(Array(steps.enumerated()), id: \.offset) { i, step in
                            Text("\(i + 1). \(step)")
                                .font(.callout).foregroundStyle(.secondary)
                                .textSelection(.enabled)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityLabel("Setting up \(connector.name): \(steps.joined(separator: " "))")
                } trailing: {
                    EmptyView()
                }
            }
            if connector.auth.isOAuth, let docs = connector.docsURL {
                CardRow {
                    Text("Register an app with \(connector.name) to get \(connector.clientSecrets.isEmpty ? "a client ID" : "a client ID and secret").")
                        .font(.callout).foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                } trailing: {
                    Link(destination: docs) { Label("How to Get One", systemImage: "arrow.up.right.square") }
                        .buttonStyle(.glass)
                        .help(docs.absoluteString)
                }
                if let hint = Self.registerHints[connector.id] {
                    CardRow {
                        Text(hint)
                            .font(.callout).foregroundStyle(.secondary)
                            .textSelection(.enabled)
                            .fixedSize(horizontal: false, vertical: true)
                    } trailing: {
                        EmptyView()
                    }
                }
            }
            let rows = setupRows
            ForEach(Array(rows.enumerated()), id: \.element.id) { i, row in
                switch row {
                case .field(let field):
                    ConfigRow(connectors: connectors, connector: connector, field: field, last: i == rows.count - 1)
                case .secret(let secret):
                    TokenRow(connectors: connectors, connector: connector, secret: secret, last: i == rows.count - 1)
                }
            }
            if !connector.auth.isOAuth, setupRows.isEmpty, let docs = connector.docsURL {
                CardRow(divider: false) { Text("How to set it up") } trailing: { Link("Open the Guide", destination: docs).buttonStyle(.glass) }
            }
        }
    }

    /// Setup in a few numbered steps, by connector id; the full version is its docs page (the web
    /// page has its own, `SETUP_STEPS`).
    static let setupSteps: [String: [String]] = [
        "weather": [
            "Press Use My Location below: she tells you the weather where this Mac is. macOS asks you once.",
            "Or add a place: a name like Home and a town like Pune, India. She can look up any other town when you ask.",
            "Press Check to see where each place was found.",
        ],
        "files": [
            "In Folders above, add a folder For Reading, or For Writing if she may add and edit text files there.",
            "Turn Files on at the top.",
            "To let her write, turn on Allow changes below. Edits to a file always wait for your yes.",
        ],
        "lifeos": [
            "On your iPhone, open LifeOS Settings › Nefarith and turn sync on.",
            "Press Choose Folder… above and pick the folder LifeOS syncs to, in iCloud Drive.",
            "Turn LifeOS on at the top. She answers from the last snapshot LifeOS wrote.",
            "To let her send events to LifeOS, turn on Allow changes below. Each one is read back first, and shows up in LifeOS the next time it opens.",
        ],
        "uptimekuma": [
            "Type Uptime Kuma's address with its port, like http://192.168.1.20:3001.",
            "In Uptime Kuma, open Status Pages › New Status Page, add your monitors and save. Type its slug below: the end of its address, /status/<slug>.",
            "Or, to read every monitor: in Uptime Kuma, open Settings › API Keys › Add API Key, and paste the key below.",
            "Press Check.",
        ],
    ]

    /// What their registration form asks for that isn't obvious, by connector id.
    static let registerHints: [String: String] = [
        "anilist": "Redirect URL: nefarith://oauth/anilist",
        "myanimelist": "App Type: other. App Redirect URL: nefarith://oauth/mal",
        "github": "No webhook needed: under Webhook, untick Active and the URL field goes away. Tick Enable Device Flow and leave Callback URL empty.",
    ]

    private enum SetupRow: Identifiable {
        case field(HubConnector.Field)
        case secret(HubConnector.Secret)
        var id: String {
            switch self {
            case .field(let f): "f.\(f.key)"
            case .secret(let s): "s.\(s.key)"
            }
        }
    }

    /// The client ID first, then its secret, then the rest.
    private var setupRows: [SetupRow] {
        // Weather's places and LifeOS's folder have their own cards.
        let config = connector.config.filter { !(connector.usesMacLocation && $0.key == "places") && $0.type != "folder" }
        let fields = config.sorted { a, b in (a.key == "client_id" ? 0 : 1) < (b.key == "client_id" ? 0 : 1) }
        let secrets = connector.auth.isOAuth ? connector.clientSecrets : connector.handTokens
        if connector.auth.isOAuth {
            let id = fields.filter { $0.key == "client_id" }.map(SetupRow.field)
            let rest = fields.filter { $0.key != "client_id" }.map(SetupRow.field)
            return id + secrets.map(SetupRow.secret) + rest
        }
        return fields.map(SetupRow.field) + secrets.map(SetupRow.secret)
    }

    private var setupFooter: String? {
        if connector.auth.isOAuth { return connector.clientSecrets.isEmpty ? "Set only on this Mac." : "Set only on this Mac. The secret stays in your Keychain." }
        if !connector.handTokens.isEmpty { return "Tokens stay in your Keychain and are never shown again." }
        return nil
    }

    // MARK: Allow changes

    private var changesCard: some View {
        let allowed = connectors.allowsChanges(connector)
        let asks = connectors.asksFirst(connector)
        let showsAsk = allowed && !connector.writes.isEmpty && !connector.alwaysAsks
        return SettingsCard(title: "Changes") {
            CardRow(divider: showsAsk) {
                VStack(alignment: .leading, spacing: 1) {
                    Text("Allow changes")
                    Text(!allowed
                         ? "She only reads. Drafts and changes are refused."
                         : connector.sync != nil
                         ? "She reads each change back and waits for your yes. LifeOS makes it the next time it opens."
                         : connector.alwaysAsks
                         ? "She reads each change back and waits for your yes."
                         : asks || connector.writes.isEmpty
                         ? "Drafts happen when you ask for one. Anything that changes your data waits for your yes."
                         : "Drafts and changes happen when you ask for them.")
                        .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                }
            } trailing: {
                Toggle("Allow changes for \(connector.name)", isOn: Binding(get: { allowed }, set: { value in Task { await connectors.setAllowChanges(connector, value) } }))
                    .labelsHidden()
                    .toggleStyle(.flow)
            }
            if showsAsk {
                CardRow(divider: false) {
                    VStack(alignment: .leading, spacing: 1) {
                        Text("Ask me first")
                        Text(asks
                             ? "She reads each change back and waits for your yes."
                             : connector.usesFolders
                             ? "New files you ask for are made straight away. Edits to a file are always read back first. Say “undo” to put them back."
                             : "Changes you ask for run straight away, up to five at once. Say “undo” to put them back.")
                            .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    }
                } trailing: {
                    Toggle("Ask me first for \(connector.name)", isOn: Binding(get: { asks }, set: { value in Task { await connectors.setAskFirst(connector, value) } }))
                        .labelsHidden()
                        .toggleStyle(.flow)
                }
            }
        }
    }

    // MARK: Status and Check

    private var statusCard: some View {
        let checking = connectors.isChecking(connector)
        let result = connectors.checkResult(connector)
        return SettingsCard(title: "Status") {
            CardRow(divider: false) {
                VStack(alignment: .leading, spacing: 2) {
                    ConnectorStatus(connector: connector, calendar: connectors.calendarAccess(connector))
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
    }

    private var usedLine: String {
        guard let when = connector.lastUsed else { return "Not used yet" }
        return "Last used \(ConnectorTime.words(when))"
    }
}

// MARK: - Account

/// Who's signed in, and the sign-in itself: the browser, or a code to type for the device flow.
private struct AccountCard: View {
    let connectors: ConnectorsModel
    let connector: HubConnector
    @State private var confirmSignOut: HubConnector.Account?

    private var auth: ConnectorAccounts { connectors.accounts }

    var body: some View {
        let phase = auth.phase(connector)
        let idle = phase == .idle || { if case .failed = phase { return true } else { return false } }()
        SettingsCard(title: connector.auth.multiAccount ? "Accounts" : "Account", footer: footer) {
            ForEach(connector.accounts) { account in
                accountRow(account, last: connector.accounts.last == account && !showsSignInRow(phase))
            }
            if showsSignInRow(phase) {
                switch phase {
                case .browser:
                    CardRow(divider: false) {
                        HStack(spacing: Theme.Space.s) {
                            ProgressView().controlSize(.small)
                            Text("Finish signing in in your browser.")
                        }
                    } trailing: {
                        Button("Cancel") { auth.cancel(connector) }
                    }
                case .finishing:
                    CardRow(divider: false) {
                        HStack(spacing: Theme.Space.s) {
                            ProgressView().controlSize(.small)
                            Text("Signing in…")
                        }
                    } trailing: { EmptyView() }
                case .device(let code):
                    DeviceCodeRow(code: code) { auth.cancel(connector) }
                case .idle, .failed:
                    signInRow(phase, idle: idle)
                }
            }
        }
        .confirmationDialog(
            "Sign out of \(confirmSignOut?.title ?? connector.name)?",
            isPresented: Binding(get: { confirmSignOut != nil }, set: { if !$0 { confirmSignOut = nil } }),
            presenting: confirmSignOut
        ) { account in
            Button("Sign Out", role: .destructive) {
                Task { await connectors.signOut(connector, account.account) }
            }
        } message: { _ in
            Text("She can't use this account until you sign in again.")
        }
    }

    private var footer: String? {
        connector.accounts.isEmpty ? nil : "Signed in on this Mac. The hub only gets short-lived access."
    }

    /// The Sign In row shows when no one is signed in, while a sign-in runs, or as Add Account.
    private func showsSignInRow(_ phase: ConnectorAccounts.Phase) -> Bool {
        phase != .idle || connector.accounts.isEmpty || connector.auth.multiAccount
    }

    private func accountRow(_ account: HubConnector.Account, last: Bool) -> some View {
        let again = auth.needsSignInAgain(connector, account)
        return CardRow(divider: !last) {
            HStack(spacing: Theme.Space.m) {
                AccountAvatar(account: account, size: 34)
                VStack(alignment: .leading, spacing: 1) {
                    Text(account.title).lineLimit(1)
                    if let detail = account.detail, detail != account.title {
                        Text(detail).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                    }
                    if again, let problem = auth.problem(connector, account) {
                        Text(problem).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
            .accessibilityElement(children: .combine)
        } trailing: {
            HStack(spacing: Theme.Space.s) {
                if again {
                    StatusLabel(text: "Sign in again", tone: .warning)
                    Button("Sign In…") { auth.signIn(connector) }
                        .disabled(!auth.canSignIn(connector) || connector.needsClientID)
                } else {
                    StatusLabel(text: "Signed in", tone: .ok)
                }
                Button("Sign Out") { confirmSignOut = account }
                    .accessibilityLabel("Sign out of \(account.title)")
            }
        }
    }

    @ViewBuilder
    private func signInRow(_ phase: ConnectorAccounts.Phase, idle: Bool) -> some View {
        let adding = !connector.accounts.isEmpty
        let blocked = blockedReason
        CardRow(divider: false) {
            VStack(alignment: .leading, spacing: 1) {
                Text(adding ? "Add another account" : "Not signed in")
                if case .failed(let message) = phase {
                    Text(message).font(.caption).foregroundStyle(.red).fixedSize(horizontal: false, vertical: true)
                } else if let blocked {
                    Text(blocked).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                } else if !adding {
                    Text("Sign in with \(connector.name) to let her read from it.").font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                }
            }
        } trailing: {
            Group {
                if adding {
                    Button("Add Account…") { auth.signIn(connector) }
                } else {
                    Button(isFailed(phase) ? "Try Again" : "Sign In…") { auth.signIn(connector) }
                        .buttonStyle(.glassProminent)
                }
            }
            .disabled(blocked != nil)
        }
    }

    private var blockedReason: String? {
        if connector.needsClientID { return "Add a client ID in Setup first." }
        if !auth.canSignIn(connector) { return "Signing in to \(connector.name) isn't in this version yet." }
        return nil
    }

    private func isFailed(_ phase: ConnectorAccounts.Phase) -> Bool {
        if case .failed = phase { return true }
        return false
    }
}

/// The device flow's code, big enough to read across the room, with the page to type it at.
private struct DeviceCodeRow: View {
    let code: DeviceCode
    let cancel: () -> Void
    @State private var copied = false

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Space.s) {
            Text("Enter this code at \(code.shortURL)")
                .font(.callout)
            HStack(alignment: .center, spacing: Theme.Space.m) {
                Text(code.userCode)
                    .font(.system(size: 26, weight: .semibold, design: .monospaced))
                    .tracking(2)
                    .textSelection(.enabled)
                    .accessibilityLabel("Code \(code.userCode.map(String.init).joined(separator: " "))")
                Spacer(minLength: Theme.Space.m)
                Button(copied ? "Copied" : "Copy Code") {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(code.userCode, forType: .string)
                    copied = true
                }
                .buttonStyle(.glass)
                Link(destination: code.verificationURLComplete ?? code.verificationURL) { Text("Open Page") }
                    .buttonStyle(.glassProminent)
            }
            HStack(spacing: Theme.Space.s) {
                ProgressView().controlSize(.mini)
                Text("Waiting for you to finish there. The code works until \(code.expiresAt.formatted(date: .omitted, time: .shortened)).")
                    .font(.caption).foregroundStyle(.secondary)
                Spacer(minLength: Theme.Space.s)
                Button("Cancel", action: cancel).buttonStyle(.glass)
            }
        }
        .padding(.vertical, 8)
    }
}

// MARK: - Setup rows

/// One config value (an address, a client ID): edited here and sent as the app, since a page
/// can't change where a token goes.
private struct ConfigRow: View {
    let connectors: ConnectorsModel
    let connector: HubConnector
    let field: HubConnector.Field
    var last = false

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
        CardRow(divider: !last) {
            VStack(alignment: .leading, spacing: 1) {
                Text(field.label)
                if let detail {
                    Text(detail).font(.caption).foregroundStyle(field.required && field.value.isEmpty && draft == nil ? .orange : .secondary)
                        .fixedSize(horizontal: false, vertical: true)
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

/// One token or client secret: saved (Replace, Remove), set on the hub by its environment, or a
/// field to paste it.
private struct TokenRow: View {
    let connectors: ConnectorsModel
    let connector: HubConnector
    let secret: HubConnector.Secret
    var last = false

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
                    Label(storedLabel, systemImage: "lock.fill")
                        .font(.callout)
                        .foregroundStyle(.secondary)
                    Button("Replace…") { replacing = true }
                    Button("Remove", role: .destructive) { confirmRemove = true }
                        .confirmationDialog("Remove the \(connector.name) \(secret.label.lowercased()) from this Mac?", isPresented: $confirmRemove) {
                            Button("Remove", role: .destructive) {
                                Task { await connectors.clearToken(connector, secret) }
                            }
                        } message: {
                            Text(connector.auth.isOAuth ? "Signing in and staying signed in need it again." : "\(connector.name) stops working until you add a token again.")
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
                    KeyField(label: "\(connector.name) \(secret.label)", text: $draft, prompt: secret.key == "client_secret" ? "Paste secret" : "Paste token", onSave: save)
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
        return connector.auth.isOAuth ? "Saved" : "Saved, not sent yet"
    }

    private var detail: String? {
        if fromEnvironment && !stored, let env = secret.envName { return "From \(env) on the hub." }
        if fromEnvironment && stored, let env = secret.envName {
            return "The hub is using \(env) instead. Restart the hub to send this one."
        }
        if secret.optional && !stored { return "Only if \(connector.name) gave you one." }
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
