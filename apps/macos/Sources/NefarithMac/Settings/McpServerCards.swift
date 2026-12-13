import SwiftUI

// MARK: - Add an MCP server

/// Settings › Connections › Connectors: add an MCP server (a command on this Mac or a web address).
/// Saving never runs it: the server's page shows the exact command, and its Test runs it the first time.
/// Env values and headers are typed into secure fields and kept in the Keychain, never on the hub's disk.
struct AddMcpServerCard: View {
    let connectors: ConnectorsModel
    let open: (String) -> Void

    @State private var adding = false
    @State private var draft = McpDraft()

    var body: some View {
        SettingsCard(title: "MCP servers", footer: adding ? nil : "An MCP server brings its own tools. You pick which ones she can use, and changes always wait for your yes.") {
            if adding {
                McpServerForm(connectors: connectors, draft: $draft, saveTitle: "Add Server", onCancel: cancel) {
                    Task {
                        if let id = await connectors.addMcpServer(draft) {
                            cancel()
                            open(id)
                        }
                    }
                }
            } else {
                CardRow(divider: false) {
                    VStack(alignment: .leading, spacing: 1) {
                        Text("Add an MCP server")
                        Text("A command that runs on this Mac, or a server at a web address.")
                            .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    }
                } trailing: {
                    Button("Add Server…") {
                        draft = McpDraft()
                        connectors.clearMcpProblem()
                        adding = true
                    }
                }
            }
        }
    }

    private func cancel() {
        adding = false
        draft = McpDraft()
        connectors.clearMcpProblem()
    }
}

/// The fields for a server: name, where it runs, the command and its arguments or the address, and secrets.
struct McpServerForm: View {
    let connectors: ConnectorsModel
    @Binding var draft: McpDraft
    let saveTitle: String
    /// Editing a saved server: a secret left empty keeps what's in the Keychain.
    var editing = false
    let onCancel: () -> Void
    let onSave: () -> Void

    private var onThisMac: Bool { draft.transport == "stdio" }

