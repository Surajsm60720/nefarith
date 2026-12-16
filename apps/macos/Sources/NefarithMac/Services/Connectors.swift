import Foundation
import Observation

/// What the app asks of the hub's connector routes. A protocol so tests can stand in for the hub.
protocol ConnectorHub: Sendable {
    func list() async throws -> ConnectorList
    /// `PUT /api/connectors/:id/secrets`: a value sets a token, nil clears it. `install`: a connector
    /// from a file names the install the tokens were kept for; the hub refuses them for another.
    func putSecrets(_ id: String, _ values: [String: String?], install: String?) async throws
    func setEnabled(_ id: String, _ on: Bool) async throws
    /// `PATCH /api/connectors/:id { config }` as the native client; "" clears a value.
    func setConfig(_ id: String, _ values: [String: String]) async throws
    /// The shared `connectors` setting.
    func setMaster(_ on: Bool) async throws
    /// `POST /api/connectors/:id/check`: reach the service, verify the token.
    func check(_ id: String) async throws -> ConnectorCheck
    /// `PUT /api/connectors/:id/accounts/:account/secrets`, as the native client. `account` is
    /// "new" for a fresh sign-in; returns the account id the hub identified.
    func putAccountSecrets(_ id: String, _ account: String, _ values: [String: String?]) async throws -> String
    /// `DELETE /api/connectors/:id/accounts/:account`: sign out.
    func deleteAccount(_ id: String, _ account: String) async throws
    /// `PATCH /api/connectors/:id { allowChanges }`; only the native client may turn it on.
    func setAllowChanges(_ id: String, _ on: Bool) async throws
    /// `PATCH /api/connectors/:id { askFirst }`; only the native client may turn it off.
    func setAskFirst(_ id: String, _ on: Bool) async throws
    /// `POST /api/connectors/manifests/check`: what a manifest file reaches and reads. Adds nothing.
    func checkManifest(_ text: String) async throws -> ManifestPreview
    /// `POST /api/connectors/manifests`: adds it, off.
    func addManifest(_ text: String) async throws
    /// `DELETE /api/connectors/:id`: removes a connector added from a file.
    func removeConnector(_ id: String) async throws
    /// Files: `POST /api/mac/files/folders`, a folder picked here (only this app adds one).
    func addFolder(_ path: String, write: Bool) async throws
    /// Files: `DELETE /api/connectors/files/folders/:id`.
    func removeFolder(_ id: String) async throws
    /// `POST /api/connectors/mcp`: saves an MCP server (off, not run). Returns its connector.
    func addMcpServer(_ draft: McpDraft) async throws -> HubConnector
    /// `PUT /api/connectors/mcp/:id`: changes what runs or where it goes.
    func editMcpServer(_ id: String, _ draft: McpDraft) async throws -> HubConnector
    /// `POST /api/connectors/mcp/:id/test`: runs (or reaches) it and lists its tools.
    func testMcpServer(_ id: String) async throws -> McpTestResult
    /// `PATCH /api/connectors/mcp/:id/tools`: a tool on or off, or how it asks.
    func setMcpTool(_ id: String, tool: String, enabled: Bool?, ask: String?) async throws
    /// `POST /api/connectors/:id/held`: Confirm or Discard what a phone asked for; `at` is the change shown.
    func decideHeld(_ id: String, confirm: Bool, at: String) async throws
}

extension ConnectorHub {
    /// Stand-ins that don't do folders.
    func addFolder(_ path: String, write: Bool) async throws { throw HubClient.Failure(message: "No folders here.") }
    func removeFolder(_ id: String) async throws { throw HubClient.Failure(message: "No folders here.") }
    /// Stand-ins that don't do MCP servers.
    func addMcpServer(_ draft: McpDraft) async throws -> HubConnector { throw HubClient.Failure(message: "No MCP servers here.") }
    func editMcpServer(_ id: String, _ draft: McpDraft) async throws -> HubConnector { throw HubClient.Failure(message: "No MCP servers here.") }
    func testMcpServer(_ id: String) async throws -> McpTestResult { throw HubClient.Failure(message: "No MCP servers here.") }
    func setMcpTool(_ id: String, tool: String, enabled: Bool?, ask: String?) async throws { throw HubClient.Failure(message: "No MCP servers here.") }
    /// Stand-ins that hold nothing for a phone.
    func decideHeld(_ id: String, confirm: Bool, at: String) async throws { throw HubClient.Failure(message: "Nothing is waiting.") }

    /// A built-in's tokens: no install.
    func putSecrets(_ id: String, _ values: [String: String?]) async throws {
        try await putSecrets(id, values, install: nil)
    }
}

/// The hub said no, in its own words (a 400 for a bad address, a 403).
struct ConnectorHubRefusal: Error, Equatable {
    let status: Int
    let message: String
}

/// Where tokens are kept on this Mac. A protocol so tests never touch the real Keychain.
protocol ConnectorTokenStore: Sendable {
    func token(_ account: String) -> String?
    /// Whether one is there, without reading it.
    func has(_ account: String) -> Bool
    @discardableResult func save(_ value: String, _ account: String) -> Bool
    @discardableResult func delete(_ account: String) -> Bool
    /// Every account name kept, never the values.
    func accounts() -> [String]
}

