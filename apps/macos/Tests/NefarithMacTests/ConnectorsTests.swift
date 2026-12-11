import Foundation
import Testing
@testable import NefarithMac

/// Stands in for the hub's connector routes and records what was sent.
actor FakeConnectorHub: ConnectorHub {
    var listed: ConnectorList?
    var failPuts: Set<String> = []
    /// Runs inside a token PUT before it lands, as if the request were still in flight.
    var onPut: (@Sendable () async -> Void)?
    /// Thrown by setConfig, when set.
    var configError: (any Error)?
    private(set) var puts: [String: [String: String?]] = [:]
    private(set) var configs: [String: [String: String]] = [:]
    /// Every write, in order: "config:<id>" or "secrets:<id>".
    private(set) var order: [String] = []
    private(set) var listCalls = 0
    private(set) var enabled: [String: Bool] = [:]
    private(set) var master: Bool?

    init(_ list: ConnectorList?) { listed = list }

    func list() async throws -> ConnectorList {
        listCalls += 1
        guard let listed else { throw HubClient.Failure(message: "down") }
        return listed
    }

    /// The install each connector's last token PUT named (nil for a built-in).
    private(set) var putInstalls: [String: String?] = [:]

    func putSecrets(_ id: String, _ values: [String: String?], install: String?) async throws {
        if failPuts.contains(id) { throw HubClient.Failure(message: "403") }
        putInstalls[id] = .some(install)
        if let hook = onPut {
            onPut = nil
            await hook()
        }
        order.append("secrets:\(id)")
        puts[id, default: [:]].merge(values) { _, new in new }
    }

    /// Calls made with `askToUnlock: false` (background work), as "config:<id>", "check:<id>",
    /// "account:<id>.<account>" or "delete:<id>.<account>".
    private(set) var quiet: [String] = []
    /// Calls made with `askToUnlock: true` (the owner's own), in the same form.
    private(set) var asking: [String] = []
    private func note(_ call: String, _ askToUnlock: Bool) {
        if askToUnlock { asking.append(call) } else { quiet.append(call) }
    }

    func setConfig(_ id: String, _ values: [String: String], askToUnlock: Bool) async throws {
        note("config:\(id)", askToUnlock)
        if let configError { throw configError }
        order.append("config:\(id)")
        configs[id, default: [:]].merge(values) { _, new in new }
    }

    func setOnPut(_ hook: @escaping @Sendable () async -> Void) { onPut = hook }
    func setConfigError(_ error: (any Error)?) { configError = error }
    func setEnabled(_ id: String, _ on: Bool) async throws { enabled[id] = on }
    func setMaster(_ on: Bool) async throws { master = on }
    private(set) var checked: [String] = []
    var checkAnswer = ConnectorCheck(ok: true, detail: "Disk 40% used.")
    func check(_ id: String, askToUnlock: Bool) async throws -> ConnectorCheck {
        note("check:\(id)", askToUnlock)
        checked.append(id)
        guard listed != nil else { throw HubClient.Failure(message: "down") }
        return checkAnswer
    }
    func failPut(_ id: String) { failPuts.insert(id) }

    /// Account pushes, in order: (connector, account asked for, values).
    private(set) var accountPuts: [(id: String, account: String, values: [String: String?])] = []
    /// What a push for a new account is identified as.
    var identifyAs = "user-1"
    private(set) var deleted: [String] = []
    private(set) var allowChanges: [String: Bool] = [:]
    private(set) var askFirst: [String: Bool] = [:]
    func putAccountSecrets(_ id: String, _ account: String, _ values: [String: String?], askToUnlock: Bool) async throws -> String {
        note("account:\(id).\(account)", askToUnlock)
        guard listed != nil else { throw HubClient.Failure(message: "down") }
        accountPuts.append((id, account, values))
        return account == "new" ? identifyAs : account
    }
    func deleteAccount(_ id: String, _ account: String, askToUnlock: Bool) async throws {
        note("delete:\(id).\(account)", askToUnlock)
        guard listed != nil else { throw HubClient.Failure(message: "down") }
        deleted.append("\(id).\(account)")
    }
    func setAllowChanges(_ id: String, _ on: Bool) async throws { allowChanges[id] = on }
    func setAskFirst(_ id: String, _ on: Bool) async throws { askFirst[id] = on }
    func setListed(_ list: ConnectorList?) { listed = list }
    func setIdentify(_ id: String) { identifyAs = id }

    /// Manifest files: what `checkManifest` answers (or the refusal it throws), and what was added or removed.
    var manifestAnswer: Result<ManifestPreview, ConnectorHubRefusal> = .failure(ConnectorHubRefusal(status: 400, message: "The file isn't JSON."))
    private(set) var manifestsAdded: [String] = []
    private(set) var removedConnectors: [String] = []
    func setManifestAnswer(_ answer: Result<ManifestPreview, ConnectorHubRefusal>) { manifestAnswer = answer }
    func checkManifest(_ text: String) async throws -> ManifestPreview {
        guard listed != nil else { throw HubClient.Failure(message: "down") }
        return try manifestAnswer.get()
    }
    func addManifest(_ text: String) async throws {
        guard listed != nil else { throw HubClient.Failure(message: "down") }
        manifestsAdded.append(text)
    }
    func removeConnector(_ id: String) async throws {
        guard listed != nil else { throw HubClient.Failure(message: "down") }
        removedConnectors.append(id)
    }
}

