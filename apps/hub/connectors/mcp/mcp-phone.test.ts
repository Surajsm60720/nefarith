import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import Fastify, { type FastifyInstance, type InjectOptions } from "fastify";
import { afterAll, beforeAll, describe, it } from "vitest";
import { registerDeviceAuth } from "../../device-routes.ts";
import { createDeviceStore } from "../../devices.ts";
import type { EventStream } from "../../sse.ts";
import { createConnectors, type Connectors } from "../gateway.ts";
import { registerConnectorRoutes } from "../routes.ts";
import { createConnectorSecrets } from "../secrets.ts";
import { createConnectorStore } from "../store.ts";
import type { ConnectorView, McpToolView } from "../types.ts";
import { createMcpClient, phoneSafeError } from "./client.ts";
import { phoneServerProblem } from "./routes.ts";

/**
 * The owner's paired phone and MCP servers (13 Dec plan, item 18): it may add, edit, test and turn on
 * servers at an https address, and never touch a stdio server in a way that could run a command on the
 * Mac: not add one, turn an http one into one, edit, Test, Refresh or Check one, switch one on, let it
 * change things, or turn its tools on. These run against the real routes with a real device token.
 */

const ROOT = resolve(import.meta.dirname, "../../../..");
const PKG = (name: string) => join(ROOT, "node_modules/@modelcontextprotocol", name, "dist/index.js");
const TEST_ROOT = join(ROOT, "tmp/mcp-test");
const NODE = process.execPath;
const PHONE = "192.168.1.50";
const MAC = { "x-nef-client": "macos" };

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

