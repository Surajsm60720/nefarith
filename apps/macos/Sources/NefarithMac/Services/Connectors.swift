import Foundation
import Observation

/// One connector as the hub lists it (`GET /api/connectors`, docs/apps/connectors.md). Never
/// carries a token: only whether each one is set, and where from.
struct HubConnector: Decodable, Sendable, Identifiable, Equatable {
    struct Secret: Decodable, Sendable, Equatable, Identifiable {
        let key: String
        let label: String
        let help: String?
        let set: Bool
        /// "mac", "env" or nil.
        let source: String?
        let envName: String?
        var id: String { key }
    }

    /// One config value (an address). For a connector with a token it's set only from this app
    /// or the hub's environment: a page can't change where the token goes.
    struct Field: Decodable, Sendable, Equatable, Identifiable {
        let key: String
        let label: String
        /// "url" or "text".
        let type: String
        let placeholder: String?
        let required: Bool
        let value: String
        /// "saved", "env" or nil.
        let source: String?
        let envName: String?
        var id: String { key }
    }

    /// Something it can do. Only `read` runs for now.
    struct Action: Decodable, Sendable, Equatable, Identifiable {
        let id: String
        /// read, draft, write-local or outward.
        let tier: String
        let description: String
    }

    let id: String
    let name: String
    let blurb: String
    let enabled: Bool
    /// master_off, off, needs_secret, needs_config, error, ready.
    let status: String
    let statusText: String
    let secrets: [Secret]
    var config: [Field] = []
    var actions: [Action] = []
    /// ISO 8601, when she last read from it.
    var lastUsedAt: String?
    /// The last failed call or check, already cleaned of tokens by the hub.
    var lastError: String?

    /// Its config is set here (or by the hub's environment), never from a page.
    var configHere: Bool { !secrets.isEmpty }

    /// What she can look up: the read actions.
    var reads: [Action] { actions.filter { $0.tier == "read" } }

    /// The last error, unless the status line already says it.
    var lastErrorLine: String? {
        guard let lastError, !lastError.isEmpty else { return nil }
        if status == "error", statusText.trimmingCharacters(in: .whitespaces) == lastError.trimmingCharacters(in: .whitespaces) { return nil }
        return lastError
    }

    var lastUsed: Date? { lastUsedAt.flatMap(ConnectorTime.date) }
}

/// When a connector was last used, the way the window says it: "Today, 14:05", "Yesterday, 09:30", "3 Dec".
enum ConnectorTime {
    nonisolated static func date(_ iso: String) -> Date? {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f.date(from: iso) ?? ISO8601DateFormatter().date(from: iso)
    }

    nonisolated static func words(_ date: Date, now: Date = Date(), calendar: Calendar = .current) -> String {
        let time = date.formatted(date: .omitted, time: .shortened)
        if calendar.isDate(date, inSameDayAs: now) { return "Today, \(time)" }
        if let yesterday = calendar.date(byAdding: .day, value: -1, to: now), calendar.isDate(date, inSameDayAs: yesterday) { return "Yesterday, \(time)" }
        let sameYear = calendar.component(.year, from: date) == calendar.component(.year, from: now)
        return sameYear ? date.formatted(.dateTime.day().month(.abbreviated)) : date.formatted(.dateTime.day().month(.abbreviated).year())
    }
}

/// What a Check said (`POST /api/connectors/:id/check`).
struct ConnectorCheck: Decodable, Sendable, Equatable {
    let ok: Bool
    var detail: String?
    var error: String?

    /// "Works." with its detail, or the hub's reason.
    var line: String {
        if ok { return detail.map { $0.isEmpty ? "Works." : "Works. \($0)" } ?? "Works." }
        return error.flatMap { $0.isEmpty ? nil : $0 } ?? "It didn't work."
    }
}

extension HubConnector {
    private enum CodingKeys: String, CodingKey { case id, name, blurb, enabled, status, statusText, secrets, config, actions, lastUsedAt, lastError }

    /// An older hub sends no config; that reads as none.
    init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = try c.decode(String.self, forKey: .name)
        blurb = try c.decode(String.self, forKey: .blurb)
        enabled = try c.decode(Bool.self, forKey: .enabled)
        status = try c.decode(String.self, forKey: .status)
        statusText = try c.decode(String.self, forKey: .statusText)
        secrets = try c.decode([Secret].self, forKey: .secrets)
        config = try c.decodeIfPresent([Field].self, forKey: .config) ?? []
        actions = (try? c.decodeIfPresent([Action].self, forKey: .actions)) ?? []
        lastUsedAt = try? c.decodeIfPresent(String.self, forKey: .lastUsedAt)
        lastError = try? c.decodeIfPresent(String.self, forKey: .lastError)
    }
}

