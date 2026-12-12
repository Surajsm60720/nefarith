import Foundation
import Testing
@testable import NefarithMac

/// A hub with one MCP server route set, recording what was sent.
actor McpHub: ConnectorHub {
    var listed: ConnectorList
    private(set) var added: [[String: String]] = []
    private(set) var puts: [(id: String, values: [String: String?], install: String?)] = []
    private(set) var tools: [(tool: String, enabled: Bool?, ask: String?)] = []
    private(set) var removed: [String] = []

    init(_ list: ConnectorList) { listed = list }

    func list() async throws -> ConnectorList { listed }
    func putSecrets(_ id: String, _ values: [String: String?], install: String?) async throws { puts.append((id, values, install)) }
    func setEnabled(_ id: String, _ on: Bool) async throws {}
    func setConfig(_ id: String, _ values: [String: String]) async throws {}
    func setMaster(_ on: Bool) async throws {}
    func check(_ id: String) async throws -> ConnectorCheck { ConnectorCheck(ok: true, detail: nil) }
    func putAccountSecrets(_ id: String, _ account: String, _ values: [String: String?]) async throws -> String { account }
    func deleteAccount(_ id: String, _ account: String) async throws {}
    func setAllowChanges(_ id: String, _ on: Bool) async throws {}
    func setAskFirst(_ id: String, _ on: Bool) async throws {}
    func checkManifest(_ text: String) async throws -> ManifestPreview { throw HubClient.Failure(message: "no") }
    func addManifest(_ text: String) async throws {}
    func removeConnector(_ id: String) async throws { removed.append(id) }

    func addMcpServer(_ draft: McpDraft) async throws -> HubConnector {
        if draft.command.contains(" ") { throw ConnectorHubRefusal(status: 400, message: "Put the program in Command and each argument on its own line under Arguments.") }
        added.append(draft.body.compactMapValues { $0 as? String })
        return listed.connectors[0]
    }
    func editMcpServer(_ id: String, _ draft: McpDraft) async throws -> HubConnector { listed.connectors[0] }
    func setMcpTool(_ id: String, tool: String, enabled: Bool?, ask: String?) async throws {
        if ask == "never" { throw ConnectorHubRefusal(status: 403, message: "Letting a tool run with no yes is set in the Mac app.") }
        tools.append((tool, enabled, ask))
    }
}

private let serverJSON = """
{"master":{"enabled":true,"source":"setting"},"hub":"hub-1","connectors":[{
  "id":"mcpmemory","name":"Memory","blurb":"MCP server on this Mac.","kind":"mcp","category":"other","icon":"puzzlepiece.extension",
  "enabled":false,"status":"off","statusText":"Off.","allowChanges":false,"askFirst":true,
  "secrets":[{"key":"env_MEMORY_FILE_PATH","label":"MEMORY_FILE_PATH","help":"","set":false,"source":null,"envName":"X","optional":false}],
  "config":[],"actions":[{"id":"read_graph","tier":"read","description":"Read it."}],
  "plugin":{"install":"abc123","address":"","host":"","ownerTyped":false,"installedAt":"2026-12-12T01:00:00Z"},
  "mcp":{"transport":"stdio","command":"npx","args":["-y","@modelcontextprotocol/server-memory@2.2.1"],
    "commandLine":"npx -y @modelcontextprotocol/server-memory@2.2.1","url":"","env":["MEMORY_FILE_PATH"],"headers":[],
    "tools":[{"name":"read_graph","action":"read_graph","title":"Read Graph","description":"The whole graph.","kind":"read","destructive":false,"hinted":true,"enabled":true,"ask":"auto","tier":"read","params":"no params"},
             {"name":"create_entities","action":"create_entities","title":"","description":"","kind":"change","destructive":false,"hinted":true,"enabled":false,"ask":"auto","tier":"write","params":"{}"}],
    "resources":["Graph"],"prompts":[],"server":{"name":"memory-server","version":"2.2.1"},"testedAt":"2026-12-12T01:00:00Z","running":false}
}]}
"""