/// An in-memory Keychain.
final class FakeTokenStore: ConnectorTokenStore, @unchecked Sendable {
    private let lock = NSLock()
    private var tokens: [String: String]
    private var valueReads = 0
    var failDeletes = false

    init(_ tokens: [String: String] = [:]) { self.tokens = tokens }

    /// How many times a token's value was read.
    var reads: Int { lock.withLock { valueReads } }
    func token(_ account: String) -> String? { lock.withLock { valueReads += 1; return tokens[account] } }
    func has(_ account: String) -> Bool { lock.withLock { tokens[account] != nil } }
    /// Saves to account names ending with one of these fail.
    var failSaves: Set<String> {
        get { lock.withLock { failing } }
        set { lock.withLock { failing = newValue } }
    }
    private var failing: Set<String> = []
    func save(_ value: String, _ account: String) -> Bool {
        lock.withLock {
            if failing.contains(where: { account.hasSuffix($0) }) { return false }
            tokens[account] = value
            return true
        }
    }
    func delete(_ account: String) -> Bool {
        lock.withLock {
            if failDeletes { return false }
            tokens[account] = nil
            return true
        }
    }
    func accounts() -> [String] { lock.withLock { Array(tokens.keys) } }
}

/// In-memory UserDefaults for connector config.
final class FakeConfigStore: ConnectorConfigStore, @unchecked Sendable {
    private let lock = NSLock()
    private var values: [String: [String: String]]

    init(_ values: [String: [String: String]] = [:]) { self.values = values }

    func config(_ id: String) -> [String: String] { lock.withLock { values[id] ?? [:] } }
    func setConfig(_ config: [String: String], _ id: String) { lock.withLock { values[id] = config } }
}

private func secret(_ key: String, set: Bool = false, source: String? = nil) -> HubConnector.Secret {
    .init(key: key, label: key.capitalized, help: nil, set: set, source: source, envName: "NEF_CONNECTOR_X_\(key.uppercased())")
}

private func connector(_ id: String, secrets: [HubConnector.Secret] = [], enabled: Bool = false, config: [HubConnector.Field] = []) -> HubConnector {
    .init(id: id, name: id.capitalized, blurb: "", enabled: enabled, status: "off", statusText: "Off.", secrets: secrets, config: config)
}

private func field(_ key: String, value: String = "", source: String? = nil) -> HubConnector.Field {
    .init(key: key, label: key.capitalized, type: "url", placeholder: nil, required: true, value: value, source: source, envName: "NEF_CONNECTOR_X_\(key.uppercased())")
}

private func list(_ connectors: [HubConnector], master: Bool = true, source: String = "default") -> ConnectorList {
    .init(master: .init(enabled: master, source: source), connectors: connectors)
}

@Suite struct ConnectorKeychainNaming {
    @Test func accountIsIdDotAccountDotKey() {
        #expect(ConnectorTokens.account("anilist", "token") == "anilist.default.token")
        #expect(ConnectorTokens.account("homelab", "api_key") == "homelab.default.api_key")
        #expect(ConnectorTokens.account("gmail", "refresh_token", account: "1234567") == "gmail.1234567.refresh_token")
    }