/// Config set in this app for connectors with a token (addresses, never tokens), kept so the
/// hub gets it again with the tokens when it starts.
protocol ConnectorConfigStore: Sendable {
    func config(_ id: String) -> [String: String]
    func setConfig(_ values: [String: String], _ id: String)
}

/// UserDefaults, `connectors.config.<id>`.
struct DefaultsConnectorConfig: ConnectorConfigStore {
    static func key(_ id: String) -> String { "connectors.config.\(id)" }
    func config(_ id: String) -> [String: String] {
        UserDefaults.standard.dictionary(forKey: Self.key(id))?.compactMapValues { $0 as? String } ?? [:]
    }
    func setConfig(_ values: [String: String], _ id: String) {
        if values.isEmpty { UserDefaults.standard.removeObject(forKey: Self.key(id)) } else { UserDefaults.standard.set(values, forKey: Self.key(id)) }
    }
}

/// The login Keychain, service `com.nefarith.connectors`. A token saved before accounts existed
/// (`<id>.<key>`) is moved to its `default` account (`<id>.default.<key>`) the first time it's read.
struct KeychainConnectorTokens: ConnectorTokenStore {
    func token(_ account: String) -> String? {
        if let value = Keychain.read(account, service: ConnectorTokens.service) { return value }
        guard let legacy = ConnectorTokens.legacy(account), let value = Keychain.read(legacy, service: ConnectorTokens.service) else { return nil }
        if Keychain.write(value, for: account, service: ConnectorTokens.service) { Keychain.delete(legacy, service: ConnectorTokens.service) }
        return value
    }
    func has(_ account: String) -> Bool {
        Keychain.exists(account, service: ConnectorTokens.service)
            || ConnectorTokens.legacy(account).map { Keychain.exists($0, service: ConnectorTokens.service) } == true
    }
    func save(_ value: String, _ account: String) -> Bool { Keychain.write(value, for: account, service: ConnectorTokens.service) }
    func delete(_ account: String) -> Bool {
        let gone = Keychain.delete(account, service: ConnectorTokens.service)
        if let legacy = ConnectorTokens.legacy(account) { Keychain.delete(legacy, service: ConnectorTokens.service) }
        return gone
    }
    func accounts() -> [String] { Keychain.accounts(service: ConnectorTokens.service) }
}

/// One connector's stored tokens, ready to send.
struct ConnectorPush: Equatable, Sendable {
    let id: String
    let values: [String: String]
    /// Where they're kept, when that isn't the id (a connector from a file: `<id>~<install>`).
    var keychainID: String? = nil

    var storedAs: String { keychainID ?? id }
    /// The install it was kept for (`<id>~<install>`), sent with it so the hub takes it only for that one.
    var install: String? { keychainID.flatMap { $0.split(separator: "~", maxSplits: 1).dropFirst().first.map(String.init) } }
}

enum ConnectorTokens {
    static let service = "com.nefarith.connectors"

    /// The account a connector without sign-in has, and where its hand-typed tokens and client
    /// secret live.
    nonisolated static let defaultAccount = "default"

    /// The Keychain account for one value: `<connector id>.<account>.<key>`, e.g.
    /// `anilist.default.token` or `gmail.1234567.refresh_token`.
    nonisolated static func account(_ id: String, _ key: String, account: String = defaultAccount) -> String { "\(id).\(account).\(key)" }

    /// Where a `default` value was kept before accounts: `<id>.<key>`.
    nonisolated static func legacy(_ name: String) -> String? {
        let parts = name.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 3, parts[1] == Substring(defaultAccount) else { return nil }
        return "\(parts[0]).\(parts[2])"
    }

    /// `<id>.<account>.<key>` read back. The id has no dots and the key has none, so the account
    /// is everything between.
    nonisolated static func parse(_ name: String) -> (id: String, account: String, key: String)? {
        guard let first = name.firstIndex(of: "."), let last = name.lastIndex(of: "."), first < last else { return nil }
        let id = String(name[..<first]), key = String(name[name.index(after: last)...])
        let account = String(name[name.index(after: first)..<last])
        guard !id.isEmpty, !key.isEmpty, !account.isEmpty else { return nil }
        return (id, account, key)
    }

    /// What a push sends: for each connector the hub lists, the tokens stored here for the keys
    /// it asks for. Connectors the hub doesn't list and keys it doesn't know are left alone.
    nonisolated static func pushPlan(_ list: ConnectorList, store: some ConnectorTokenStore) -> [ConnectorPush] {
        list.connectors.compactMap { connector in
            var values: [String: String] = [:]
            // An OAuth connector's access tokens go per account (ConnectorAccounts); only its client secret goes here.
            for secret in connector.auth.isOAuth ? connector.clientSecrets : connector.secrets {
                if let token = store.token(account(connector.keychainID, secret.key)) { values[secret.key] = token }
            }
            guard !values.isEmpty else { return nil }
            return ConnectorPush(id: connector.id, values: values, keychainID: connector.isFromFile ? connector.keychainID : nil)
        }
    }

    /// Where the installs of files this Mac has seen are kept, `[install: hub id]`, in the config store.
    nonisolated static let seenInstallsKey = "~installs"

