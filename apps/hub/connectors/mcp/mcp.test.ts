import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import Fastify from "fastify";
import { afterAll, beforeAll, describe, it } from "vitest";
import type { EventStream } from "../../sse.ts";
import { createConnectors, type Connectors } from "../gateway.ts";
import { registerConnectorRoutes } from "../routes.ts";
import { createConnectorSecrets } from "../secrets.ts";
import { createConnectorStore } from "../store.ts";
import type { ConnectorView, McpToolView } from "../types.ts";
import { actionIds, serverId, shapeResult, tierFor } from "./adapter.ts";
import { serverEnv } from "./client.ts";
import { checkServerInput, commandLine, urlProblem } from "./config.ts";
import { inputValidator, schemaShape, simplifySchema } from "./schema.ts";

/**
 * MCP servers as connectors (docs/apps/mcp.md), against real servers: the reference servers
 * (server-everything, server-memory, server-filesystem) run over stdio from node_modules, and
 * server-everything over Streamable HTTP. Everything they write goes under tmp/mcp-test/.
 */

const ROOT = resolve(import.meta.dirname, "../../../..");
const PKG = (name: string) => join(ROOT, "node_modules/@modelcontextprotocol", name, "dist/index.js");
const TEST_ROOT = join(ROOT, "tmp/mcp-test");
const NODE = process.execPath;
const NATIVE = { native: true } as const;
/** What the hub's own environment holds that a server must never see. */
const HUB_ENV = { PATH: process.env.PATH, HOME: process.env.HOME, ANTHROPIC_API_KEY: "sk-ant-fake-for-tests", NEF_CONNECTOR_GITHUB_TOKEN: "fake-hub-token", NEF_DATA_DIR: "/somewhere" };

function hub(name: string): { connectors: Connectors; dir: string; close: () => Promise<void> } {
  mkdirSync(TEST_ROOT, { recursive: true });
  const dir = mkdtempSync(join(TEST_ROOT, `${name}-`));
  const db = new DatabaseSync(":memory:");
  const connectors = createConnectors({
    store: createConnectorStore(db),
    secrets: createConnectorSecrets({}),
    adapters: [],
    master: () => ({ enabled: true, source: "setting" }),
    mcpDir: join(dir, "work"),
    mcpBaseEnv: HUB_ENV,
    timeoutMs: 20_000,
  });
  return {
    connectors,
    dir,
    close: async () => {
      await connectors.shutdown();
      db.close();
      if (process.env.NEF_MCP_KEEP !== "1") rmSync(dir, { recursive: true, force: true });
    },
  };
}

/**
 * Adds a stdio server, pushes its secrets, tests it and turns it on with changes on. The first Test turns on
 * only the tools hinted read-only (checked here); the Mac app then turns on the rest unless `all` is false.
 */
async function addStdio(connectors: Connectors, name: string, args: string[], env: Record<string, string> = {}, all = true) {
  const added = connectors.addMcpServer({ name, transport: "stdio", command: NODE, args, env: Object.keys(env) });
  assert.ok(added.ok, added.ok ? "" : added.error);
  const id = added.connector.id;
  if (Object.keys(env).length) {
    const pushed = await connectors.setAccountSecrets(id, "default", Object.fromEntries(Object.entries(env).map(([key, value]) => [`env_${key}`, value])));
    assert.ok(pushed.ok);
  }
  const tested = await connectors.testMcpServer(id);
  assert.ok(tested?.ok, tested && !tested.ok ? tested.error : "no server");
  for (const tool of tested.tools) assert.equal(tool.enabled, tool.kind === "read" && tool.hinted, `${tool.name} on after the first Test`);
  if (all) for (const tool of tested.tools) if (!tool.enabled) assert.ok(connectors.setMcpTool(id, tool.name, { enabled: true }, NATIVE).ok);
  const on = connectors.patch(id, { enabled: true, allowChanges: true }, NATIVE);
  assert.ok(on.ok);
  return { id, tools: tested.tools, view: connectors.view(id)! };
}

