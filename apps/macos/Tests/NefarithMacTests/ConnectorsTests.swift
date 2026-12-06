import Foundation
import Testing
@testable import NefarithMac

/// Stands in for the hub's connector routes and records what was sent.
actor FakeConnectorHub: ConnectorHub {
    var listed: ConnectorList?
    var failPuts: Set<String> = []
    private(set) var puts: [String: [String: String?]] = [:]
    private(set) var listCalls = 0
    private(set) var enabled: [String: Bool] = [:]
    private(set) var master: Bool?

    init(_ list: ConnectorList?) { listed = list }

    func list() async throws -> ConnectorList {
        listCalls += 1
        guard let listed else { throw HubClient.Failure(message: "down") }
        return listed
    }

    func putSecrets(_ id: String, _ values: [String: String?]) async throws {
        if failPuts.contains(id) { throw HubClient.Failure(message: "403") }
        puts[id, default: [:]].merge(values) { _, new in new }
    }

    func setEnabled(_ id: String, _ on: Bool) async throws { enabled[id] = on }
    func setMaster(_ on: Bool) async throws { master = on }
    func failPut(_ id: String) { failPuts.insert(id) }
}

/// An in-memory Keychain.
final class FakeTokenStore: ConnectorTokenStore, @unchecked Sendable {
    private let lock = NSLock()
    private var tokens: [String: String]

    init(_ tokens: [String: String] = [:]) { self.tokens = tokens }

    func token(_ account: String) -> String? { lock.withLock { tokens[account] } }
    func save(_ value: String, _ account: String) -> Bool { lock.withLock { tokens[account] = value }; return true }
    func delete(_ account: String) -> Bool { lock.withLock { tokens[account] = nil }; return true }
}

private func secret(_ key: String, set: Bool = false, source: String? = nil) -> HubConnector.Secret {
    .init(key: key, label: key.capitalized, help: nil, set: set, source: source, envName: "NEF_CONNECTOR_X_\(key.uppercased())")
}

private func connector(_ id: String, secrets: [HubConnector.Secret] = [], enabled: Bool = false) -> HubConnector {
    .init(id: id, name: id.capitalized, blurb: "", enabled: enabled, status: "off", statusText: "Off.", secrets: secrets)
}

private func list(_ connectors: [HubConnector], master: Bool = true, source: String = "default") -> ConnectorList {
    .init(master: .init(enabled: master, source: source), connectors: connectors)
}

@Suite struct ConnectorKeychainNaming {
    @Test func accountIsIdDotKey() {
        #expect(ConnectorTokens.account("anilist", "token") == "anilist.token")
        #expect(ConnectorTokens.account("homelab", "api_key") == "homelab.api_key")
    }

    @Test func ownService() {
        #expect(ConnectorTokens.service == "com.nefarith.connectors")
        #expect(ConnectorTokens.service != Keychain.keysService)
    }
}