    /// What to delete for files the hub says were removed: only installs this Mac saw on that same hub
    /// (`seen`), and only their own Keychain items. An install it merely doesn't see is left alone.
    nonisolated static func removedPluginTokens(
        _ list: ConnectorList, store: some ConnectorTokenStore, seen: [String: String]
    ) -> (accounts: [String], installs: [ConnectorList.Removed]) {
        guard let hub = list.hub, !hub.isEmpty else { return ([], []) }
        let live = Set(list.connectors.compactMap { $0.plugin?.install })
        let gone = list.removed.filter { seen[$0.install] == hub && !live.contains($0.install) }
        guard !gone.isEmpty else { return ([], []) }
        let ids = Set(gone.map(\.keychainID))
        let accounts = store.accounts().filter { name in parse(name).map { ids.contains($0.id) } ?? false }
        return (accounts, gone)
    }

    /// Config kept here that the hub doesn't hold yet: for connectors with a token, keys it
    /// lists, values it doesn't already have as saved.
    nonisolated static func configPlan(_ list: ConnectorList, configs: some ConnectorConfigStore) -> [ConnectorPush] {
        list.connectors.compactMap { connector in
            guard connector.configHere else { return nil }
            let kept = configs.config(connector.keychainID)
            var values: [String: String] = [:]
            for field in connector.config {
                guard let value = kept[field.key], !value.isEmpty else { continue }
                if field.value == value && field.source == "saved" { continue }
                values[field.key] = value
            }
            return values.isEmpty ? nil : ConnectorPush(id: connector.id, values: values)
        }
    }

    /// Sends the config kept here, then every stored token the hub asks for. The hub keeps
    /// tokens in memory only, so this runs each time it starts. Each token is looked up again
    /// right before it's sent, so one removed meanwhile isn't. Returns the connectors whose
    /// tokens it took.
    @discardableResult
    nonisolated static func pushStored(
        hub: some ConnectorHub, store: some ConnectorTokenStore, configs: (any ConnectorConfigStore)? = nil, list: ConnectorList? = nil
    ) async -> [String] {
        let known: ConnectorList
        if let list { known = list } else if let fetched = try? await hub.list() { known = fetched } else { return [] }
        if let configs {
            for push in configPlan(known, configs: configs) { try? await hub.setConfig(push.id, push.values) }
        }
        var sent: [String] = []
        for push in pushPlan(known, store: store) {
            var values: [String: String?] = [:]
            for key in push.values.keys {
                if let token = store.token(account(push.storedAs, key)) { values[key] = token }
            }
            guard !values.isEmpty, (try? await hub.putSecrets(push.id, values, install: push.install)) != nil else { continue }
            sent.append(push.id)
        }
        return sent
    }
}

/// The master switch as Settings shows it. Like "Let her control apps and windows": a hub
/// started with NEF_CONNECTORS=0 keeps it off whatever is chosen here.
struct ConnectorMasterState: Equatable {
    var on: Bool
    /// The hub's environment holds it off; the switch can't change it.
    var locked: Bool
    var note: String

    /// `pending` is a choice made here that the hub hasn't confirmed yet.
    nonisolated static func from(enabled: Bool, source: String, pending: Bool? = nil) -> ConnectorMasterState {
        if source == "env" && !enabled {
            return ConnectorMasterState(on: false, locked: true, note: "Turned off for this hub.")
        }
        let on = pending ?? enabled
        return ConnectorMasterState(
            on: on, locked: false,
            note: on ? "Each connector still has its own switch." : "They can't read from any connector.")
    }
}

/// The hub's connectors for Settings and setup: the list, the master switch, each connector's
/// switch and the tokens kept in this Mac's Keychain. Refetched on the hub's `connectors` event.
@MainActor
@Observable
final class ConnectorsModel {
    enum Load: Equatable { case idle, loading, loaded, unreachable }

    private(set) var list: ConnectorList?
    private(set) var load: Load = .idle
    /// A short line when the last change didn't go through.
    private(set) var problem: String?
    /// Accounts with a token in the Keychain. Only whether one is there; never the value.
    private(set) var stored: Set<String> = []
    /// Each connector's last Check from here: nil while it runs.
    private(set) var checks: [String: ConnectorCheck?] = [:]
    private var pendingMaster: Bool?
    private var pendingEnabled: [String: Bool] = [:]
    private var pendingChanges: [String: Bool] = [:]
    private var pendingAskFirst: [String: Bool] = [:]
    private var generation = 0
    /// Bumped on every token removal, so a push already under way can take it back.
    private var removals = 0

    @ObservationIgnored let hub: any ConnectorHub
    @ObservationIgnored let store: any ConnectorTokenStore
    @ObservationIgnored let configs: any ConnectorConfigStore
    /// Sign-in, refresh and sign-out for OAuth connectors.
    let accounts: ConnectorAccounts
    /// Apple Calendar's EventKit side: access, and the hub's `calendar` requests.
    let calendar = AppleCalendar()
    /// Where this Mac is, for Weather: access, and the hub's `location` requests.
    let location = MacLocation()

