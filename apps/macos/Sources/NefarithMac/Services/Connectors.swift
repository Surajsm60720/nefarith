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

    let id: String
    let name: String
    let blurb: String
    let enabled: Bool
    /// master_off, off, needs_secret, needs_config, error, ready.
    let status: String
    let statusText: String
    let secrets: [Secret]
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
    /// The shared `connectors` setting.
    func setMaster(_ on: Bool) async throws
}

/// Where tokens are kept on this Mac. A protocol so tests never touch the real Keychain.
protocol ConnectorTokenStore: Sendable {
    func token(_ account: String) -> String?
    @discardableResult func save(_ value: String, _ account: String) -> Bool
    @discardableResult func delete(_ account: String) -> Bool
}

struct KeychainConnectorTokens: ConnectorTokenStore {
    func token(_ account: String) -> String? { Keychain.read(account, service: ConnectorTokens.service) }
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

    /// Sends every stored token the hub asks for. The hub keeps them in memory only, so this
    /// runs each time it starts. Returns the connectors whose tokens it took.
    @discardableResult
    nonisolated static func pushStored(hub: some ConnectorHub, store: some ConnectorTokenStore, list: ConnectorList? = nil) async -> [String] {
        let known: ConnectorList
        if let list { known = list } else if let fetched = try? await hub.list() { known = fetched } else { return [] }
        var sent: [String] = []
        for push in pushPlan(known, store: store) {
            guard (try? await hub.putSecrets(push.id, push.values.mapValues { Optional($0) })) != nil else { continue }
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
    private var pendingMaster: Bool?
    private var pendingEnabled: [String: Bool] = [:]
    private var generation = 0

    @ObservationIgnored let hub: any ConnectorHub
    @ObservationIgnored let store: any ConnectorTokenStore

    init(hub: any ConnectorHub = LiveConnectorHub(), store: any ConnectorTokenStore = KeychainConnectorTokens()) {
        self.hub = hub
        self.store = store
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

    /// The hub just came up (or came back): it has no tokens yet, so send the stored ones, then show it.
    func hubConnected() async {
        let fresh = try? await hub.list()
        await ConnectorTokens.pushStored(hub: hub, store: store, list: fresh)
        await refresh()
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

    func setEnabled(_ connector: HubConnector, _ on: Bool) async {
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
        store.delete(account)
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
                if store.token(account) != nil { accounts.insert(account) }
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

    func setMaster(_ on: Bool) async throws {
        try await send("PATCH", "api/settings", ["connectors": on ? "on" : "off"])
    }

    /// The secrets route takes only the native client: `x-nef-client: macos` and no Origin
    /// (URLSession adds none).
    private func send(_ method: String, _ path: String, _ body: [String: Any]) async throws {
        var request = URLRequest(url: Services.hubURL.appending(path: path), timeoutInterval: 5)
        request.httpMethod = method
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("macos", forHTTPHeaderField: "x-nef-client")
        request.httpBody = try JSONSerialization.data(withJSONObject: body)
        let (_, response) = try await URLSession.shared.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else { throw HubClient.Failure(message: "The hub didn't take that (\(status)).") }
    }
}