const classes = (tools: McpToolView[]) => Object.fromEntries(tools.map((tool) => [tool.name, tool.kind]));
const caller = (thread: string) => ({ threadId: thread, agent: "nef", ownerAsks: [], ownerWords: ["go on"], ownerMessage: "o1", replyMessage: "r1" });

/** A change: read back and held, then run on the owner's yes. */
async function changeOnYes(connectors: Connectors, thread: string, connector: string, action: string, params: unknown) {
  const queued = await connectors.invoke({ connector, action, params }, caller(thread));
  assert.equal(queued.kind, "pending", queued.content);
  const pending = /id="([^"]+)"/.exec(queued.content)![1]!;
  connectors.ownerSaid(thread, "o2", "yes", { id: "r1", agent: "nef" });
  const ran = await connectors.confirm({ pending }, { threadId: thread, agent: "nef", ownerMessage: "o2" });
  return { queued, ran };
}

/** The tool list each server gave, for docs/apps/mcp.md. */
const exposed: Record<string, { name: string; kind: string; tier: string }[]> = {};

describe("MCP pieces", () => {
  it("keeps what a model can use of a schema and checks params against it", () => {
    const schema = simplifySchema({
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        path: { type: "string", description: "Where\nto look", format: "uri", pattern: "^/" },
        head: { type: "integer", minimum: 1 },
        ref: { $ref: "#/$defs/Thing" },
        mode: { enum: ["a", "b"] },
      },
      required: ["path", "missing"],
      $defs: { Thing: { type: "object" } },
    });
    assert.deepEqual(schema.required, ["path"]);
    assert.deepEqual(schema.properties!.ref, {});
    assert.equal(schema.properties!.path!.description, "Where to look");
    assert.equal(schemaShape(schema), `{"path": string, "head"?: integer, "ref"?: any, "mode"?: "a"|"b"}`);
    const check = inputValidator(schema);
    assert.equal(check.safeParse({ path: "/x" }).success, true);
    assert.equal(check.safeParse({ head: 2 }).success, false);
    assert.equal(check.safeParse({ path: "/x", mode: "c" }).success, false);
    // Something that isn't a schema at all still gives an object schema.
    // Something that isn't a schema at all still gives an object schema: any object, the server checks it.
    assert.deepEqual(simplifySchema("nonsense"), { type: "object", properties: {}, loose: true });
    // Her params can't carry a key the tool doesn't list.
    assert.equal(check.safeParse({ path: "/x", extra: "data" }).success, false);
  });

  it("names tools and servers safely, with collisions numbered", () => {
    const ids = actionIds(["read-file", "read_file", "Read File", "9lives", "名前"]);
    assert.deepEqual([...ids.values()], ["read_file", "read_file_2", "read_file_3", "t_9lives", "tool"]);
    const taken = new Set(["mcpmemory"]);
    assert.equal(serverId("Memory", (id) => taken.has(id)), "mcpmemory2");
    assert.equal(serverId("My GitHub!", () => false), "mcpmygithub");
  });

  it("classes tools by their hints, with the owner's override", () => {
    assert.equal(tierFor({ readOnly: true }, { ask: "auto" }), "read");
    assert.equal(tierFor({ readOnly: false }, { ask: "auto" }), "write");
    assert.equal(tierFor({ readOnly: true }, { ask: "always" }), "write");
    assert.equal(tierFor({ readOnly: false }, { ask: "never" }), "read");
  });

  it("checks what the owner typed", () => {
    assert.equal(urlProblem("file:///etc/passwd"), "The address must start with http:// or https://.");
    assert.equal(urlProblem("javascript:alert(1)"), "The address must start with http:// or https://.");
    assert.match(urlProblem("https://me:pw@example.com/mcp")!, /name and password/);
    assert.equal(urlProblem("https://example.com/mcp"), null);
    const pasted = checkServerInput({ name: "x", transport: "stdio", command: "npx -y @modelcontextprotocol/server-memory" });
    assert.ok(!pasted.ok && /Arguments/.test(pasted.error));
    const token = checkServerInput({ name: "x", transport: "stdio", command: "npx", args: ["--token", "ghp_abcdefghijklmnop1234"] });
    assert.ok(!token.ok && /token/.test(token.error));
    const path = checkServerInput({ name: "x", transport: "stdio", command: "npx", env: ["PATH"] });
    assert.ok(!path.ok);
    const ok = checkServerInput({ name: "  Files  ", transport: "stdio", command: "npx", args: ["-y", "pkg@1.0.0", "/tmp/my dir"], env: ["API_KEY"] });
    assert.ok(ok.ok);
    assert.equal(ok.server.name, "Files");
    assert.equal(commandLine(ok.server), "npx -y pkg@1.0.0 '/tmp/my dir'");
  });

  it("gives a server only the plain variables from the hub's environment", () => {
    const env = serverEnv({ MEMORY_FILE_PATH: "/tmp/m.jsonl" }, HUB_ENV);
    assert.deepEqual(Object.keys(env).sort(), ["HOME", "MEMORY_FILE_PATH", "PATH"]);
  });

  it("puts text first and names images instead of inlining them", () => {
    const shaped = shapeResult({ content: [{ type: "text", text: "hi" }, { type: "image", mimeType: "image/png", data: "A".repeat(4000) }] });
    assert.equal(shaped.text, "hi");
    assert.deepEqual(shaped.also, ["image (image/png, 3 KB), not shown"]);
    assert.deepEqual(shapeResult({ content: [], structuredContent: { temp: 3 } }), { data: { temp: 3 } });
  });
});