    init(
        hub: any ConnectorHub = LiveConnectorHub(),
        store: any ConnectorTokenStore = KeychainConnectorTokens(),
        configs: any ConnectorConfigStore = DefaultsConnectorConfig(),
        accounts: ConnectorAccounts? = nil
    ) {
        self.hub = hub
        self.store = store
        self.configs = configs
        self.accounts = accounts ?? ConnectorAccounts(hub: hub, store: store)
        self.accounts.changed = { [weak self] in await self?.refresh() }
        location.onAccessChange = { [weak self] in
            Task { await self?.recheckWeather() }
        }
    }

    /// Location access changed: Weather's Check makes the hub look again now, rather than keep a
    /// remembered "no answer" for ten minutes.
    private func recheckWeather() async {
        guard let weather = list?.connectors.first(where: { $0.usesMacLocation }), isEnabled(weather) else { return }
        await check(weather)
    }

    func connector(_ id: String) -> HubConnector? { list?.connectors.first { $0.id == id } }

    /// This Mac's Calendar access, for the connector that reads the Calendar app; nil for the others.
    func calendarAccess(_ connector: HubConnector) -> CalendarAccess? {
        connector.readsMacCalendar ? calendar.access : nil
    }

    func allowsChanges(_ connector: HubConnector) -> Bool { pendingChanges[connector.id] ?? connector.allowChanges }

    /// Confirm or Discard what a phone asked for (HubConnector.held). Throws the hub's words, for the card.
    func decideHeld(_ connector: HubConnector, confirm: Bool) async throws {
        guard let held = connector.held else { return }
        defer { Task { await refresh() } }
        do {
            try await hub.decideHeld(connector.id, confirm: confirm, at: held.at)
        } catch let refusal as ConnectorHubRefusal {
            throw HubClient.Failure(message: refusal.message)
        }
    }

    /// "Allow changes": drafts and writes may run. Only this app can turn it on.
    func setAllowChanges(_ connector: HubConnector, _ on: Bool) async {
        pendingChanges[connector.id] = on
        defer { pendingChanges[connector.id] = nil }
        do {
            try await hub.setAllowChanges(connector.id, on)
            problem = nil
        } catch let refusal as ConnectorHubRefusal {
            problem = refusal.message
        } catch {
            problem = "Couldn't change that. Try again."
        }
        await refresh()
    }

    func asksFirst(_ connector: HubConnector) -> Bool { pendingAskFirst[connector.id] ?? connector.askFirst }

    /// "Ask me first": changes are read back and wait for a yes. Off, a change they ask for runs at once.
    /// Only this app can turn it off.
    func setAskFirst(_ connector: HubConnector, _ on: Bool) async {
        pendingAskFirst[connector.id] = on
        defer { pendingAskFirst[connector.id] = nil }
        do {
            try await hub.setAskFirst(connector.id, on)
            problem = nil
        } catch let refusal as ConnectorHubRefusal {
            problem = refusal.message
        } catch {
            problem = "Couldn't change that. Try again."
        }
        await refresh()
    }

    /// Files: a folder picked in the open panel, for reading or also writing. The hub checks it (not the
    /// whole disk, the home folder, ~/Library, a hidden folder or Nefarith's own) and keeps its real path.
    func addFolder(_ url: URL, write: Bool) async {
        do {
            try await hub.addFolder(url.path(percentEncoded: false), write: write)
            problem = nil
        } catch let refusal as ConnectorHubRefusal {
            problem = refusal.message
        } catch {
            problem = "Couldn't reach the hub, so the folder wasn't added. Start it and try again."
        }
        await refresh()
    }

    /// Files: she can't reach this folder any more. Its files aren't touched.
    func removeFolder(_ folder: HubConnector.Folder) async {
        do {
            try await hub.removeFolder(folder.id)
            problem = nil
        } catch {
            problem = "Couldn't reach the hub, so “\(folder.name)” is still there. Try again."
        }
        await refresh()
    }

    func signOut(_ connector: HubConnector, _ account: String) async {
        problem = await accounts.signOut(connector, account)
    }

    /// The hub's `connectors` event: refetch, and refresh an account's token when it asks.
    func hubEvent(refresh account: String?, id: String?) async {
        await refresh()
        if let account, let id { await accounts.hubAsksRefresh(list, id: id, account: account) }
    }

    var master: ConnectorMasterState? {
        guard let m = list?.master else { return nil }
        return .from(enabled: m.enabled, source: m.source, pending: pendingMaster)
    }

    func isEnabled(_ connector: HubConnector) -> Bool { pendingEnabled[connector.id] ?? connector.enabled }

    func isStored(_ connector: HubConnector, _ secret: HubConnector.Secret) -> Bool {
        stored.contains(ConnectorTokens.account(connector.keychainID, secret.key))
    }

    func refresh() async {
        generation += 1
        let gen = generation
        if list == nil { load = .loading }
        do {
            let fresh = try await hub.list()
            guard gen == generation else { return }
            apply(fresh)
        } catch {
            guard gen == generation else { return }
            list = nil
            load = .unreachable
        }
    }