private func list() throws -> ConnectorList { try JSONDecoder().decode(ConnectorList.self, from: Data(serverJSON.utf8)) }
/// The same server at an address, with one header kept in the Keychain.
private func remoteList() throws -> ConnectorList {
    let json = serverJSON
        .replacingOccurrences(of: #""transport":"stdio""#, with: #""transport":"http""#)
        .replacingOccurrences(of: #""url":"","env""#, with: #""url":"https://one.example.com/mcp","env""#)
        .replacingOccurrences(of: #""env":["MEMORY_FILE_PATH"],"headers":[]"#, with: #""env":[],"headers":["Authorization"]"#)
        .replacingOccurrences(of: #""key":"env_MEMORY_FILE_PATH","label":"MEMORY_FILE_PATH""#, with: #""key":"header_Authorization","label":"Authorization""#)
    return try JSONDecoder().decode(ConnectorList.self, from: Data(json.utf8))
}


@Suite("MCP servers in Settings")
@MainActor
struct McpServerTests {
    @Test("reads a server, its exact command and its tools from the hub")
    func decodes() throws {
        let connector = try #require(try list().connectors.first)
        let mcp = try #require(connector.mcp)
        #expect(connector.isMcp)
        #expect(mcp.onThisMac)
        #expect(mcp.commandLine == "npx -y @modelcontextprotocol/server-memory@2.2.1")
        #expect(mcp.tools.map(\.label) == ["Read Graph", "create_entities"])
        #expect(mcp.tools[0].reads && !mcp.tools[1].reads)
        #expect(mcp.server?.version == "2.2.1")
        // Its secrets are kept under its install, like a connector from a file.
        #expect(connector.keychainID == "mcpmemory~abc123")
    }

    @Test("an older hub's connector has no MCP part")
    func olderHub() throws {
        let json = #"{"id":"system","name":"System","blurb":"","enabled":true,"status":"ready","statusText":"On.","secrets":[]}"#
        let connector = try JSONDecoder().decode(HubConnector.self, from: Data(json.utf8))
        #expect(connector.mcp == nil)
        #expect(!connector.isMcp)
    }

    @Test("a draft shows the exact command before it runs, and sends names of secrets, never values")
    func draft() {
        var draft = McpDraft()
        draft.name = "Files"
        draft.command = "npx"
        draft.argsText = "-y\n@modelcontextprotocol/server-filesystem@2.4.0\n\n/Users/me/My Notes\n"
        draft.secrets = [.init(name: "API_KEY", value: "s3cret"), .init(name: " ", value: "x")]
        #expect(draft.args == ["-y", "@modelcontextprotocol/server-filesystem@2.4.0", "/Users/me/My Notes"])
        #expect(draft.commandLine == "npx -y @modelcontextprotocol/server-filesystem@2.4.0 '/Users/me/My Notes'")
        #expect(draft.canSave)
        #expect(draft.body["env"] as? [String] == ["API_KEY"])
        #expect(!(String(describing: draft.body).contains("s3cret")))
        #expect(draft.key("API_KEY") == "env_API_KEY")
        #expect(McpDraft.quote("it's") == "'it'\\''s'")

        draft.transport = "http"
        draft.url = "ftp://example.com"
        #expect(!draft.canSave)
        draft.url = "https://example.com/mcp"
        #expect(draft.canSave)
        #expect(draft.body["headers"] as? [String] == ["API_KEY"])
        #expect(draft.key("Authorization") == "header_Authorization")
    }

    @Test("adding keeps each secret in the Keychain under the server's install, then sends it")
    func addKeepsSecrets() async throws {
        let hub = McpHub(try list())
        let store = FakeTokenStore()
        let model = ConnectorsModel(hub: hub, store: store, configs: FakeConfigStore())
        var draft = McpDraft()
        draft.name = "Memory"
        draft.command = "npx"
        draft.argsText = "-y\n@modelcontextprotocol/server-memory@2.2.1"
        draft.secrets = [.init(name: "MEMORY_FILE_PATH", value: "/tmp/memory.jsonl")]
        let id = await model.addMcpServer(draft)
        #expect(id == "mcpmemory")
        #expect(store.token("mcpmemory~abc123.default.env_MEMORY_FILE_PATH") == "/tmp/memory.jsonl")
        let puts = await hub.puts
        #expect(puts.count == 1)
        #expect(puts.first?.install == "abc123")
        #expect(puts.first?.values["env_MEMORY_FILE_PATH"] == .some("/tmp/memory.jsonl"))
        #expect(await hub.added.first?["command"] == "npx")

        // Removing it takes its secret out of the Keychain too.
        let connector = try #require(model.connector("mcpmemory"))
        #expect(await model.remove(connector))
        #expect(store.token("mcpmemory~abc123.default.env_MEMORY_FILE_PATH") == nil)
    }

    @Test("a header's value leaves the Keychain when the address moves to another host")
    func headerDroppedOnHostChange() async throws {
        let hub = McpHub(try remoteList())
        let store = FakeTokenStore()
        let account = "mcpmemory~abc123.default.header_Authorization"
        store.save("Bearer for-one", account)
        let model = ConnectorsModel(hub: hub, store: store, configs: FakeConfigStore())
        await model.refresh()
        let connector = try #require(model.connector("mcpmemory"))
        #expect(connector.mcp?.url == "https://one.example.com/mcp")
        var draft = McpDraft(editing: connector)
        draft.url = "https://one.example.com/v2/mcp"
        #expect(await model.editMcpServer(connector, draft))
        #expect(store.token(account) == "Bearer for-one")
        draft.url = "https://two.example.com/mcp"
        #expect(await model.editMcpServer(connector, draft))
        #expect(store.token(account) == nil)
        #expect(ConnectorsModel.mcpHost("https://One.example.com:8443/x") == "one.example.com:8443")
    }

    @Test("says why the hub refused a server, and a tool's ask mode the hub keeps for the Mac")
    func refusals() async throws {
        let hub = McpHub(try list())
        let model = ConnectorsModel(hub: hub, store: FakeTokenStore(), configs: FakeConfigStore())
        var draft = McpDraft()
        draft.name = "Bad"
        draft.command = "npx -y thing"
        #expect(await model.addMcpServer(draft) == nil)
        #expect(model.mcpProblem?.contains("Arguments") == true)

        await model.refresh()
        let connector = try #require(model.connector("mcpmemory"))
        let tool = try #require(connector.mcp?.tools.last)
        await model.setMcpTool(connector, tool, enabled: true)
        #expect(await hub.tools.first?.enabled == true)
        await model.setMcpTool(connector, tool, ask: "never")
        #expect(model.problem?.contains("Mac app") == true)
    }
}