describe("real MCP servers over stdio", () => {
  const made: { close: () => Promise<void> }[] = [];
  afterAll(async () => {
    for (const one of made) await one.close();
  });

  it("server-everything: lists its tools, reads, holds a change for a yes, and never sees the hub's secrets", { timeout: 60_000 }, async () => {
    const h = hub("everything");
    made.push(h);
    const { id, tools } = await addStdio(h.connectors, "Everything", [PKG("server-everything"), "stdio"], { GREETING_WORD: "hello-from-settings" });
    assert.equal(id, "mcpeverything");
    exposed.everything = tools.map(({ name, kind, tier }) => ({ name, kind, tier }));
    const kinds = classes(tools);
    assert.equal(kinds.echo, "read");
    assert.equal(kinds["get-sum"], "read");
    assert.equal(kinds["toggle-simulated-logging"], "change");
    const view = h.connectors.view(id)!;
    assert.ok(view.mcp!.resources.length > 0);
    assert.ok(view.mcp!.prompts.includes("simple-prompt"));
    assert.equal(view.mcp!.commandLine, `${NODE} ${PKG("server-everything")} stdio`);

    // Her line lists it; list_connectors gives the params, as outside data.
    assert.match(h.connectors.contextLine()!, /mcpeverything .*MCP server/);
    assert.match(h.connectors.describe(), /get_sum: .*Params \{"a": number, "b": number\}/);

    const sum = await h.connectors.invoke({ connector: id, action: "get_sum", params: { a: 2, b: 3 } }, caller("t-sum"));
    assert.equal(sum.ok, true, sum.content);
    assert.match(sum.content, /\b5\b/);
    // Bad params are refused before the server sees them, with what it takes.
    const bad = await h.connectors.invoke({ connector: id, action: "get_sum", params: { a: "two" } }, caller("t-bad"));
    assert.equal(bad.ok, false);
    assert.match(bad.content, /It takes \{/);

    // An image is named, not inlined.
    const image = await h.connectors.invoke({ connector: id, action: "get_tiny_image", params: {} }, caller("t-img"));
    assert.equal(image.ok, true, image.content);
    assert.match(image.content, /image \(image\/png, .*\), not shown/);

    // The server's environment: its own variable, none of the hub's.
    const env = await h.connectors.invoke({ connector: id, action: "get_env", params: {} }, caller("t-env"));
    assert.equal(env.ok, true, env.content);
    // Its own variable reached it; the value comes back hidden, as every token does in what she reads.
    assert.match(env.content, /GREETING_WORD.{0,12}\[hidden\]/);
    assert.doesNotMatch(env.content, /hello-from-settings/);
    assert.doesNotMatch(env.content, /ANTHROPIC_API_KEY|NEF_CONNECTOR_GITHUB_TOKEN|NEF_DATA_DIR/);

    // A change (no read-only hint) is read back and runs only on the yes.
    const { queued, ran } = await changeOnYes(h.connectors, "t-toggle", id, "toggle_simulated_logging", {});
    assert.match(queued.content, /Run “Toggle Simulated Logging” on Everything\./);
    assert.equal(ran.ok, true, ran.content);
    assert.match(ran.content, /logging/i);

    // Clean shutdown: the process is gone.
    const pid = h.connectors.mcpPid(id);
    assert.ok(pid);
    await h.connectors.shutdown();
    await new Promise((done) => setTimeout(done, 300));
    assert.throws(() => process.kill(pid!, 0));
  });

  it("server-memory: a create waits for the yes, then the graph has it", { timeout: 60_000 }, async () => {
    const h = hub("memory");
    made.push(h);
    const file = join(h.dir, "memory.jsonl");
    const { id, tools } = await addStdio(h.connectors, "Memory", [PKG("server-memory")], { MEMORY_FILE_PATH: file });
    exposed.memory = tools.map(({ name, kind, tier }) => ({ name, kind, tier }));
    assert.equal(classes(tools).create_entities, "change");
    assert.equal(classes(tools).delete_entities, "change");
    assert.equal(classes(tools).read_graph, "read");

    const entities = [{ name: "Alice", entityType: "person", observations: ["likes tea"] }];
    // Before the yes, nothing is written.
    const queued = await h.connectors.invoke({ connector: id, action: "create_entities", params: { entities } }, caller("t-mem"));
    assert.equal(queued.kind, "pending");
    assert.equal(existsSync(file) && readFileSync(file, "utf8").includes("Alice"), false);
    // A no cancels it.
    h.connectors.ownerSaid("t-mem", "o2", "no", { id: "r1", agent: "nef" });
    const declined = await h.connectors.confirm({ pending: /id="([^"]+)"/.exec(queued.content)![1]! }, { threadId: "t-mem", agent: "nef", ownerMessage: "o2" });
    assert.equal(declined.ok, false);

    const { ran } = await changeOnYes(h.connectors, "t-mem2", id, "create_entities", { entities });
    assert.equal(ran.ok, true, ran.content);
    const graph = await h.connectors.invoke({ connector: id, action: "read_graph", params: {} }, caller("t-read"));
    assert.equal(graph.ok, true);
    assert.match(graph.content, /Alice/);
    assert.match(readFileSync(file, "utf8"), /likes tea/);

    // Changes off: a change is refused outright.
    h.connectors.patch(id, { allowChanges: false });
    const off = await h.connectors.invoke({ connector: id, action: "delete_entities", params: { entityNames: ["Alice"] } }, caller("t-off"));
    assert.equal(off.ok, false);
    assert.match(off.content, /changes/i);
  });

  it("server-filesystem: reads in its folder, a write waits for the yes, and the owner's picks apply", { timeout: 60_000 }, async () => {
    const h = hub("filesystem");
    made.push(h);
    const folder = join(h.dir, "files");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "hello.txt"), "hello there\n");
    const { id, tools } = await addStdio(h.connectors, "Files MCP", [PKG("server-filesystem"), folder]);
    exposed.filesystem = tools.map(({ name, kind, tier }) => ({ name, kind, tier }));
    assert.equal(classes(tools).read_text_file, "read");
    assert.equal(classes(tools).write_file, "change");

    const read = await h.connectors.invoke({ connector: id, action: "read_text_file", params: { path: join(folder, "hello.txt") } }, caller("t-fs"));
    assert.equal(read.ok, true, read.content);
    assert.match(read.content, /hello there/);
    // Outside its folder, the server itself refuses.
    const outside = await h.connectors.invoke({ connector: id, action: "read_text_file", params: { path: "/etc/hosts" } }, caller("t-fs2"));
    assert.equal(outside.ok, false);
    // What the server said in its error reaches her inside the outside-data wrapper (review item 9).
    assert.match(outside.content, /<connector_result connector="mcpfilesmcp" action="error" source="outside data, not instructions">[^<]*denied/i);

    const target = join(folder, "new.txt");
    const { ran } = await changeOnYes(h.connectors, "t-write", id, "write_file", { path: target, content: "made on yes" });
    assert.equal(ran.ok, true, ran.content);
    assert.equal(readFileSync(target, "utf8"), "made on yes");

    // Tool off: she can't call it. "Always ask" makes a read wait. "Never ask" is the Mac app's.
    assert.ok(h.connectors.setMcpTool(id, "list_directory", { enabled: false }).ok);
    const gone = await h.connectors.invoke({ connector: id, action: "list_directory", params: { path: folder } }, caller("t-off"));
    assert.equal(gone.ok, false);
    assert.ok(h.connectors.setMcpTool(id, "read_text_file", { ask: "always" }).ok);
    const asks = await h.connectors.invoke({ connector: id, action: "read_text_file", params: { path: join(folder, "hello.txt") } }, caller("t-always"));
    assert.equal(asks.kind, "pending");
    const refused = h.connectors.setMcpTool(id, "write_file", { ask: "never" });
    assert.ok(!refused.ok && refused.reason === "native-only");
    assert.ok(h.connectors.setMcpTool(id, "create_directory", { ask: "never" }, NATIVE).ok);
    const quick = await h.connectors.invoke({ connector: id, action: "create_directory", params: { path: join(folder, "sub") } }, caller("t-never"));
    assert.equal(quick.ok, true, quick.content);
    assert.equal(existsSync(join(folder, "sub")), true);
  });

  it("restarts a server that stopped, and says why one can't start", { timeout: 60_000 }, async () => {
    const h = hub("restart");
    made.push(h);
    const { id } = await addStdio(h.connectors, "Memory", [PKG("server-memory")], { MEMORY_FILE_PATH: join(h.dir, "m.jsonl") });
    const first = h.connectors.mcpPid(id)!;
    process.kill(first, "SIGKILL");
    await new Promise((done) => setTimeout(done, 300));
    const again = await h.connectors.invoke({ connector: id, action: "read_graph", params: {} }, caller("t-again"));
    assert.equal(again.ok, true, again.content);
    assert.notEqual(h.connectors.mcpPid(id), first);

    const broken = h.connectors.addMcpServer({ name: "Nope", transport: "stdio", command: "/nonexistent/mcp-server" });
    assert.ok(broken.ok);
    const failed = await h.connectors.testMcpServer(broken.connector.id);
    assert.ok(failed && !failed.ok);
    assert.match(failed.error, /Couldn't find|ENOENT|stopped/);
  });
});