    @Test func ownService() {
        #expect(ConnectorTokens.service == "com.nefarith.connectors")
        #expect(ConnectorTokens.service != Keychain.keysService)
    }
}

@Suite struct ConnectorPushOnStart {
    @Test func planSendsOnlyListedConnectorsAndKnownKeys() {
        let store = FakeTokenStore([
            "anilist.default.token": "a-1",
            "github.default.token": "g-1",
            "github.default.stale": "old",       // a key the hub no longer asks for
            "gone.default.token": "x",           // a connector the hub doesn't list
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
        let store = FakeTokenStore(["anilist.default.token": "a-1", "homelab.default.token": "h-1", "homelab.default.user": "me", "other.default.token": "x"])
        let sent = await ConnectorTokens.pushStored(hub: hub, store: store)
        #expect(Set(sent) == ["anilist", "homelab"])
        let puts = await hub.puts
        #expect(puts["anilist"] == ["token": "a-1"])
        #expect(puts["homelab"] == ["token": "h-1", "user": "me"])
        #expect(puts["other"] == nil)
    }

    @Test func nothingWhenTheHubIsDown() async {
        let hub = FakeConnectorHub(nil)
        let sent = await ConnectorTokens.pushStored(hub: hub, store: FakeTokenStore(["anilist.default.token": "a-1"]))
        #expect(sent.isEmpty)
        #expect(await hub.puts.isEmpty)
    }

    @Test func oneRefusalDoesNotStopTheRest() async {
        let hub = FakeConnectorHub(list([
            connector("anilist", secrets: [secret("token")]),
            connector("github", secrets: [secret("token")]),
        ]))
        await hub.failPut("anilist")
        let sent = await ConnectorTokens.pushStored(hub: hub, store: FakeTokenStore(["anilist.default.token": "a", "github.default.token": "g"]))
        #expect(sent == ["github"])
    }

    @Test func usesAListAlreadyFetched() async {
        let known = list([connector("anilist", secrets: [secret("token")])])
        let hub = FakeConnectorHub(known)
        _ = await ConnectorTokens.pushStored(hub: hub, store: FakeTokenStore(["anilist.default.token": "a"]), list: known)
        #expect(await hub.listCalls == 0)
    }

    @MainActor
    @Test func hubConnectedPushesThenShowsTheList() async {
        let hub = FakeConnectorHub(list([connector("anilist", secrets: [secret("token")])]))
        let model = ConnectorsModel(hub: hub, store: FakeTokenStore(["anilist.default.token": "a-1"]))
        await model.hubConnected()
        #expect(await hub.puts["anilist"] == ["token": "a-1"])
        #expect(model.load == .loaded)
        #expect(model.stored == ["anilist.default.token"])
    }

    @MainActor
    @Test func clearingDeletesAndSendsNull() async {
        let anilist = connector("anilist", secrets: [secret("token", set: true, source: "mac")])
        let hub = FakeConnectorHub(list([anilist]))
        let store = FakeTokenStore(["anilist.default.token": "a-1"])
        let model = ConnectorsModel(hub: hub, store: store)
        await model.refresh()
        await model.clearToken(anilist, anilist.secrets[0])
        #expect(store.token("anilist.default.token") == nil)
        let sent = await hub.puts["anilist"]
        #expect(sent?.keys.sorted() == ["token"])
        #expect(sent?["token"] == .some(nil))
        #expect(model.stored.isEmpty)
    }

    @MainActor
    @Test func aTokenRemovedDuringAPushIsClearedAgain() async {
        let anilist = connector("anilist", secrets: [secret("token", set: true, source: "mac")])
        let hub = FakeConnectorHub(list([anilist]))
        let store = FakeTokenStore(["anilist.default.token": "a-1"])
        let model = ConnectorsModel(hub: hub, store: store, configs: FakeConfigStore())
        await model.refresh()
        // The owner removes it while the start-up push is still on its way.
        await hub.setOnPut { await model.clearToken(anilist, anilist.secrets[0]) }
        await model.hubConnected()
        #expect(store.token("anilist.default.token") == nil)
        let sent = await hub.puts["anilist"]
        #expect(sent?["token"] == .some(nil))
    }

    @Test func aTokenGoneBeforeItsTurnIsNotSent() async {
        let hub = FakeConnectorHub(list([
            connector("anilist", secrets: [secret("token")]),
            connector("github", secrets: [secret("token")]),
        ]))
        let store = FakeTokenStore(["anilist.default.token": "a", "github.default.token": "g"])
        // Removed while anilist's PUT was in flight: github's is looked up again and isn't sent.
        await hub.setOnPut { _ = store.delete("github.default.token") }
        let sent = await ConnectorTokens.pushStored(hub: hub, store: store)
        #expect(sent == ["anilist"])
        #expect(await hub.puts["github"] == nil)
    }

    @MainActor
    @Test func aFailedKeychainRemovalSaysSo() async {
        let anilist = connector("anilist", secrets: [secret("token", set: true, source: "mac")])
        let hub = FakeConnectorHub(list([anilist]))
        let store = FakeTokenStore(["anilist.default.token": "a-1"])
        store.failDeletes = true
        let model = ConnectorsModel(hub: hub, store: store, configs: FakeConfigStore())
        await model.refresh()
        await model.clearToken(anilist, anilist.secrets[0])
        #expect(model.problem == "Couldn't remove it from the Keychain. Try again.")
        #expect(model.stored == ["anilist.default.token"])
        #expect(await hub.puts.isEmpty)
    }

    @MainActor
    @Test func refreshingChecksPresenceWithoutReadingTokens() async {
        let hub = FakeConnectorHub(list([connector("anilist", secrets: [secret("token")])]))
        let store = FakeTokenStore(["anilist.default.token": "a-1"])
        let model = ConnectorsModel(hub: hub, store: store, configs: FakeConfigStore())
        await model.refresh()
        #expect(model.stored == ["anilist.default.token"])
        #expect(store.reads == 0)
    }

    @MainActor
    @Test func savingKeepsItHereEvenWithTheHubDown() async {
        let anilist = connector("anilist", secrets: [secret("token")])
        let hub = FakeConnectorHub(nil)
        let store = FakeTokenStore()
        let model = ConnectorsModel(hub: hub, store: store)
        let saved = await model.saveToken(anilist, anilist.secrets[0], "  a-1 \n")
        #expect(saved)
        #expect(store.token("anilist.default.token") == "a-1")
        #expect(model.load == .unreachable)
    }
}

@Suite struct ConnectorConfigFromTheApp {
    @Test func startSendsKeptConfigFirstThenTokens() async {
        let hub = FakeConnectorHub(list([
            connector("homelab", secrets: [secret("token")], config: [field("url")]),
            connector("feed", config: [field("url")]),                   // no token: config stays the page's
            connector("anilist", secrets: [secret("token")], config: [field("url", value: "https://a.example", source: "saved")]),
        ]))
        let configs = FakeConfigStore([
            "homelab": ["url": "https://lab.example", "stale": "x"],
            "feed": ["url": "https://feed.example"],
            "anilist": ["url": "https://a.example"],                     // the hub has it already
        ])
        let store = FakeTokenStore(["homelab.default.token": "h-1"])
        _ = await ConnectorTokens.pushStored(hub: hub, store: store, configs: configs)
        #expect(await hub.order == ["config:homelab", "secrets:homelab"])
        #expect(await hub.configs["homelab"] == ["url": "https://lab.example"])
        #expect(await hub.quiet == ["config:homelab"], "the hub starting never opens the unlock window")
        #expect(await hub.asking.isEmpty)
    }

    @MainActor
    @Test func savingSendsItAndKeepsIt() async {
        let homelab = connector("homelab", secrets: [secret("token")], config: [field("url")])
        let hub = FakeConnectorHub(list([homelab]))
        let configs = FakeConfigStore()
        let model = ConnectorsModel(hub: hub, store: FakeTokenStore(), configs: configs)
        #expect(await model.saveConfig(homelab, homelab.config[0], "  https://lab.example \n"))
        #expect(await hub.configs["homelab"] == ["url": "https://lab.example"])
        #expect(await hub.asking == ["config:homelab"], "the owner's own change may ask to unlock")
        #expect(configs.config("homelab") == ["url": "https://lab.example"])
        // "" clears it in both places.
        #expect(await model.saveConfig(homelab, homelab.config[0], ""))
        #expect(configs.config("homelab").isEmpty)
    }

    @MainActor
    @Test func aRefusedAddressIsNotKept() async {
        let homelab = connector("homelab", secrets: [secret("token")], config: [field("url")])
        let hub = FakeConnectorHub(list([homelab]))
        await hub.setConfigError(ConnectorHubRefusal(status: 400, message: "Address must start with http:// or https://."))
        let configs = FakeConfigStore()
        let model = ConnectorsModel(hub: hub, store: FakeTokenStore(), configs: configs)
        #expect(await model.saveConfig(homelab, homelab.config[0], "ftp://lab") == false)
        #expect(model.problem == "Address must start with http:// or https://.")
        #expect(configs.config("homelab").isEmpty)
    }

    @MainActor
    @Test func withTheHubDownItIsKeptForLater() async {
        let homelab = connector("homelab", secrets: [secret("token")], config: [field("url")])
        let hub = FakeConnectorHub(nil)
        await hub.setConfigError(HubClient.Failure(message: "down"))
        let configs = FakeConfigStore()
        let model = ConnectorsModel(hub: hub, store: FakeTokenStore(), configs: configs)
        #expect(await model.saveConfig(homelab, homelab.config[0], "https://lab.example"))
        #expect(configs.config("homelab") == ["url": "https://lab.example"])
        #expect(model.problem == "Saved here. The hub gets it when it's running.")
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
        #expect(decoded.connectors[1].configHere)
        #expect(!decoded.connectors[0].configHere)
    }

    @Test func decodesConfigAndAnOlderHubWithout() throws {
        let json = """
        {"master":{"enabled":true,"source":"default"},"connectors":[{"id":"homelab","name":"Homelab","blurb":"","enabled":true,"status":"ready","statusText":"On.","secrets":[{"key":"token","label":"Token","help":"","set":true,"source":"mac","envName":"NEF_CONNECTOR_HOMELAB_TOKEN"}],"configNativeOnly":true,"config":[{"key":"url","label":"Address","type":"url","placeholder":"https://lab.local","required":true,"value":"https://lab.example","source":"saved","envName":"NEF_CONNECTOR_HOMELAB_URL"}]},
        {"id":"old","name":"Old","blurb":"","enabled":false,"status":"off","statusText":"Off.","secrets":[]}]}
        """
        let decoded = try JSONDecoder().decode(ConnectorList.self, from: Data(json.utf8))
        #expect(decoded.connectors[0].config == [HubConnector.Field(key: "url", label: "Address", type: "url", placeholder: "https://lab.local", required: true, value: "https://lab.example", source: "saved", envName: "NEF_CONNECTOR_HOMELAB_URL")])
        #expect(decoded.connectors[1].config.isEmpty)
    }
}

@Suite struct ConnectorsSettingsSection {
    /// 6 Dec: connectors live in Settings › Connections, not a drawer tab.
    @Test func openViewReachesSettingsNotTheDrawer() {
        #expect(SettingsSection(rawValue: "connectors") == .connectors)
        #expect(SettingsSection.connectors.title == "Connections")
        #expect(PageView(rawValue: "connectors") == nil)
    }

    @Test func decodesReadsLastUseAndLastError() throws {
        let json = """
        {"master":{"enabled":true,"source":"default"},"connectors":[{"id":"system","name":"This Mac","blurb":"Disk, memory, battery and uptime.","kind":"builtin","enabled":true,"status":"error","statusText":"Timed out","actions":[{"id":"overview","tier":"read","description":"Disk space, memory, battery and uptime."},{"id":"tidy","tier":"write-local","description":"Not offered yet."}],"secrets":[],"config":[],"lastUsedAt":"2026-12-06T09:00:00.123Z","lastError":"Timed out"}]}
        """
        let system = try JSONDecoder().decode(ConnectorList.self, from: Data(json.utf8)).connectors[0]
        #expect(system.reads.map(\.id) == ["overview"])
        #expect(system.lastUsed != nil)
        // The status already says it.
        #expect(system.lastErrorLine == nil)
        var other = system
        other.lastError = "401 from the server"
        #expect(other.lastErrorLine == "401 from the server")
    }

    @Test func saysWhenItWasLastUsed() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try #require(TimeZone(identifier: "UTC"))
        let now = try #require(ConnectorTime.date("2026-12-06T12:00:00Z"))
        let today = try #require(ConnectorTime.date("2026-12-06T09:00:00Z"))
        let yesterday = try #require(ConnectorTime.date("2026-12-05T09:00:00Z"))
        #expect(ConnectorTime.words(today, now: now, calendar: calendar).hasPrefix("Today, "))
        #expect(ConnectorTime.words(yesterday, now: now, calendar: calendar).hasPrefix("Yesterday, "))
        #expect(ConnectorCheck(ok: true, detail: "Disk 40% used.").line == "Works. Disk 40% used.")
        #expect(ConnectorCheck(ok: true).line == "Works.")
        #expect(ConnectorCheck(ok: false, error: "Turn it on first.").line == "Turn it on first.")
    }

    @MainActor
    @Test func checkKeepsWhatTheHubSaidUntilASwitch() async {
        let hub = FakeConnectorHub(list([connector("system", enabled: true)]))
        let model = ConnectorsModel(hub: hub, store: FakeTokenStore())
        await model.refresh()
        let system = try! #require(model.list?.connectors.first)
        await model.check(system)
        #expect(await hub.checked == ["system"])
        #expect(await hub.asking == ["check:system"])
        // A check nobody asked for (Location access changed) doesn't open the unlock window.
        await model.check(system, askToUnlock: false)
        #expect(await hub.quiet == ["check:system"])
        #expect(model.checkResult(system) == ConnectorCheck(ok: true, detail: "Disk 40% used."))
        #expect(!model.isChecking(system))
        await model.setEnabled(system, false)
        #expect(model.checkResult(system) == nil)
        #expect(await hub.enabled["system"] == false)
    }
}

private func fromFile(_ id: String, install: String, secrets: [HubConnector.Secret] = [secret("api_key")], config: [HubConnector.Field] = []) -> HubConnector {
    var made = connector(id, secrets: secrets, config: config)
    made.plugin = .init(install: install, address: "https://status.example.com", host: "status.example.com")
    return made
}

@Suite struct ConnectorsFromFiles {
    @Test func decodesWhereItGoes() throws {
        let json = """
        {"id":"kuma","name":"Kuma","blurb":"Monitors.","kind":"plugin","enabled":false,"status":"off","statusText":"Off.",
         "secrets":[],"config":[],"category":"other",
         "plugin":{"install":"a1b2c3d4e5f6","address":"","host":"","ownerTyped":true,"installedAt":"2026-12-08T07:00:00.000Z"}}
        """
        let decoded = try JSONDecoder().decode(HubConnector.self, from: Data(json.utf8))
        #expect(decoded.isFromFile)
        #expect(decoded.plugin?.ownerTyped == true)
        #expect(decoded.keychainID == "kuma~a1b2c3d4e5f6")
        #expect(decoded.configHere)
        let builtin = try JSONDecoder().decode(HubConnector.self, from: Data(#"{"id":"system","name":"This Mac","blurb":"","enabled":false,"status":"off","statusText":"Off.","secrets":[]}"#.utf8))
        #expect(!builtin.isFromFile)
        #expect(builtin.keychainID == "system")
    }

    @Test func decodesAPreview() throws {
        let json = """
        {"id":"wikipedia","name":"Wikipedia","description":"Summaries.","host":"en.wikipedia.org","address":"https://en.wikipedia.org",
         "ownerTyped":false,"addressLabel":null,"secrets":[],
         "actions":[{"id":"summary","description":"One article.","request":"GET https://en.wikipedia.org/api/rest_v1/page/summary/{title}"}]}
        """
        let preview = try JSONDecoder().decode(ManifestPreview.self, from: Data(json.utf8))
        #expect(preview.reaches == "en.wikipedia.org")
        #expect(preview.actions.first?.request.hasPrefix("GET https://en.wikipedia.org/") == true)
    }

    /// A token kept for an older file under the same id is never sent to a newer one.
    @Test func tokensBelongToOneInstall() {
        let store = FakeTokenStore([
            "kuma~old000000000.default.api_key": "old-token",
            "kuma~new111111111.default.api_key": "new-token",
            "github.default.token": "g-1",
        ])
        let hubList = list([fromFile("kuma", install: "new111111111"), connector("github", secrets: [secret("token")])])
        let plan = ConnectorTokens.pushPlan(hubList, store: store)
        #expect(plan == [
            ConnectorPush(id: "kuma", values: ["api_key": "new-token"], keychainID: "kuma~new111111111"),
            ConnectorPush(id: "github", values: ["token": "g-1"]),
        ])
        #expect(plan.first?.install == "new111111111")
        #expect(plan.last?.install == nil)
    }