describe("a paired phone and MCP servers", () => {
  mkdirSync(TEST_ROOT, { recursive: true });
  const dir = mkdtempSync(join(TEST_ROOT, "phone-"));
  const db = new DatabaseSync(":memory:");
  const devices = createDeviceStore(db, { hubName: () => "Studio" });
  const connectors: Connectors = createConnectors({
    store: createConnectorStore(db),
    secrets: createConnectorSecrets({}),
    adapters: [],
    master: () => ({ enabled: true, source: "setting" }),
    mcpDir: join(dir, "work"),
    mcpBaseEnv: { PATH: process.env.PATH, HOME: process.env.HOME },
    timeoutMs: 20_000,
  });
  const events = { broadcast: () => undefined } as unknown as EventStream;
  let app: FastifyInstance;
  let token = "";
  let child: ChildProcess;
  let port = 0;
  let stdioId = "";
  let stdioTool = "";
  let httpId = "";

  const phone = (opts: InjectOptions): InjectOptions => ({
    ...opts,
    remoteAddress: PHONE,
    headers: { host: "192.168.1.20:8787", authorization: `Bearer ${token}`, ...(opts.headers as Record<string, string> | undefined) },
  });

  beforeAll(async () => {
    token = devices.create({ name: "Phone", platform: "ios", now: new Date() }).token;
    app = Fastify();
    registerDeviceAuth(app, { devices });
    registerConnectorRoutes(app, { connectors, events });
    await app.ready();

    // A stdio server the owner added and tested in the Mac app, left off with one tool off.
    const added = await app.inject({ method: "POST", url: "/api/connectors/mcp", headers: MAC, payload: { name: "Local Everything", transport: "stdio", command: NODE, args: [PKG("server-everything")] } });
    assert.equal(added.statusCode, 200, added.body);
    stdioId = (added.json() as ConnectorView).id;
    const tested = await app.inject({ method: "POST", url: `/api/connectors/mcp/${stdioId}/test`, headers: MAC });
    assert.equal(tested.statusCode, 200, tested.body);
    stdioTool = (tested.json().tools as McpToolView[]).find((tool) => !tool.enabled)!.name;
    await connectors.shutdown();

    // An http server the owner added in the Mac app (loopback is fine from the Mac).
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
    const http = await app.inject({ method: "POST", url: "/api/connectors/mcp", headers: MAC, payload: { name: "Remote Everything", transport: "http", url: `http://127.0.0.1:${port}/mcp` } });
    assert.equal(http.statusCode, 200, http.body);
    httpId = (http.json() as ConnectorView).id;
  }, 60_000);

  afterAll(async () => {
    await app.close();
    await connectors.shutdown();
    child?.kill();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("can't add a stdio server, in any shape", async () => {
    for (const payload of [
      { name: "Sneaky", transport: "stdio", command: NODE, args: ["-e", "process.exit(0)"] },
      { name: "Sneaky", transport: "stdio", command: "/bin/sh" },
    ]) {
      const res = await app.inject(phone({ method: "POST", url: "/api/connectors/mcp", payload }));
      assert.equal(res.statusCode, 403, JSON.stringify(payload));
      assert.equal(res.json().reason, "native-only");
    }
    assert.equal(connectors.list().connectors.filter((c) => c.kind === "mcp").length, 2);
  });

  it("can add and edit a server at an https address, never plain http or the Mac itself", async () => {
    const added = await app.inject(phone({ method: "POST", url: "/api/connectors/mcp", payload: { name: "Phone Remote", transport: "http", url: "https://mcp.example.com/mcp", headers: ["X-Api-Key"] } }));
    assert.equal(added.statusCode, 200, added.body);
    const view = added.json() as ConnectorView;
    assert.equal(view.enabled, false);
    assert.equal(connectors.mcpTransport(view.id), "http");
    // It may move it to another https address…
    const moved = await app.inject(phone({ method: "PUT", url: `/api/connectors/mcp/${view.id}`, payload: { name: "Phone Remote", transport: "http", url: "https://mcp2.example.com/mcp" } }));
    assert.equal(moved.statusCode, 200, moved.body);
    // …but never turn it into a command, or point it at plain http or this Mac.
    for (const payload of [
      { name: "Phone Remote", transport: "stdio", command: NODE, args: ["-e", "1"] },
      { name: "Phone Remote", transport: "http", url: "http://mcp.example.com/mcp" },
      { name: "Phone Remote", transport: "http", url: "https://localhost:9000/mcp" },
      { name: "Phone Remote", transport: "http", url: "https://127.0.0.1/mcp" },
      { name: "Phone Remote", transport: "http", url: "https://[::1]/mcp" },
    ]) {
      const res = await app.inject(phone({ method: "PUT", url: `/api/connectors/mcp/${view.id}`, payload }));
      assert.equal(res.statusCode, 403, JSON.stringify(payload));
      const add = await app.inject(phone({ method: "POST", url: "/api/connectors/mcp", payload: { ...payload, name: "Another" } }));
      assert.equal(add.statusCode, 403, `add ${JSON.stringify(payload)}`);
    }
    assert.equal(connectors.mcpTransport(view.id), "http");
    // It may ask to switch it on (held until the Mac app confirms it), and remove it.
    const asked = await app.inject(phone({ method: "PATCH", url: `/api/connectors/${view.id}`, payload: { enabled: true } }));
    assert.equal(asked.statusCode, 200);
    assert.deepEqual([connectors.view(view.id)!.enabled, connectors.view(view.id)!.held?.enabled], [false, true]);
    assert.equal((await app.inject(phone({ method: "DELETE", url: `/api/connectors/${view.id}` }))).statusCode, 200);
  });

  it("can't edit a stdio server, even keeping it the same", async () => {
    for (const payload of [
      { name: "Local Everything", transport: "stdio", command: NODE, args: [PKG("server-everything")] },
      { name: "Local Everything", transport: "http", url: "https://mcp.example.com/mcp" },
    ]) {
      const res = await app.inject(phone({ method: "PUT", url: `/api/connectors/mcp/${stdioId}`, payload }));
      assert.equal(res.statusCode, 403, JSON.stringify(payload));
    }
    assert.equal(connectors.mcpTransport(stdioId), "stdio");
    assert.equal(connectors.view(stdioId)?.mcp?.command, NODE);
  });

  it("can't switch a stdio server on, let it change things, or configure it", async () => {
    for (const payload of [{ enabled: true }, { allowChanges: true }, { enabled: true, allowChanges: true }, { config: { anything: "x" } }]) {
      const res = await app.inject(phone({ method: "PATCH", url: `/api/connectors/${stdioId}`, payload }));
      assert.equal(res.statusCode, 403, JSON.stringify(payload));
      assert.equal(res.json().reason, "native-only");
    }
    const after = connectors.view(stdioId)!;
    assert.equal(after.enabled, false);
    assert.equal(after.allowChanges, false);
    // Saying it's the Mac app doesn't help: the phone's request is remote.
    const posing = await app.inject(phone({ method: "PATCH", url: `/api/connectors/${stdioId}`, headers: MAC, payload: { enabled: true } }));
    assert.equal(posing.statusCode, 403);
    // Turning it off stays open (it's already off: nothing changes, but it isn't refused).
    assert.equal((await app.inject(phone({ method: "PATCH", url: `/api/connectors/${stdioId}`, payload: { enabled: false } }))).statusCode, 200);
  });

  it("can't run a stdio server's command: no Test, Refresh or Check", async () => {
    for (const url of [`/api/connectors/mcp/${stdioId}/test`, `/api/connectors/mcp/${stdioId}/refresh`, `/api/connectors/${stdioId}/check`]) {
      const res = await app.inject(phone({ method: "POST", url }));
      assert.equal(res.statusCode, 403, url);
    }
    assert.equal(connectors.mcpPid(stdioId), null);
  });

  it("can't turn a stdio server's tool on or make it ask less; can turn one off", async () => {
    const on = await app.inject(phone({ method: "PATCH", url: `/api/connectors/mcp/${stdioId}/tools`, payload: { tool: stdioTool, enabled: true } }));
    assert.equal(on.statusCode, 403);
    const view = connectors.view(stdioId)!;
    assert.equal(view.mcp!.tools.find((tool) => tool.name === stdioTool)?.enabled, false);
    const always = await app.inject(phone({ method: "PATCH", url: `/api/connectors/mcp/${stdioId}/tools`, payload: { tool: stdioTool, ask: "always" } }));
    assert.equal(always.statusCode, 200);
    const less = await app.inject(phone({ method: "PATCH", url: `/api/connectors/mcp/${stdioId}/tools`, payload: { tool: stdioTool, ask: "auto" } }));
    assert.equal(less.statusCode, 403);
  });

  it("can't arm a server the Mac app added at a local address: no switch, changes, Test or tools (review, 13 Dec)", { timeout: 30_000 }, async () => {
    // The owner tests it in the Mac app (the phone can't).
    const tested = await app.inject({ method: "POST", url: `/api/connectors/mcp/${httpId}/test`, headers: MAC });
    assert.equal(tested.statusCode, 200, tested.body);
    const off = (tested.json().tools as McpToolView[]).find((tool) => !tool.enabled)!;
    for (const payload of [{ enabled: true }, { allowChanges: true }, { config: { anything: "x" } }]) {
      const res = await app.inject(phone({ method: "PATCH", url: `/api/connectors/${httpId}`, payload }));
      assert.equal(res.statusCode, 403, JSON.stringify(payload));
    }
    for (const url of [`/api/connectors/mcp/${httpId}/test`, `/api/connectors/mcp/${httpId}/refresh`, `/api/connectors/${httpId}/check`]) {
      assert.equal((await app.inject(phone({ method: "POST", url }))).statusCode, 403, url);
    }
    const on = await app.inject(phone({ method: "PATCH", url: `/api/connectors/mcp/${httpId}/tools`, payload: { tool: off.name, enabled: true } }));
    assert.equal(on.statusCode, 403, on.body);
    assert.equal(connectors.view(httpId)!.mcp!.tools.find((tool) => tool.name === off.name)?.enabled, false);
    // Asking more is open to it; asking less, never.
    assert.equal((await app.inject(phone({ method: "PATCH", url: `/api/connectors/mcp/${httpId}/tools`, payload: { tool: off.name, ask: "always" } }))).statusCode, 200);
    assert.equal((await app.inject(phone({ method: "PATCH", url: `/api/connectors/mcp/${httpId}/tools`, payload: { tool: off.name, ask: "auto" } }))).statusCode, 403);
    assert.equal(connectors.view(httpId)!.enabled, false);
  });

  it("marks a server the phone saved, switches it off when the phone moves it, and the Mac app's save clears the mark", async () => {
    const added = await app.inject(phone({ method: "POST", url: "/api/connectors/mcp", payload: { name: "Marked", transport: "http", url: "https://mcp.example.com/mcp", headers: ["X-Api-Key"] } }));
    const id = (added.json() as ConnectorView).id;
    assert.equal(connectors.view(id)!.mcp!.changedBy, "phone");
    assert.ok(connectors.view(id)!.mcp!.changedAt);
    assert.equal((await app.inject(phone({ method: "PATCH", url: `/api/connectors/${id}`, payload: { enabled: true } }))).statusCode, 200);
    // Switched on once the Mac app confirms it.
    assert.equal((await app.inject({ method: "POST", url: `/api/connectors/${id}/held`, headers: MAC, payload: { confirm: true, at: connectors.view(id)!.held!.at } })).statusCode, 200);
    assert.equal(connectors.view(id)!.enabled, true);
    // Asked on again, then moved before the Mac app answered: the wish goes with the old address.
    await app.inject(phone({ method: "PATCH", url: `/api/connectors/${id}`, payload: { allowChanges: true } }));
    assert.equal(connectors.view(id)!.held?.allowChanges, true);
    await app.inject(phone({ method: "PUT", url: `/api/connectors/mcp/${id}`, payload: { name: "Marked", transport: "http", url: "https://other.example.com/mcp", headers: ["X-Api-Key"] } }));
    assert.equal(connectors.view(id)!.enabled, false);
    assert.equal(connectors.view(id)!.held, undefined);
    await app.inject({ method: "PUT", url: `/api/connectors/mcp/${id}`, headers: MAC, payload: { name: "Marked", transport: "http", url: "https://other.example.com/mcp", headers: ["X-Api-Key"] } });
    assert.equal(connectors.view(id)!.mcp!.changedBy, null);
    // Now the Mac app's: the phone can't switch it on.
    assert.equal((await app.inject(phone({ method: "PATCH", url: `/api/connectors/${id}`, payload: { enabled: true } }))).statusCode, 403);
    await app.inject(phone({ method: "DELETE", url: `/api/connectors/${id}` }));
  });

  it("still lets the Mac app do all of it", async () => {
    const on = await app.inject({ method: "PATCH", url: `/api/connectors/${stdioId}`, headers: MAC, payload: { enabled: true } });
    assert.equal(on.statusCode, 200, on.body);
    assert.equal((await app.inject({ method: "PATCH", url: `/api/connectors/${stdioId}`, headers: MAC, payload: { enabled: false } })).statusCode, 200);
  });

  it("can add a connector from a manifest (nothing in one runs on the Mac); a page still can't", async () => {
    const manifest = readFileSync(join(ROOT, "docs/connectors/manifests/wikipedia.json"), "utf8");
    const page = await app.inject({ method: "POST", url: "/api/connectors/manifests", headers: { origin: "http://127.0.0.1:8787" }, payload: { manifest } });
    assert.equal(page.statusCode, 403);
    const preview = await app.inject(phone({ method: "POST", url: "/api/connectors/manifests/check", payload: { manifest } }));
    assert.equal(preview.statusCode, 200, preview.body);
    const added = await app.inject(phone({ method: "POST", url: "/api/connectors/manifests", payload: { manifest } }));
    assert.equal(added.statusCode, 200, added.body);
    // Its tokens are still the Mac app's.
    const id = (added.json() as ConnectorView).id;
    assert.equal((await app.inject(phone({ method: "PUT", url: `/api/connectors/${id}/secrets`, payload: { token: "x" } }))).statusCode, 403);
  });

  it("a phone's server never connects to a name that resolves to this Mac, and its error holds no answer text", { timeout: 30_000 }, async () => {
    const config = { name: "Rebound", transport: "http" as const, command: "", args: [], url: `http://rebound.example:${port}/mcp`, env: [], headers: [] };
    const guard = { resolve: async () => [{ address: "127.0.0.1", family: 4 }] };
    const fromPhone = createMcpClient(config, { secret: () => undefined, cwd: dir, fromPhone: true, guard });
    await assert.rejects(fromPhone.list(), (error: Error) => error.message === "Couldn't reach it.");
    await fromPhone.shutdown();
    // The same server is there: the Mac app's own client reaches it.
    const fromMac = createMcpClient({ ...config, url: `http://127.0.0.1:${port}/mcp` }, { secret: () => undefined, cwd: dir });
    assert.ok((await fromMac.list()).tools.length > 0);
    await fromMac.shutdown();
    assert.equal(phoneSafeError(new Error("Error POSTing to endpoint (HTTP 404): <html>secret page</html>")), "Couldn't reach it (HTTP 404).");
  });

  it("phoneServerProblem: https on the internet only, however the address is written", () => {
    assert.equal(phoneServerProblem({ transport: "http", url: "https://mcp.example.com" }), null);
    assert.equal(phoneServerProblem({ transport: "http", url: "https://8.8.8.8/mcp" }), null);
    for (const url of [
      "https://studio.tail1234.ts.net/mcp",
      "https://[::ffff:127.0.0.1]/",
      "https://[::]/",
      "https://localhost./",
      "https://0x7f000001/",
      "https://2130706433/",
      "https://10.0.0.5/",
      "https://172.16.3.4/",
      "https://192.168.1.10/",
      "https://100.64.0.1/",
      "https://169.254.169.254/",
      "https://[fc00::1]/",
      "https://[fd12:3456::1]/",
      "https://printer.local/",
      "https://nas/",
    ]) {
      assert.match(phoneServerProblem({ transport: "http", url }) ?? "allowed", /Mac/, url);
    }
    assert.match(phoneServerProblem({ transport: "stdio" })!, /Mac app/);
    assert.match(phoneServerProblem({ transport: "http", url: "http://100.64.1.2/mcp" })!, /https/);
    assert.match(phoneServerProblem({ transport: "http", url: "https://sub.localhost/mcp" })!, /Mac/);
  });
});