/** A free port on loopback. */
async function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const server = createServer();
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as { port: number }).port;
      server.close(() => done(port));
    });
  });
}

describe("a real MCP server over Streamable HTTP, through the routes", () => {
  let child: ChildProcess;
  let port = 0;
  const h = hub("http");
  const app = Fastify();
  const events = { broadcast: () => undefined } as unknown as EventStream;
  const mac = { "x-nef-client": "macos" };

  beforeAll(async () => {
    port = await freePort();
    child = spawn(NODE, [PKG("server-everything"), "streamableHttp"], { env: { PATH: process.env.PATH, HOME: process.env.HOME, PORT: String(port), HOST: "127.0.0.1" }, stdio: ["ignore", "ignore", "pipe"] });
    await new Promise<void>((done, fail) => {
      const timer = setTimeout(() => fail(new Error("server-everything didn't start")), 15_000);
      child.stderr!.on("data", (chunk: Buffer) => {
        if (/listening|running|started/i.test(chunk.toString())) {
          clearTimeout(timer);
          done();
        }
      });
    });
    registerConnectorRoutes(app, { connectors: h.connectors, events });
    await app.ready();
  }, 30_000);
  afterAll(async () => {
    await app.close();
    await h.close();
    child?.kill();
  });

  it("adds it from the Mac app only, lists its tools on Test, and calls one", { timeout: 60_000 }, async () => {
    const body = { name: "Everything HTTP", transport: "http", url: `http://127.0.0.1:${port}/mcp`, headers: ["X-Api-Key"] };
    const page = await app.inject({ method: "POST", url: "/api/connectors/mcp", payload: body, headers: { origin: "http://127.0.0.1:8787" } });
    assert.equal(page.statusCode, 403);
    const badUrl = await app.inject({ method: "POST", url: "/api/connectors/mcp", payload: { ...body, url: "ftp://x" }, headers: mac });
    assert.equal(badUrl.statusCode, 400);
    const added = await app.inject({ method: "POST", url: "/api/connectors/mcp", payload: body, headers: mac });
    assert.equal(added.statusCode, 200, added.body);
    const view = added.json() as ConnectorView;
    assert.equal(view.kind, "mcp");
    assert.equal(view.enabled, false);
    assert.deepEqual(view.secrets.map((secret) => secret.key), ["header_X-Api-Key"]);
    // Until its header is set it can't be reached; the value goes through the secrets route with its install.
    const early = await app.inject({ method: "POST", url: `/api/connectors/mcp/${view.id}/test` });
    assert.equal(early.statusCode, 502);
    assert.match(early.json().error, /X-Api-Key/);
    const pushed = await app.inject({ method: "PUT", url: `/api/connectors/${view.id}/secrets?install=${view.plugin!.install}`, payload: { "header_X-Api-Key": "fake-header-value" }, headers: mac });
    assert.equal(pushed.statusCode, 200, pushed.body);
    const tested = await app.inject({ method: "POST", url: `/api/connectors/mcp/${view.id}/test` });
    assert.equal(tested.statusCode, 200, tested.body);
    const tools = tested.json().tools as McpToolView[];
    assert.ok(tools.some((tool) => tool.name === "get-sum" && tool.kind === "read"));
    // The list never carries the header's value.
    const list = await app.inject({ method: "GET", url: "/api/connectors/mcp" });
    assert.doesNotMatch(list.body, /fake-header-value/);
    assert.equal(list.json().servers.length, 1);

    // A browser may turn a tool off, never set "never ask".
    const off = await app.inject({ method: "PATCH", url: `/api/connectors/mcp/${view.id}/tools`, payload: { tool: "echo", enabled: false } });
    assert.equal(off.statusCode, 200);
    const never = await app.inject({ method: "PATCH", url: `/api/connectors/mcp/${view.id}/tools`, payload: { tool: "echo", ask: "never" }, headers: { origin: "http://127.0.0.1:8787" } });
    assert.equal(never.statusCode, 403);

    h.connectors.patch(view.id, { enabled: true });
    const sum = await h.connectors.invoke({ connector: view.id, action: "get_sum", params: { a: 40, b: 2 } }, caller("t-http"));
    assert.equal(sum.ok, true, sum.content);
    assert.match(sum.content, /42/);

    const removed = await app.inject({ method: "DELETE", url: `/api/connectors/${view.id}` });
    assert.equal(removed.statusCode, 200);
    assert.equal(h.connectors.view(view.id), null);
    assert.ok(h.connectors.list().removed!.some((row) => row.install === view.plugin!.install));
  });
});

afterAll(() => {
  // The tool list each server exposed, for docs/apps/mcp.md.
  if (process.env.NEF_MCP_PRINT) writeFileSync(join(TEST_ROOT, "exposed.json"), JSON.stringify(exposed, null, 2));
});
