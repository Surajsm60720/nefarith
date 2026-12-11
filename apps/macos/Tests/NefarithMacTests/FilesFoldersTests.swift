import Foundation
import Testing
@testable import NefarithMac

/// Files' folders in Settings: what the hub lists, and adding (only from here) and removing through it.
actor FolderHub: ConnectorHub {
    var listed: ConnectorList?
    var refuseAdd: ConnectorHubRefusal?
    private(set) var added: [(path: String, write: Bool)] = []
    private(set) var removed: [String] = []

    init(_ list: ConnectorList?) { listed = list }
    func setRefuseAdd(_ refusal: ConnectorHubRefusal?) { refuseAdd = refusal }

    func list() async throws -> ConnectorList {
        guard let listed else { throw HubClient.Failure(message: "down") }
        return listed
    }
    func addFolder(_ path: String, write: Bool) async throws {
        if let refuseAdd { throw refuseAdd }
        added.append((path, write))
    }
    func removeFolder(_ id: String) async throws { removed.append(id) }

    func putSecrets(_ id: String, _ values: [String: String?], install: String?) async throws {}
    func setEnabled(_ id: String, _ on: Bool) async throws {}
    func setConfig(_ id: String, _ values: [String: String], askToUnlock: Bool) async throws {}
    func setMaster(_ on: Bool) async throws {}
    func check(_ id: String, askToUnlock: Bool) async throws -> ConnectorCheck { ConnectorCheck(ok: true, detail: nil) }
    func putAccountSecrets(_ id: String, _ account: String, _ values: [String: String?], askToUnlock: Bool) async throws -> String { account }
    func deleteAccount(_ id: String, _ account: String, askToUnlock: Bool) async throws {}
    func setAllowChanges(_ id: String, _ on: Bool) async throws {}
    func setAskFirst(_ id: String, _ on: Bool) async throws {}
    func checkManifest(_ text: String) async throws -> ManifestPreview { throw HubClient.Failure(message: "no") }
    func addManifest(_ text: String) async throws {}
    func removeConnector(_ id: String) async throws {}
}

@Suite("Files folders")
@MainActor
struct FilesFoldersTests {
    static let json = """
    {"master":{"enabled":true,"source":"default"},"connectors":[
      {"id":"files","name":"Files","blurb":"Reads text files in folders you pick.","enabled":true,"status":"ready","statusText":"On.","secrets":[],
       "folders":[
         {"id":"a1","name":"Notes","path":"/Users/me/Notes","mode":"read","addedAt":"2026-12-08T00:00:00Z","problem":null},
         {"id":"b2","name":"Drafts","path":"/Users/me/Drafts","mode":"write","addedAt":"2026-12-08T00:00:01Z","problem":"It isn't there any more."}
       ]},
      {"id":"system","name":"System Analyzer","blurb":"Disk.","enabled":false,"status":"off","statusText":"Off.","secrets":[]}
    ]}
    """

    static func list() throws -> ConnectorList { try JSONDecoder().decode(ConnectorList.self, from: Data(json.utf8)) }

    @Test func readsFoldersOnlyForFiles() throws {
        let list = try Self.list()
        let files = try #require(list.connectors.first { $0.id == "files" })
        #expect(files.usesFolders)
        #expect(files.folders?.map(\.name) == ["Notes", "Drafts"])
        #expect(files.folders?.map(\.canWrite) == [false, true])
        #expect(files.folders?.last?.problem == "It isn't there any more.")
        let system = try #require(list.connectors.first { $0.id == "system" })
        #expect(!system.usesFolders)
    }

    @Test func addsAndRemovesThroughTheHub() async throws {
        let hub = FolderHub(try Self.list())
        let model = ConnectorsModel(hub: hub, store: FakeTokenStore(), configs: FakeConfigStore())
        await model.refresh()
        await model.addFolder(URL(fileURLWithPath: "/Users/me/Projects/Plan Notes"), write: true)
        let added = await hub.added
        #expect(added.map(\.path) == ["/Users/me/Projects/Plan Notes"])
        #expect(added.map(\.write) == [true])
        #expect(model.problem == nil)

        await hub.setRefuseAdd(ConnectorHubRefusal(status: 400, message: "That folder is too wide."))
        await model.addFolder(URL(fileURLWithPath: "/"), write: false)
        #expect(model.problem == "That folder is too wide.")

        let notes = try #require(model.connector("files")?.folders?.first)
        await model.removeFolder(notes)
        #expect(await hub.removed == ["a1"])
        #expect(model.problem == nil)
    }
}