    /// The hub just came up (or came back): it has no tokens yet, so send the kept config and the
    /// stored tokens, then show it. A token removed while that was under way is cleared again.
    func hubConnected() async {
        let fresh = try? await hub.list()
        let before = removals
        let sent = await ConnectorTokens.pushStored(hub: hub, store: store, configs: configs, list: fresh)
        if let fresh { await accounts.hubConnected(fresh) }
        if removals != before, let fresh {
            for connector in fresh.connectors where sent.contains(connector.id) {
                let gone = connector.secrets.filter { !store.has(ConnectorTokens.account(connector.keychainID, $0.key)) }
                guard !gone.isEmpty else { continue }
                try? await hub.putSecrets(
                    connector.id, Dictionary(uniqueKeysWithValues: gone.map { ($0.key, String?.none) }), install: connector.plugin?.install)
            }
        }
        await refresh()
    }

    /// An address for a connector with a token: sent as the app, kept here so the hub gets it
    /// again when it starts. "" clears it. A value the hub refuses isn't kept.
    @discardableResult
    func saveConfig(_ connector: HubConnector, _ field: HubConnector.Field, _ value: String) async -> Bool {
        let clean = value.trimmingCharacters(in: .whitespacesAndNewlines)
        var kept = configs.config(connector.keychainID)
        do {
            try await hub.setConfig(connector.id, [field.key: clean])
            problem = nil
        } catch let refusal as ConnectorHubRefusal where refusal.status == 400 || refusal.status == 403 {
            problem = refusal.message
            return false
        } catch {
            problem = "Saved here. The hub gets it when it's running."
        }
        if clean.isEmpty { kept[field.key] = nil } else { kept[field.key] = clean }
        configs.setConfig(kept, connector.keychainID)
        await refresh()
        return true
    }

    func setMaster(_ on: Bool) async {
        pendingMaster = on
        defer { pendingMaster = nil }
        do {
            try await hub.setMaster(on)
            problem = nil
        } catch {
            problem = "The hub didn't take that. Try again."
        }
        await refresh()
    }

    func isChecking(_ connector: HubConnector) -> Bool {
        if case .some(.none) = checks[connector.id] { return true }
        return false
    }

    func checkResult(_ connector: HubConnector) -> ConnectorCheck? { checks[connector.id] ?? nil }

    /// Runs the hub's check and keeps what it said until the next one, or a switch.
    func check(_ connector: HubConnector) async {
        guard !isChecking(connector) else { return }
        checks[connector.id] = .some(nil)
        let result: ConnectorCheck
        do {
            result = try await hub.check(connector.id)
        } catch {
            result = ConnectorCheck(ok: false, error: "Couldn't reach the hub.")
        }
        checks[connector.id] = .some(result)
        await refresh()
    }

    func setEnabled(_ connector: HubConnector, _ on: Bool) async {
        checks[connector.id] = nil
        pendingEnabled[connector.id] = on
        defer { pendingEnabled[connector.id] = nil }
        do {
            try await hub.setEnabled(connector.id, on)
            problem = nil
        } catch {
            problem = "Couldn't turn \(connector.name) \(on ? "on" : "off"). Try again."
        }
        await refresh()
    }

    /// Kept in the Keychain first, then sent. If the hub isn't up, it gets it when it starts.
    @discardableResult
    func saveToken(_ connector: HubConnector, _ secret: HubConnector.Secret, _ value: String) async -> Bool {
        let token = value.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !token.isEmpty else { return false }
        let account = ConnectorTokens.account(connector.keychainID, secret.key)
        guard store.save(token, account) else {
            problem = "Couldn't save that in the Keychain."
            return false
        }
        stored.insert(account)
        do {
            try await hub.putSecrets(connector.id, [secret.key: token], install: connector.plugin?.install)
            problem = nil
        } catch let refusal as ConnectorHubRefusal {
            problem = refusal.message
        } catch {
            problem = "Saved here. The hub gets it when it's running."
        }
        await refresh()
        return true
    }

    /// Removed from the Keychain and cleared on the hub.
    func clearToken(_ connector: HubConnector, _ secret: HubConnector.Secret) async {
        let account = ConnectorTokens.account(connector.keychainID, secret.key)
        guard store.delete(account) else {
            problem = "Couldn't remove it from the Keychain. Try again."
            return
        }
        removals += 1
        stored.remove(account)
        do {
            try await hub.putSecrets(connector.id, [secret.key: nil], install: connector.plugin?.install)
            problem = nil
        } catch {
            // With the hub down there's nothing to clear: it starts with no tokens.
            problem = load == .loaded ? "Removed here. The hub forgets it when it restarts." : nil
        }
        await refresh()
    }

    // MARK: Connectors from a file

    /// What a file reaches, once the hub has checked it; nil until one is picked.
    private(set) var manifest: ManifestPick?
    /// Adding or removing is under way.
    private(set) var manifestBusy = false

    /// A picked manifest file, and what the hub made of it.
    struct ManifestPick: Equatable {
        let fileName: String
        let text: String
        var preview: ManifestPreview?
        /// What's wrong with it, one line each, in the hub's words.
        var problems: [String] = []
    }

    /// Files past this aren't read (the hub takes 64 KB).
    static let manifestMaxBytes = 256 * 1024