@Suite struct ConnectorPushOnStart {
    @Test func planSendsOnlyListedConnectorsAndKnownKeys() {
        let store = FakeTokenStore([
            "anilist.token": "a-1",
            "github.token": "g-1",
            "github.stale": "old",       // a key the hub no longer asks for
            "gone.token": "x",           // a connector the hub doesn't list
        ])
        let hubList = list([
            connector("system"),
            connector("anilist", secrets: [secret("token")]),
            connector("github", secrets: [secret("token")]),
            connector("homelab", secrets: [secret("token")]), // nothing stored
        ])
        let plan = ConnectorTokens.pushPlan(hubList, store: store)
        #expect(plan == [
            ConnectorPush(id: "anilist", values: ["token": "a-1"]),
            ConnectorPush(id: "github", values: ["token": "g-1"]),
        ])
    }

    @Test func pushesEveryStoredTokenTheHubAsksFor() async {
        let hub = FakeConnectorHub(list([
            connector("anilist", secrets: [secret("token")]),
            connector("homelab", secrets: [secret("token"), secret("user")]),
        ]))
        let store = FakeTokenStore(["anilist.token": "a-1", "homelab.token": "h-1", "homelab.user": "me", "other.token": "x"])
        let sent = await ConnectorTokens.pushStored(hub: hub, store: store)
        #expect(Set(sent) == ["anilist", "homelab"])
        let puts = await hub.puts
        #expect(puts["anilist"] == ["token": "a-1"])
        #expect(puts["homelab"] == ["token": "h-1", "user": "me"])
        #expect(puts["other"] == nil)
    }

    @Test func nothingWhenTheHubIsDown() async {
        let hub = FakeConnectorHub(nil)
        let sent = await ConnectorTokens.pushStored(hub: hub, store: FakeTokenStore(["anilist.token": "a-1"]))
        #expect(sent.isEmpty)
        #expect(await hub.puts.isEmpty)
    }

    @Test func oneRefusalDoesNotStopTheRest() async {
        let hub = FakeConnectorHub(list([
            connector("anilist", secrets: [secret("token")]),
            connector("github", secrets: [secret("token")]),
        ]))
        await hub.failPut("anilist")
        let sent = await ConnectorTokens.pushStored(hub: hub, store: FakeTokenStore(["anilist.token": "a", "github.token": "g"]))
        #expect(sent == ["github"])
    }

    @Test func usesAListAlreadyFetched() async {
        let known = list([connector("anilist", secrets: [secret("token")])])
        let hub = FakeConnectorHub(known)
        _ = await ConnectorTokens.pushStored(hub: hub, store: FakeTokenStore(["anilist.token": "a"]), list: known)
        #expect(await hub.listCalls == 0)
    }

    @MainActor
    @Test func hubConnectedPushesThenShowsTheList() async {
        let hub = FakeConnectorHub(list([connector("anilist", secrets: [secret("token")])]))
        let model = ConnectorsModel(hub: hub, store: FakeTokenStore(["anilist.token": "a-1"]))
        await model.hubConnected()
        #expect(await hub.puts["anilist"] == ["token": "a-1"])
        #expect(model.load == .loaded)
        #expect(model.stored == ["anilist.token"])
    }

    @MainActor
    @Test func clearingDeletesAndSendsNull() async {
        let anilist = connector("anilist", secrets: [secret("token", set: true, source: "mac")])
        let hub = FakeConnectorHub(list([anilist]))
        let store = FakeTokenStore(["anilist.token": "a-1"])
        let model = ConnectorsModel(hub: hub, store: store)
        await model.refresh()
        await model.clearToken(anilist, anilist.secrets[0])
        #expect(store.token("anilist.token") == nil)
        let sent = await hub.puts["anilist"]
        #expect(sent?.keys.sorted() == ["token"])
        #expect(sent?["token"] == .some(nil))
        #expect(model.stored.isEmpty)
    }

    @MainActor
    @Test func savingKeepsItHereEvenWithTheHubDown() async {
        let anilist = connector("anilist", secrets: [secret("token")])
        let hub = FakeConnectorHub(nil)
        let store = FakeTokenStore()
        let model = ConnectorsModel(hub: hub, store: store)
        let saved = await model.saveToken(anilist, anilist.secrets[0], "  a-1 \n")
        #expect(saved)
        #expect(store.token("anilist.token") == "a-1")
        #expect(model.load == .unreachable)
    }
}

@Suite struct ConnectorMasterSwitch {
    @Test func envOffLocksItOff() {
        let state = ConnectorMasterState.from(enabled: false, source: "env", pending: true)
        #expect(state == ConnectorMasterState(on: false, locked: true, note: "Turned off for this hub."))
    }

    @Test func followsTheHub() {
        #expect(ConnectorMasterState.from(enabled: true, source: "default").on)
        #expect(!ConnectorMasterState.from(enabled: true, source: "default").locked)
        #expect(!ConnectorMasterState.from(enabled: false, source: "setting").on)
        #expect(!ConnectorMasterState.from(enabled: false, source: "setting").locked)
        // An environment that turns it on doesn't lock it: a choice made here still counts.
        #expect(!ConnectorMasterState.from(enabled: true, source: "env").locked)
    }

    @Test func aChoiceInFlightShowsAtOnce() {
        #expect(!ConnectorMasterState.from(enabled: true, source: "default", pending: false).on)
        #expect(ConnectorMasterState.from(enabled: false, source: "setting", pending: true).on)
    }

    @MainActor
    @Test func modelSendsTheSharedSetting() async {
        let hub = FakeConnectorHub(list([], master: true))
        let model = ConnectorsModel(hub: hub, store: FakeTokenStore())
        await model.setMaster(false)
        #expect(await hub.master == false)
    }

    @Test func decodesTheHubsList() throws {
        let json = """
        {"master":{"enabled":true,"source":"default"},"connectors":[{"id":"system","name":"This Mac","blurb":"Disk and battery.","kind":"builtin","enabled":false,"status":"off","statusText":"Off.","actions":[{"id":"overview","tier":"read","description":"x"}],"secrets":[],"config":[],"lastUsedAt":null,"lastError":null},
        {"id":"anilist","name":"AniList","blurb":"Your list.","kind":"builtin","enabled":true,"status":"needs_secret","statusText":"Needs a token.","actions":[],"secrets":[{"key":"token","label":"Token","help":"From AniList settings.","set":false,"source":null,"envName":"NEF_CONNECTOR_ANILIST_TOKEN"}],"config":[],"lastUsedAt":null,"lastError":null}]}
        """
        let decoded = try JSONDecoder().decode(ConnectorList.self, from: Data(json.utf8))
        #expect(decoded.master.enabled)
        #expect(decoded.connectors.map(\.id) == ["system", "anilist"])
        #expect(decoded.connectors[1].secrets[0].source == nil)
        #expect(decoded.connectors[1].secrets[0].envName == "NEF_CONNECTOR_ANILIST_TOKEN")
    }
}

@Suite struct ConnectorsSettingsSection {
    @Test func pageCanOpenIt() {
        #expect(SettingsSection(rawValue: "connectors") == .connectors)
        #expect(PageView(rawValue: "connectors") == .connectors)
    }
}
