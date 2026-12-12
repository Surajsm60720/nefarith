# MCP servers as connectors

Any [MCP](https://modelcontextprotocol.io) server can be a connection. You add it in the Mac app (Settings › Connections › Connectors › MCP servers), press Test, and its tools show up. You pick which ones the companions may use. No server needs code of its own in Nefarith: every server's tools reach a companion the same way, through the same gateway, audit, read-back and yes as the built-in connectors.

## How it works

- **Add.** A server is either a command that runs on this Mac (stdio: a program, its arguments one per line, and env variables) or a web address (Streamable HTTP, falling back to the older HTTP+SSE transport). Env values and headers go in secure fields: they're kept in the Mac's Keychain and pushed to the hub like any connector token, never written to the hub's database. Saving never runs anything. The server starts off, with changes off and no tools.
- **Test.** The server's page shows the exact command first ("Runs this on your Mac: `npx -y @modelcontextprotocol/server-memory@2.2.1`"). Test runs it, or reaches the address, and lists its tools, resources and prompts. On the first Test every tool is turned on. Tools that show up after a later Refresh start off. A tool that's gone loses its setting.
- **Pick.** Each tool has its own switch and an ask mode:
  - *By its kind* (the default): a tool the server marks read-only (`readOnlyHint: true`) is a read and runs straight away. Anything else is a change, including a tool with no hints at all.
  - *Always asks*: even a read is read back and waits for your yes.
  - *Never asks*: it runs like a read, with no yes. Only the Mac app can set this.
- **Use.** A companion sees each server as one connector (`mcp<name>`, such as `mcpmemory`) and its tools as that connector's actions, called with `connector_invoke`. A change is read back ("Run “Create Entities” on Memory, with entities: Alice, person, likes green tea.") and runs only after your clear yes, with the same three-ask cap as other connectors. Changes need **Allow changes** on, like every connector. Because a tool's kind of change can't be read from your words the way "delete the 3pm meeting" can, an MCP change isn't refused when your message didn't name a kind of change. It's always read back instead (`anyAsk` with `alwaysAsk` in `types.ts`).
- **Results.** Text comes first, then structured content when there's no text. Images, audio and files are named with their type and size, never inlined. Each result is wrapped as outside data and cut at about 6,000 characters. A tool that reports an error fails plainly. Token values the hub holds for that server are hidden from what she reads.

## Safety

- A server on this Mac runs as you, as a child process with only `PATH`, `HOME`, `USER`, `LOGNAME`, `SHELL`, `TERM`, `TMPDIR`, `LANG` and `LC_ALL` from the hub's environment, plus the env values you gave it. It never sees the hub's `.env` keys or tokens. It runs in its own working folder under the hub's data folder (`data/mcp/<id>`).
- Only the Mac app can add or edit a server: a web page that could change the command could run anything. A browser or phone can see servers, refresh their tools, turn tools on or off, set "Always asks" and remove a server.
- Addresses must be `http://` or `https://`, with no name or password in them. A token pasted into the command, its arguments or the address is refused, with a pointer to the secret fields. `PATH`, `HOME`, `NODE_OPTIONS`, `DYLD_*` and similar can't be set.
- Servers start when first needed: a Test, a Refresh or a call. Nothing runs at hub start. A server unused for 10 minutes is stopped. A broken connection is reopened, and a read is retried once (a change never is, since it may have gone through). Connecting gives up after 30 seconds. A call gives up when the gateway's own timeout passes. Every server stops when the hub does.
- A server at an address gets none of her words in a reply that already read your data from elsewhere, like a connector from a file.

## Settings and API

| Route | Who | Does |
| --- | --- | --- |
| `GET /api/connectors/mcp` | anyone | Every MCP server, as connector views with an `mcp` part |
| `POST /api/connectors/mcp` | Mac app | Adds one: `{name, transport: "stdio", command, args, env}` or `{name, transport: "http", url, headers}` (`env` and `headers` are names only) |
| `PUT /api/connectors/mcp/:id` | Mac app | Edits it; its connection closes and the next use starts it again |
| `POST /api/connectors/mcp/:id/test`, `/refresh` | anyone | Runs or reaches it and lists its tools (502 with the reason when it can't) |
| `PATCH /api/connectors/mcp/:id/tools` | anyone; `ask: "never"` Mac app only | `{tool, enabled?, ask?}` |
| `PUT /api/connectors/:id/secrets?install=…` | Mac app | Env values (`env_<NAME>`) and header values (`header_<Name>`) |
| `DELETE /api/connectors/:id` | anyone | Removes it; the Mac app deletes its Keychain items |

Servers are kept in the `connector_mcp` table (id, install, config JSON, installed at). Their secrets sit under the install (`<id>~<install>.default.env_X` in the Keychain), so a server added later under the same name never gets an older one's values.

## Code

- `apps/hub/connectors/mcp/client.ts`: the SDK connection (stdio and Streamable HTTP with SSE fallback), the env allowlist, lazy connect, idle stop, reconnect, shutdown.
- `apps/hub/connectors/mcp/schema.ts`: an input schema made small (no `$ref`, formats or patterns, a few levels deep), the short shape she reads, and the zod check built from it with `z.fromJSONSchema`.
- `apps/hub/connectors/mcp/adapter.ts`: a server as a `ConnectorAdapter`. It covers read or change, ask modes, safe action ids (`read-file` becomes `read_file`, then `read_file_2` when two collide), the read-back and result shaping.
- `apps/hub/connectors/mcp/servers.ts`: saved servers, Test and Refresh, tool picks, and mounting each one in the registry.
- `apps/hub/connectors/mcp/routes.ts`: the routes above.
- Mac: `Settings/McpServerCards.swift` (add form, server card, tools card), `Services/Connectors.swift` and `ConnectorModels.swift` (`Mcp`, `McpDraft`).
- Web: the MCP block in `ConnectorsPanel.tsx`, `readMcp`, `testMcpServer` and `setMcpTool` in `connectors.ts`.
- iPhone: not changed. An MCP server shows in its Connectors screen like any connector, with its actions.

SDK: `@modelcontextprotocol/sdk` **1.32.2** (23 Oct 2026, MIT, maintained by the MCP project and Anthropic), pinned exactly. It was the newest release at least two weeks old when this was built.

Prompt cost: her `[connectors]` line lists only action ids per server. `list_connectors` gives each tool's description (up to 300 characters) and a short params shape (up to 300 characters), wrapped as outside data. Nothing is added to the fixed tool list, so the cached prompt prefix holds however many servers are on.

## Tested servers

Integration tests (`apps/hub/connectors/mcp/mcp.test.ts`, `mcp-turn.test.ts`) run the reference servers from `node_modules` over stdio: `@modelcontextprotocol/server-everything` 2.3.1, `server-memory` 2.2.1 and `server-filesystem` 2.4.0 (restricted to a folder under `tmp/mcp-test/`). They also run server-everything over Streamable HTTP. Each test lists the server's tools, calls a read, holds a change for a yes and then runs it, checks the child's environment, and shuts the server down. The same servers were also added through the routes on a second hub, with `npx` at those pinned versions.

How each tool was classed (from its own hints; "change" means read back and run only on your yes):

**server-everything** (16 tools, 8 resources, 4 prompts)
- Read: echo, get-annotated-message, get-env, get-header-params, get-resource-links, get-resource-reference, get-structured-content, get-sum, get-tiny-image, trigger-list-changed, trigger-log-messages, trigger-long-running-operation, trigger-resource-update
- Change: gzip-file-as-resource, toggle-simulated-logging, toggle-subscriber-updates

**server-memory** (9 tools, 1 resource)
- Read: read_graph, search_nodes, open_nodes
- Change: create_entities, create_relations, add_observations, delete_entities, delete_observations, delete_relations

**server-filesystem** (16 tools)
- Read: read_file, read_text_file, read_media_file, read_multiple_files, list_directory, list_directory_with_sizes, directory_tree, search_files, get_file_info, list_allowed_directories
- Change: write_file, append_file, edit_file, create_directory, move_file, copy_file

Note that server-everything marks `trigger-list-changed` and `trigger-resource-update` read-only, though they send notifications. The hub follows the server's hints. Use "Always asks" for a tool whose hints you don't trust.

## Not yet

- Resources and prompts are listed in Settings but she can't use them.
- MCP sign-in (OAuth) isn't supported; use a header with a token.
- Changes can't be undone from here: MCP has no undo.