struct ConnectorList: Decodable, Sendable, Equatable {
    struct Master: Decodable, Sendable, Equatable {
        let enabled: Bool
        /// "default", "setting" (or "owner") or "env".
        let source: String
    }

    let master: Master
    let connectors: [HubConnector]
}

/// What the app asks of the hub's connector routes. A protocol so tests can stand in for the hub.
protocol ConnectorHub: Sendable {
    func list() async throws -> ConnectorList
    /// `PUT /api/connectors/:id/secrets`: a value sets a token, nil clears it.
    func putSecrets(_ id: String, _ values: [String: String?]) async throws
    func setEnabled(_ id: String, _ on: Bool) async throws
    /// `PATCH /api/connectors/:id { config }` as the native client; "" clears a value.
    func setConfig(_ id: String, _ values: [String: String]) async throws
    /// The shared `connectors` setting.
    func setMaster(_ on: Bool) async throws
    /// `POST /api/connectors/:id/check`: reach the service, verify the token.
    func check(_ id: String) async throws -> ConnectorCheck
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

struct KeychainConnectorTokens: ConnectorTokenStore {
    func token(_ account: String) -> String? { Keychain.read(account, service: ConnectorTokens.service) }
    func has(_ account: String) -> Bool { Keychain.exists(account, service: ConnectorTokens.service) }
    func save(_ value: String, _ account: String) -> Bool { Keychain.write(value, for: account, service: ConnectorTokens.service) }
    func delete(_ account: String) -> Bool { Keychain.delete(account, service: ConnectorTokens.service) }
}

/// One connector's stored tokens, ready to send.
struct ConnectorPush: Equatable, Sendable {
    let id: String
    let values: [String: String]
}

enum ConnectorTokens {
    static let service = "com.nefarith.connectors"

    /// The Keychain account for one token: `<connector id>.<secret key>`, e.g. `anilist.token`.
    nonisolated static func account(_ id: String, _ key: String) -> String { "\(id).\(key)" }

    /// What a push sends: for each connector the hub lists, the tokens stored here for the keys
    /// it asks for. Connectors the hub doesn't list and keys it doesn't know are left alone.
    nonisolated static func pushPlan(_ list: ConnectorList, store: some ConnectorTokenStore) -> [ConnectorPush] {
        list.connectors.compactMap { connector in
            var values: [String: String] = [:]
            for secret in connector.secrets {
                if let token = store.token(account(connector.id, secret.key)) { values[secret.key] = token }
            }
            return values.isEmpty ? nil : ConnectorPush(id: connector.id, values: values)
        }
    }