    @MainActor @Test func pushSendsTheInstallsTokenUnderTheConnectorsId() async {
        let store = FakeTokenStore(["kuma~new111111111.default.api_key": "new-token", "kuma~old000000000.default.api_key": "old-token"])
        let hub = FakeConnectorHub(list([fromFile("kuma", install: "new111111111")]))
        let model = ConnectorsModel(hub: hub, store: store, configs: FakeConfigStore())
        await model.hubConnected()
        #expect(await hub.puts["kuma"] == ["api_key": "new-token"])
        #expect(await hub.putInstalls["kuma"] == .some("new111111111"))
        // An install this Mac merely doesn't see keeps its token: only the hub's word that it was removed deletes it.
        #expect(store.has("kuma~old000000000.default.api_key"))
        #expect(store.has("kuma~new111111111.default.api_key"))
    }

    @MainActor @Test func deletesOnlyInstallsTheHubItWasSeenOnSaysWereRemoved() async {
        let store = FakeTokenStore([
            "kuma~old000000000.default.api_key": "old-token",
            "kuma~new111111111.default.api_key": "new-token",
            "wiki~bbbbbbbbbbbb.default.token": "other-hub",
            "wiki~cccccccccccc.default.token": "never-seen",
            "github.default.token": "g-1",
        ])
        let configs = FakeConfigStore([
            ConnectorTokens.seenInstallsKey: ["old000000000": "hub-a", "bbbbbbbbbbbb": "hub-b"],
            "kuma~old000000000": ["url": "http://192.168.1.5"],
        ])
        var hubList = list([fromFile("kuma", install: "new111111111"), connector("github", secrets: [secret("token")])])
        hubList.hub = "hub-a"
        hubList.removed = [
            .init(id: "kuma", install: "old000000000"),
            .init(id: "wiki", install: "bbbbbbbbbbbb"),
            .init(id: "wiki", install: "cccccccccccc"),
        ]
        let hub = FakeConnectorHub(hubList)
        let model = ConnectorsModel(hub: hub, store: store, configs: configs)
        await model.refresh()
        #expect(!store.has("kuma~old000000000.default.api_key"))
        #expect(configs.config("kuma~old000000000").isEmpty)
        // Seen on another hub, or never seen here: left alone. The live install and built-ins too.
        #expect(store.has("wiki~bbbbbbbbbbbb.default.token"))
        #expect(store.has("wiki~cccccccccccc.default.token"))
        #expect(store.has("kuma~new111111111.default.api_key"))
        #expect(store.has("github.default.token"))
        // The live install is noted as seen on this hub; the removed one is forgotten.
        #expect(configs.config(ConnectorTokens.seenInstallsKey) == ["new111111111": "hub-a", "bbbbbbbbbbbb": "hub-b"])
    }