    /// Reads the picked file and asks the hub what it reaches. Nothing is added yet.
    func pickManifest(_ url: URL) async {
        let name = url.lastPathComponent
        guard let data = try? Data(contentsOf: url, options: .mappedIfSafe) else {
            manifest = ManifestPick(fileName: name, text: "", problems: ["Couldn't read that file."])
            return
        }
        guard data.count <= Self.manifestMaxBytes, let text = String(data: data, encoding: .utf8) else {
            manifest = ManifestPick(fileName: name, text: "", problems: [data.count > Self.manifestMaxBytes ? "That file is too large to be a manifest." : "That file isn't text."])
            return
        }
        await checkManifest(fileName: name, text: text)
    }

    func checkManifest(fileName: String, text: String) async {
        manifestBusy = true
        defer { manifestBusy = false }
        do {
            let preview = try await hub.checkManifest(text)
            manifest = ManifestPick(fileName: fileName, text: text, preview: preview)
        } catch let refusal as ConnectorHubRefusal {
            manifest = ManifestPick(fileName: fileName, text: text, problems: refusal.message.split(separator: "\n").map(String.init))
        } catch {
            manifest = ManifestPick(fileName: fileName, text: text, problems: ["Couldn't reach the hub. Start it and try again."])
        }
    }

    func cancelManifest() { manifest = nil }

    /// Adds the checked file (off). Returns its id when it's in.
    @discardableResult
    func addManifest() async -> String? {
        guard let pick = manifest, let preview = pick.preview else { return nil }
        manifestBusy = true
        defer { manifestBusy = false }
        do {
            try await hub.addManifest(pick.text)
            manifest = nil
            problem = nil
            await refresh()
            return preview.id
        } catch let refusal as ConnectorHubRefusal {
            manifest?.preview = nil
            manifest?.problems = refusal.message.split(separator: "\n").map(String.init)
        } catch {
            manifest?.problems = ["Couldn't reach the hub. Start it and try again."]
        }
        return nil
    }

    /// Removes a connector added from a file: its tokens and address leave this Mac too.
    @discardableResult
    func remove(_ connector: HubConnector) async -> Bool {
        guard connector.isFromFile else { return false }
        manifestBusy = true
        defer { manifestBusy = false }
        do {
            try await hub.removeConnector(connector.id)
        } catch let refusal as ConnectorHubRefusal {
            problem = refusal.message
            return false
        } catch {
            problem = "Couldn't reach the hub, so \(connector.name) is still there. Try again."
            return false
        }
        for secret in connector.secrets { store.delete(ConnectorTokens.account(connector.keychainID, secret.key)) }
        configs.setConfig([:], connector.keychainID)
        checks[connector.id] = nil
        problem = nil
        await refresh()
        return true
    }

    // MARK: MCP servers

    /// Saving, editing or testing an MCP server is under way.
    private(set) var mcpBusy = false
    /// The last Test of each server from here (nil while it runs).
    private(set) var mcpTests: [String: McpTestResult?] = [:]
    /// Why the add or edit form couldn't save, in the hub's words.
    private(set) var mcpProblem: String?

    func clearMcpProblem() { mcpProblem = nil }
    func isTestingMcp(_ connector: HubConnector) -> Bool { mcpTests.keys.contains(connector.id) && mcpTests[connector.id] == .some(nil) }
    func mcpTest(_ connector: HubConnector) -> McpTestResult? { mcpTests[connector.id] ?? nil }

    /// Saves a new server (off, never run), then keeps each secret value in the Keychain and sends it.
    /// Returns its id once it's in.
    @discardableResult
    func addMcpServer(_ draft: McpDraft) async -> String? {
        mcpBusy = true
        defer { mcpBusy = false }
        do {
            let connector = try await hub.addMcpServer(draft)
            mcpProblem = nil
            await keepMcpSecrets(connector, draft)
            await refresh()
            return connector.id
        } catch let refusal as ConnectorHubRefusal {
            mcpProblem = refusal.message
        } catch {
            mcpProblem = "Couldn't reach the hub. Start it and try again."
        }
        return nil
    }

    /// Saves a change to a server. A secret left empty keeps the value already in the Keychain.
    @discardableResult
    func editMcpServer(_ connector: HubConnector, _ draft: McpDraft) async -> Bool {
        mcpBusy = true
        defer { mcpBusy = false }
        do {
            let fresh = try await hub.editMcpServer(connector.id, draft)
            mcpProblem = nil
            // Names that went: their values leave this Mac too. A header's value was set for one host: when
            // the address moves to another, it goes (the hub drops it too) unless a new one was typed.
            let kept = Set(draft.secretNames.map(draft.key))
            let hostMoved = Self.mcpHost(connector.mcp?.url ?? "") != Self.mcpHost(draft.url.trimmingCharacters(in: .whitespaces))
            for secret in connector.secrets where !kept.contains(secret.key) || (hostMoved && secret.key.hasPrefix("header_")) {
                store.delete(ConnectorTokens.account(connector.keychainID, secret.key))
            }
            await keepMcpSecrets(fresh, draft)
            mcpTests[connector.id] = nil
            await refresh()
            return true
        } catch let refusal as ConnectorHubRefusal {
            mcpProblem = refusal.message
        } catch {
            mcpProblem = "Couldn't reach the hub. Start it and try again."
        }
        return false
    }

    /// An address's host and port, as the hub compares them ("" for none).
    static func mcpHost(_ url: String) -> String {
        guard let parts = URLComponents(string: url), let host = parts.host?.lowercased(), !host.isEmpty else { return "" }
        return parts.port.map { "\(host):\($0)" } ?? host
    }