    /// Config kept here that the hub doesn't hold yet: for connectors with a token, keys it
    /// lists, values it doesn't already have as saved.
    nonisolated static func configPlan(_ list: ConnectorList, configs: some ConnectorConfigStore) -> [ConnectorPush] {
        list.connectors.compactMap { connector in
            guard connector.configHere else { return nil }
            let kept = configs.config(connector.id)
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
                if let token = store.token(account(push.id, key)) { values[key] = token }
            }
            guard !values.isEmpty, (try? await hub.putSecrets(push.id, values)) != nil else { continue }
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
    private var generation = 0
    /// Bumped on every token removal, so a push already under way can take it back.
    private var removals = 0

    @ObservationIgnored let hub: any ConnectorHub
    @ObservationIgnored let store: any ConnectorTokenStore
    @ObservationIgnored let configs: any ConnectorConfigStore

    init(
        hub: any ConnectorHub = LiveConnectorHub(),
        store: any ConnectorTokenStore = KeychainConnectorTokens(),
        configs: any ConnectorConfigStore = DefaultsConnectorConfig()
    ) {
        self.hub = hub
        self.store = store
        self.configs = configs
    }

    var master: ConnectorMasterState? {
        guard let m = list?.master else { return nil }
        return .from(enabled: m.enabled, source: m.source, pending: pendingMaster)
    }

    func isEnabled(_ connector: HubConnector) -> Bool { pendingEnabled[connector.id] ?? connector.enabled }

    func isStored(_ connector: HubConnector, _ secret: HubConnector.Secret) -> Bool {
        stored.contains(ConnectorTokens.account(connector.id, secret.key))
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
        if removals != before, let fresh {
            for connector in fresh.connectors where sent.contains(connector.id) {
                let gone = connector.secrets.filter { !store.has(ConnectorTokens.account(connector.id, $0.key)) }
                guard !gone.isEmpty else { continue }
                try? await hub.putSecrets(connector.id, Dictionary(uniqueKeysWithValues: gone.map { ($0.key, String?.none) }))
            }
        }
        await refresh()
    }

    /// An address for a connector with a token: sent as the app, kept here so the hub gets it
    /// again when it starts. "" clears it. A value the hub refuses isn't kept.
    @discardableResult
    func saveConfig(_ connector: HubConnector, _ field: HubConnector.Field, _ value: String) async -> Bool {
        let clean = value.trimmingCharacters(in: .whitespacesAndNewlines)
        var kept = configs.config(connector.id)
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
        configs.setConfig(kept, connector.id)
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
        let account = ConnectorTokens.account(connector.id, secret.key)
        guard store.save(token, account) else {
            problem = "Couldn't save that in the Keychain."
            return false
        }
        stored.insert(account)
        do {
            try await hub.putSecrets(connector.id, [secret.key: token])
            problem = nil
        } catch {
            problem = "Saved here. The hub gets it when it's running."
        }
        await refresh()
        return true
    }

    /// Removed from the Keychain and cleared on the hub.
    func clearToken(_ connector: HubConnector, _ secret: HubConnector.Secret) async {
        let account = ConnectorTokens.account(connector.id, secret.key)
        guard store.delete(account) else {
            problem = "Couldn't remove it from the Keychain. Try again."
            return
        }
        removals += 1
        stored.remove(account)
        do {
            try await hub.putSecrets(connector.id, [secret.key: nil])
            problem = nil
        } catch {
            // With the hub down there's nothing to clear: it starts with no tokens.
            problem = load == .loaded ? "Removed here. The hub forgets it when it restarts." : nil
        }
        await refresh()
    }

    private func apply(_ fresh: ConnectorList) {
        if fresh != list { list = fresh }
        load = .loaded
        var accounts = Set<String>()
        for connector in fresh.connectors {
            for secret in connector.secrets {
                let account = ConnectorTokens.account(connector.id, secret.key)
                if store.has(account) { accounts.insert(account) }
            }
        }
        if accounts != stored { stored = accounts }
    }
}

/// The hub's connector routes over HTTP.
struct LiveConnectorHub: ConnectorHub {
    func list() async throws -> ConnectorList {
        let request = URLRequest(url: Services.hubURL.appending(path: "api/connectors"), timeoutInterval: 4)
        let (data, response) = try await URLSession.shared.data(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw HubClient.Failure(message: "The hub didn't list its connectors.") }
        return try JSONDecoder().decode(ConnectorList.self, from: data)
    }

    func putSecrets(_ id: String, _ values: [String: String?]) async throws {
        let body: [String: Any] = values.mapValues { $0.map { $0 as Any } ?? NSNull() }
        try await send("PUT", "api/connectors/\(id)/secrets", body)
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

    func check(_ id: String) async throws -> ConnectorCheck {
        // A check can wait on the service for up to 10 s.
        var request = URLRequest(url: Services.hubURL.appending(path: "api/connectors/\(id)/check"), timeoutInterval: 15)
        request.httpMethod = "POST"
        request.setValue("macos", forHTTPHeaderField: "x-nef-client")
        let (data, response) = try await URLSession.shared.data(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw HubClient.Failure(message: "The hub didn't check it.") }
        return try JSONDecoder().decode(ConnectorCheck.self, from: data)
    }

    /// The secrets route, and config on a connector with a token, take only the native client:
    /// `x-nef-client: macos` and no Origin (URLSession adds none).
    private func send(_ method: String, _ path: String, _ body: [String: Any]) async throws {
        var request = URLRequest(url: Services.hubURL.appending(path: path), timeoutInterval: 5)
        request.httpMethod = method
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("macos", forHTTPHeaderField: "x-nef-client")
        request.httpBody = try JSONSerialization.data(withJSONObject: body)
        let (data, response) = try await URLSession.shared.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
            let said = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["error"] as? String
            if let said, !said.isEmpty, status == 400 || status == 403 {
                throw ConnectorHubRefusal(status: status, message: said.hasSuffix(".") ? said : "\(said).")
            }
            throw HubClient.Failure(message: "The hub didn't take that (\(status)).")
        }
    }
}