    @MainActor @Test func aListWithoutItsHubDeletesNothing() async {
        let store = FakeTokenStore(["kuma~old000000000.default.api_key": "old-token"])
        let configs = FakeConfigStore([ConnectorTokens.seenInstallsKey: ["old000000000": "hub-a"]])
        var hubList = list([])
        hubList.removed = [.init(id: "kuma", install: "old000000000")]
        let model = ConnectorsModel(hub: FakeConnectorHub(hubList), store: store, configs: configs)
        await model.refresh()
        #expect(store.has("kuma~old000000000.default.api_key"))
    }

    @Test func decodesWhatWasRemovedAndWhichHub() throws {
        let json = #"{"master":{"enabled":true,"source":"default"},"connectors":[],"removed":[{"id":"kuma","install":"a1b2c3d4e5f6","removedAt":"2026-12-08T07:00:00.000Z"}],"hub":"hub-a"}"#
        let decoded = try JSONDecoder().decode(ConnectorList.self, from: Data(json.utf8))
        #expect(decoded.hub == "hub-a")
        #expect(decoded.removed.map(\.keychainID) == ["kuma~a1b2c3d4e5f6"])
        // An older hub sends neither.
        let older = try JSONDecoder().decode(ConnectorList.self, from: Data(#"{"master":{"enabled":true,"source":"default"},"connectors":[]}"#.utf8))
        #expect(older.removed.isEmpty && older.hub == nil)
    }

    @Test func saysWhichReadsSendHerWordsAndNeverShowsATypedAddressLabelAsTheHost() throws {
        let json = """
        {"id":"kuma","name":"Kuma","description":"Monitors.","host":null,"address":null,"ownerTyped":true,"addressLabel":"en.wikipedia.org",
         "secrets":[],"actions":[{"id":"find","description":"Finds.","request":"GET <x>/find?q={q}","sends":["q","page_name"]},
         {"id":"all","description":"All.","request":"GET <x>/all"}]}
        """
        let preview = try JSONDecoder().decode(ManifestPreview.self, from: Data(json.utf8))
        #expect(preview.reaches == "Your network")
        #expect(preview.actions.map(\.sends) == [["q", "page_name"], []])
        #expect(ConnectorWords.sendsLine(preview.actions[0].sends, to: "en.wikipedia.org") == "Sends words she chooses (q, page name) to en.wikipedia.org.")
        #expect(ConnectorWords.sendsLine([], to: "x") == nil)
        let action = try JSONDecoder().decode(HubConnector.Action.self, from: Data(#"{"id":"find","tier":"read","description":"Finds.","sendsWords":["q"]}"#.utf8))
        #expect(action.sendsWords == ["q"])
    }

    @MainActor @Test func checksThenAddsAFile() async {
        let preview = ManifestPreview(id: "wikipedia", name: "Wikipedia", description: "Summaries.", host: "en.wikipedia.org")
        let hub = FakeConnectorHub(list([]))
        await hub.setManifestAnswer(.success(preview))
        let model = ConnectorsModel(hub: hub, store: FakeTokenStore(), configs: FakeConfigStore())
        await model.checkManifest(fileName: "wikipedia.json", text: "{}")
        #expect(model.manifest?.preview == preview)
        #expect(await hub.manifestsAdded.isEmpty)
        #expect(await model.addManifest() == "wikipedia")
        #expect(await hub.manifestsAdded == ["{}"])
        #expect(model.manifest == nil)
    }

    @MainActor @Test func showsEveryProblemTheHubFound() async {
        let hub = FakeConnectorHub(list([]))
        await hub.setManifestAnswer(.failure(ConnectorHubRefusal(status: 400, message: "The id “github” is already used.\nThe header “Authorization” has a literal Authorization value.")))
        let model = ConnectorsModel(hub: hub, store: FakeTokenStore(), configs: FakeConfigStore())
        await model.checkManifest(fileName: "bad.json", text: "{}")
        #expect(model.manifest?.preview == nil)
        #expect(model.manifest?.problems.count == 2)
        #expect(await model.addManifest() == nil)
        #expect(await hub.manifestsAdded.isEmpty)
    }

    @MainActor @Test func removingTakesItsTokensAndAddressOffThisMac() async {
        let kuma = fromFile("kuma", install: "new111111111")
        let store = FakeTokenStore(["kuma~new111111111.default.api_key": "new-token", "github.default.token": "g-1"])
        let configs = FakeConfigStore(["kuma~new111111111": ["url": "http://192.168.1.5"]])
        let hub = FakeConnectorHub(list([kuma]))
        let model = ConnectorsModel(hub: hub, store: store, configs: configs)
        #expect(await model.remove(kuma))
        #expect(await hub.removedConnectors == ["kuma"])
        #expect(!store.has("kuma~new111111111.default.api_key"))
        #expect(store.has("github.default.token"))
        #expect(configs.config("kuma~new111111111").isEmpty)
        // A built-in can't be removed.
        #expect(!(await model.remove(connector("github", secrets: [secret("token")]))))
    }
}