    private func keepMcpSecrets(_ connector: HubConnector, _ draft: McpDraft) async {
        for field in draft.secrets {
            let name = field.name.trimmingCharacters(in: .whitespaces)
            guard !name.isEmpty, !field.value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { continue }
            let key = draft.key(name)
            let secret = connector.secrets.first { $0.key == key } ?? HubConnector.Secret(key: key, label: name, help: nil, set: false, source: nil, envName: nil)
            await saveToken(connector, secret, field.value)
        }
    }

    /// Runs (or reaches) the server and lists its tools.
    func testMcp(_ connector: HubConnector) async {
        mcpTests[connector.id] = .some(nil)
        do {
            mcpTests[connector.id] = try await hub.testMcpServer(connector.id)
        } catch {
            mcpTests[connector.id] = McpTestResult(ok: false, error: "Couldn't reach the hub. Start it and try again.")
        }
        await refresh()
    }

    /// A tool on or off, or how it asks ("auto", "always", "never").
    func setMcpTool(_ connector: HubConnector, _ tool: Mcp.Tool, enabled: Bool? = nil, ask: String? = nil) async {
        do {
            try await hub.setMcpTool(connector.id, tool: tool.name, enabled: enabled, ask: ask)
            problem = nil
        } catch let refusal as ConnectorHubRefusal {
            problem = refusal.message
        } catch {
            problem = "Couldn't reach the hub. Try again."
        }
        await refresh()
    }

    private func apply(_ fresh: ConnectorList) {
        if fresh != list { list = fresh }
        load = .loaded
        sweepRemoved(fresh)
        var kept = Set<String>()
        for connector in fresh.connectors {
            for secret in connector.auth.isOAuth ? connector.clientSecrets : connector.secrets {
                let account = ConnectorTokens.account(connector.keychainID, secret.key)
                if store.has(account) { kept.insert(account) }
            }
        }
        if kept != stored { stored = kept }
    }
}

extension ConnectorsModel {
    /// Notes which hub each file's install was seen on, then deletes the kept tokens and address of
    /// installs that hub says were removed. Nothing else is deleted: a file this Mac doesn't see (another
    /// hub, an older list) keeps its tokens.
    fileprivate func sweepRemoved(_ fresh: ConnectorList) {
        guard let hubID = fresh.hub, !hubID.isEmpty else { return }
        var seen = configs.config(ConnectorTokens.seenInstallsKey)
        var changed = false
        for connector in fresh.connectors {
            guard let install = connector.plugin?.install, seen[install] == nil else { continue }
            seen[install] = hubID
            changed = true
        }
        let plan = ConnectorTokens.removedPluginTokens(fresh, store: store, seen: seen)
        var failed = Set<String>()
        for name in plan.accounts where !store.delete(name) {
            if let parsed = ConnectorTokens.parse(name) { failed.insert(parsed.id) }
        }
        for removed in plan.installs where !failed.contains(removed.keychainID) {
            configs.setConfig([:], removed.keychainID)
            seen[removed.install] = nil
            changed = true
        }
        if changed { configs.setConfig(seen, ConnectorTokens.seenInstallsKey) }
    }
}

/// The hub's connector routes over HTTP.
struct LiveConnectorHub: ConnectorHub {
    func list() async throws -> ConnectorList {
        let request = URLRequest.hub("api/connectors", timeout: 4)
        let (data, response) = try await URLSession.shared.data(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw HubClient.Failure(message: "The hub didn't list its connectors.") }
        return try JSONDecoder().decode(ConnectorList.self, from: data)
    }

    func putSecrets(_ id: String, _ values: [String: String?], install: String?) async throws {
        let body: [String: Any] = values.mapValues { $0.map { $0 as Any } ?? NSNull() }
        // Also sent on its own whenever the hub starts (tokens live in its memory).
        try await send("PUT", "api/connectors/\(id)/secrets", body, query: install.map { [URLQueryItem(name: "install", value: $0)] } ?? [])
    }

    func setEnabled(_ id: String, _ on: Bool) async throws {
        try await send("PATCH", "api/connectors/\(id)", ["enabled": on])
    }

    func setConfig(_ id: String, _ values: [String: String]) async throws {
        try await send("PATCH", "api/connectors/\(id)", ["config": values])
    }

    func setMaster(_ on: Bool) async throws {
        try await send("PATCH", "api/settings", ["connectors": on ? "on" : "off"])
    }

    func putAccountSecrets(_ id: String, _ account: String, _ values: [String: String?]) async throws -> String {
        let body: [String: Any] = values.mapValues { $0.map { $0 as Any } ?? NSNull() }
        let data = try await send("PUT", "api/connectors/\(id)/accounts/\(account)/secrets", body, timeout: 15)
        return Self.accountID(data) ?? account
    }

    func deleteAccount(_ id: String, _ account: String) async throws {
        try await send("DELETE", "api/connectors/\(id)/accounts/\(account)", nil)
    }

    func setAllowChanges(_ id: String, _ on: Bool) async throws {
        try await send("PATCH", "api/connectors/\(id)", ["allowChanges": on])
    }