    var body: some View {
        CardRow {
            Text("Name")
        } trailing: {
            TextField("Name", text: $draft.name, prompt: Text("Memory"))
                .labelsHidden().textFieldStyle(.roundedBorder).autocorrectionDisabled()
                .frame(width: 260)
                .accessibilityLabel("Server name")
        }
        CardRow {
            Text("Runs")
        } trailing: {
            Picker("Runs", selection: $draft.transport) {
                Text("On this Mac").tag("stdio")
                Text("At an address").tag("http")
            }
            .labelsHidden()
            .pickerStyle(.segmented)
            .frame(width: 260)
        }
        if onThisMac {
            CardRow {
                VStack(alignment: .leading, spacing: 1) {
                    Text("Command")
                    Text("The program only, like npx or uvx.").font(.caption).foregroundStyle(.secondary)
                }
            } trailing: {
                TextField("Command", text: $draft.command, prompt: Text("npx"))
                    .labelsHidden().textFieldStyle(.roundedBorder).autocorrectionDisabled()
                    .font(.callout.monospaced())
                    .frame(width: 260)
                    .accessibilityLabel("Command")
            }
            CardRow {
                VStack(alignment: .leading, spacing: 1) {
                    Text("Arguments")
                    Text("One per line. Tokens go under Secrets.").font(.caption).foregroundStyle(.secondary)
                }
            } trailing: {
                TextEditor(text: $draft.argsText)
                    .font(.callout.monospaced())
                    .autocorrectionDisabled()
                    .scrollContentBackground(.hidden)
                    .padding(4)
                    .background(RoundedRectangle(cornerRadius: 6).fill(Color(nsColor: .textBackgroundColor)))
                    .overlay(RoundedRectangle(cornerRadius: 6).stroke(Color.primary.opacity(0.15)))
                    .frame(width: 260, height: 64)
                    .accessibilityLabel("Arguments, one per line")
            }
        } else {
            CardRow {
                VStack(alignment: .leading, spacing: 1) {
                    Text("Address")
                    Text("http:// or https://").font(.caption).foregroundStyle(.secondary)
                }
            } trailing: {
                TextField("Address", text: $draft.url, prompt: Text("https://example.com/mcp"))
                    .labelsHidden().textFieldStyle(.roundedBorder).autocorrectionDisabled()
                    .font(.callout.monospaced())
                    .frame(width: 260)
                    .accessibilityLabel("Server address")
            }
        }
        secretRows
        if onThisMac && !draft.commandLine.isEmpty {
            CardRow {
                VStack(alignment: .leading, spacing: 4) {
                    Text("This runs as you, on this Mac:")
                        .font(.caption).foregroundStyle(.secondary)
                    Text(draft.commandLine)
                        .font(.callout.monospaced())
                        .textSelection(.enabled)
                        .fixedSize(horizontal: false, vertical: true)
                }
            } trailing: { EmptyView() }
        }
        CardRow(divider: false) {
            if let problem = connectors.mcpProblem {
                Text(problem).font(.caption).foregroundStyle(.orange).fixedSize(horizontal: false, vertical: true)
            } else {
                Text(editing ? "Saving stops it if it's running. Test runs it again." : "It's saved off and doesn't run until you press Test.")
                    .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
        } trailing: {
            HStack(spacing: Theme.Space.s) {
                Button("Cancel", action: onCancel)
                Button(saveTitle, action: onSave)
                    .buttonStyle(.glassProminent)
                    .disabled(!draft.canSave || connectors.mcpBusy)
                    .keyboardShortcut(.defaultAction)
            }
        }
    }

    @ViewBuilder private var secretRows: some View {
        CardRow {
            VStack(alignment: .leading, spacing: 1) {
                Text(onThisMac ? "Secrets" : "Headers")
                Text(onThisMac ? "Env variables it needs, like API_KEY. Kept in your Keychain." : "Like Authorization. Values are kept in your Keychain.")
                    .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
        } trailing: {
            Button(onThisMac ? "Add Variable" : "Add Header") { draft.secrets.append(.init()) }
        }
        ForEach($draft.secrets) { $field in
            CardRow {
                TextField("Name", text: $field.name, prompt: Text(onThisMac ? "API_KEY" : "Authorization"))
                    .labelsHidden().textFieldStyle(.roundedBorder).autocorrectionDisabled()
                    .font(.callout.monospaced())
                    .frame(width: 170)
                    .accessibilityLabel(onThisMac ? "Variable name" : "Header name")
            } trailing: {
                HStack(spacing: 6) {
                    SecureField("Value", text: $field.value, prompt: Text(editing ? "Leave empty to keep" : "Value"))
                        .labelsHidden().textFieldStyle(.roundedBorder)
                        .frame(width: 200)
                        .accessibilityLabel("Value for \(field.name.isEmpty ? "this" : field.name)")
                    Button {
                        draft.secrets.removeAll { $0.id == field.id }
                    } label: {
                        Image(systemName: "minus.circle")
                    }
                    .buttonStyle(.borderless)
                    .accessibilityLabel("Remove \(field.name.isEmpty ? "this one" : field.name)")
                }
            }
        }
    }
}

// MARK: - A server's page

/// How the server runs (the exact command, or its address), Test with what it found, Edit and Remove.
struct McpServerCard: View {
    let connectors: ConnectorsModel
    let connector: HubConnector
    let mcp: Mcp

    @State private var editing = false
    @State private var draft = McpDraft()
    @State private var confirmRemove = false

    var body: some View {
        SettingsCard(title: "Server", footer: editing ? nil : footer) {
            if editing {
                McpServerForm(connectors: connectors, draft: $draft, saveTitle: "Save", editing: true, onCancel: { editing = false; connectors.clearMcpProblem() }) {
                    Task { if await connectors.editMcpServer(connector, draft) { editing = false } }
                }
            } else {
                CardRow {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(mcp.onThisMac ? "Runs this on your Mac" : "Connects to")
                        Text(mcp.onThisMac ? mcp.commandLine : mcp.url)
                            .font(.callout.monospaced())
                            .foregroundStyle(.secondary)
                            .textSelection(.enabled)
                            .fixedSize(horizontal: false, vertical: true)
                        if mcp.changedOnPhone {
                            Text("Changed from your phone. Check the address before you add a token, then save it here to use it.")
                                .font(.caption)
                                .foregroundStyle(.orange)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                } trailing: {
                    Button("Edit…") {
                        draft = McpDraft(editing: connector)
                        connectors.clearMcpProblem()
                        editing = true
                    }
                }
                CardRow {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(mcp.testedAt == nil ? "Not tested yet" : "Tools")
                        testLine
                    }
                } trailing: {
                    let testing = connectors.isTestingMcp(connector)
                    Button(testing ? "Testing…" : (mcp.testedAt == nil ? "Test" : "Refresh Tools")) {
                        Task { await connectors.testMcp(connector) }
                    }
                    .buttonStyle(.glassProminent)
                    .disabled(testing)
                    .help(mcp.onThisMac ? "Runs the command above and lists its tools." : "Reaches the address and lists its tools.")
                }
                CardRow(divider: false) {
                    VStack(alignment: .leading, spacing: 1) {
                        Text("Remove \(connector.name)")
                        Text(connector.secrets.isEmpty ? "You can add it again later." : "Its secrets leave your Keychain too.")
                            .font(.caption).foregroundStyle(.secondary)
                    }
                } trailing: {
                    Button("Remove…", role: .destructive) { confirmRemove = true }
                        .disabled(connectors.manifestBusy)
                }
            }
        }
        .confirmationDialog("Remove \(connector.name)?", isPresented: $confirmRemove) {
            Button("Remove", role: .destructive) { Task { await connectors.remove(connector) } }
        } message: {
            Text("She can't use its tools after this. You can add it again later.")
        }
    }

    @ViewBuilder private var testLine: some View {
        if let result = connectors.mcpTest(connector) {
            Label(result.line, systemImage: result.ok ? "checkmark" : "xmark")
                .font(.caption)
                .foregroundStyle(result.ok ? Color.green : Color.red)
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
        } else if mcp.testedAt == nil {
            Text(mcp.onThisMac ? "Test runs the command above for the first time and lists what it can do." : "Test reaches the address and lists what it can do.")
                .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
        } else {
            Text(summary).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
        }
    }

    private var summary: String {
        let on = mcp.tools.filter(\.enabled).count
        var line = "\(on) of \(mcp.tools.count) tool\(mcp.tools.count == 1 ? "" : "s") on"
        if let server = mcp.server { line = "\(server.name)\(server.version.isEmpty ? "" : " \(server.version)"): " + line }
        let extra = [mcp.resources.isEmpty ? nil : "\(mcp.resources.count) resources", mcp.prompts.isEmpty ? nil : "\(mcp.prompts.count) prompts"].compactMap { $0 }
        if !extra.isEmpty { line += ". It also offers \(extra.joined(separator: " and ")), which she can't use yet." }
        return line
    }

    private var footer: String {
        mcp.onThisMac
            ? "It runs as you, with \(mcp.env.isEmpty ? "no secrets" : "only its secrets") and a few basics like PATH and HOME. It stops when Nefarith quits."
            : (mcp.headers.isEmpty ? "Nothing but the requests themselves is sent." : "Only its headers are sent with each request.")
    }
}

/// Every tool the server listed: on or off, what kind it is, and whether she asks first.
struct McpToolsCard: View {
    let connectors: ConnectorsModel
    let connector: HubConnector
    let mcp: Mcp

    var body: some View {
        SettingsCard(title: "Tools", footer: "Changes are read back to you and only run after your yes. A tool with no hints from its server counts as a change.") {
            ForEach(Array(mcp.tools.enumerated()), id: \.element.id) { i, tool in
                McpToolRow(connectors: connectors, connector: connector, tool: tool, divider: i < mcp.tools.count - 1)
            }
        }
    }
}

private struct McpToolRow: View {
    let connectors: ConnectorsModel
    let connector: HubConnector
    let tool: Mcp.Tool
    let divider: Bool

    var body: some View {
        CardRow(divider: divider) {
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(tool.label)
                    Text(tool.reads ? "Reads" : "Changes")
                        .font(.caption.weight(.medium))
                        .foregroundStyle(tool.reads ? Color.secondary : Color.orange)
                        .padding(.horizontal, 7)
                        .padding(.vertical, 2)
                        .background(Capsule().fill((tool.reads ? Color.primary : Color.orange).opacity(0.1)))
                }
                if !tool.description.isEmpty {
                    Text(tool.description)
                        .font(.caption).foregroundStyle(.secondary)
                        .lineLimit(2)
                        .help(tool.description)
                }
            }
            .opacity(tool.enabled ? 1 : 0.6)
        } trailing: {
            HStack(spacing: Theme.Space.s) {
                Picker("Asks", selection: Binding(get: { tool.ask }, set: { value in Task { await connectors.setMcpTool(connector, tool, ask: value) } })) {
                    Text(tool.reads ? "Doesn't ask" : "Asks first").tag("auto")
                    Text("Always asks").tag("always")
                    Text("Never asks").tag("never")
                }
                .labelsHidden()
                .frame(width: 130)
                .disabled(!tool.enabled)
                .accessibilityLabel("When \(tool.label) asks first")
                Toggle(
                    "Let her use \(tool.label)",
                    isOn: Binding(get: { tool.enabled }, set: { value in Task { await connectors.setMcpTool(connector, tool, enabled: value) } })
                )
                .labelsHidden()
                .toggleStyle(.flow)
            }
        }
    }
}