    func setAskFirst(_ id: String, _ on: Bool) async throws {
        try await send("PATCH", "api/connectors/\(id)", ["askFirst": on])
    }

    func checkManifest(_ text: String) async throws -> ManifestPreview {
        let data = try await send("POST", "api/connectors/manifests/check", ["manifest": text], timeout: 8)
        struct Answer: Decodable { let preview: ManifestPreview }
        return try JSONDecoder().decode(Answer.self, from: data).preview
    }

    func addManifest(_ text: String) async throws {
        try await send("POST", "api/connectors/manifests", ["manifest": text], timeout: 8)
    }

    func removeConnector(_ id: String) async throws {
        try await send("DELETE", "api/connectors/\(id)", nil)
    }

    func decideHeld(_ id: String, confirm: Bool, at: String) async throws {
        try await send("POST", "api/connectors/\(id)/held", ["confirm": confirm, "at": at])
    }

    func addFolder(_ path: String, write: Bool) async throws {
        try await send("POST", "api/mac/files/folders", ["path": path, "mode": write ? "write" : "read"])
    }

    func removeFolder(_ id: String) async throws {
        try await send("DELETE", "api/connectors/files/folders/\(id)", nil)
    }

    func addMcpServer(_ draft: McpDraft) async throws -> HubConnector {
        let data = try await send("POST", "api/connectors/mcp", draft.body, timeout: 8)
        return try JSONDecoder().decode(HubConnector.self, from: data)
    }

    func editMcpServer(_ id: String, _ draft: McpDraft) async throws -> HubConnector {
        let data = try await send("PUT", "api/connectors/mcp/\(id)", draft.body, timeout: 8)
        return try JSONDecoder().decode(HubConnector.self, from: data)
    }

    func testMcpServer(_ id: String) async throws -> McpTestResult {
        // A first run through npx can download the server: give it time.
        var request = URLRequest(url: Services.hubURL.appending(path: "api/connectors/mcp/\(id)/test"), timeoutInterval: 90)
        request.httpMethod = "POST"
        request.setValue("macos", forHTTPHeaderField: "x-nef-client")
        request.addLocalToken()
        let (data, response) = try await URLSession.shared.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        if status == 200 {
            let server = (json?["server"] as? [String: Any]).map { Mcp.Server(name: $0["name"] as? String ?? "", version: $0["version"] as? String ?? "") }
            return McpTestResult(
                ok: true, server: server,
                toolCount: (json?["tools"] as? [Any])?.count ?? 0,
                resources: (json?["resources"] as? [Any])?.count ?? 0,
                prompts: (json?["prompts"] as? [Any])?.count ?? 0
            )
        }
        if let said = json?["error"] as? String, !said.isEmpty { return McpTestResult(ok: false, error: said) }
        throw HubClient.Failure(message: "The hub didn't test it (\(status)).")
    }

    func setMcpTool(_ id: String, tool: String, enabled: Bool?, ask: String?) async throws {
        var body: [String: Any] = ["tool": tool]
        if let enabled { body["enabled"] = enabled }
        if let ask { body["ask"] = ask }
        try await send("PATCH", "api/connectors/mcp/\(id)/tools", body)
    }

    /// The account id in a PUT's answer: `{account: "123"}` or `{account: {account: "123"}}`.
    static func accountID(_ data: Data) -> String? {
        guard let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return nil }
        if let id = json["account"] as? String, !id.isEmpty { return id }
        if let nested = json["account"] as? [String: Any], let id = nested["account"] as? String, !id.isEmpty { return id }
        return nil
    }

    func check(_ id: String) async throws -> ConnectorCheck {
        // A check can wait on the service for up to 10 s.
        var request = URLRequest.hub("api/connectors/\(id)/check", timeout: 15)
        request.httpMethod = "POST"
        let (data, response) = try await URLSession.shared.data(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw HubClient.Failure(message: "The hub didn't check it.") }
        return try JSONDecoder().decode(ConnectorCheck.self, from: data)
    }

    /// The secrets route, and config on a connector with a token, take only the native client:
    /// `x-nef-client: macos` and no Origin (URLSession adds none).
    @discardableResult
    private func send(_ method: String, _ path: String, _ body: [String: Any]?, timeout: TimeInterval = 5, query: [URLQueryItem] = []) async throws -> Data {
        let url = Services.hubURL.appending(path: path)
        var request = URLRequest(url: query.isEmpty ? url : url.appending(queryItems: query), timeoutInterval: timeout)
        request.httpMethod = method
        request.setValue("macos", forHTTPHeaderField: "x-nef-client")
        request.addLocalToken()
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        let (data, response) = try await URLSession.shared.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
            let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
            // A manifest file's problems come as a list: one per line.
            if let errors = json?["errors"] as? [String], !errors.isEmpty, status == 400 || status == 409 {
                throw ConnectorHubRefusal(status: status, message: errors.joined(separator: "\n"))
            }
            let said = json?["error"] as? String
            if let said, !said.isEmpty, status == 400 || status == 403 || status == 409 {
                throw ConnectorHubRefusal(status: status, message: said.hasSuffix(".") ? said : "\(said).")
            }
            throw HubClient.Failure(message: "The hub didn't take that (\(status)).")
        }
        return data
    }
}
