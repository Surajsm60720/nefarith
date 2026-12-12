import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterAll, describe, it } from "vitest";
import type { ToolCall } from "../../memory-tools.ts";
import { scriptedHub } from "../turn-harness.ts";

/**
 * An MCP server through whole turns (speaker-turn.ts, the toolbox and the gateway together): a companion
 * reaches its tools with the same four connector tools as any connector, no per-server wiring; a change is
 * read back, and the owner's yes runs it.
 */

const ROOT = resolve(import.meta.dirname, "../../../..");
mkdirSync(join(ROOT, "tmp/mcp-test"), { recursive: true });
const DIR = mkdtempSync(join(ROOT, "tmp/mcp-test/turn-"));
const MEMORY = join(DIR, "memory.jsonl");
afterAll(() => rmSync(DIR, { recursive: true, force: true }));

describe("an MCP server, through a whole turn", () => {
  const { db, script, rounds, trailing, runTurn } = scriptedHub([], "mcp-turn");
  afterAll(() => db.connectors.shutdown());
  const thread = db.createThread("mcp-1", "New chat", new Date().toISOString(), "nef");
  const say = async (content: string) => {
    await runTurn({ thread: db.getThread(thread.id)!, content, source: "typed", speak: false, emit: () => undefined });
    return db.listMessages(thread.id).filter((message) => message.role === "assistant").at(-1)!.content;
  };
  const call = (action: string, params: Record<string, unknown>): ToolCall => ({ id: `toolu_${action}`, name: "connector_invoke", input: { connector: "mcpmemory", action, params } });

  it("lists its tools in her context, reads, and runs a change only on the owner's yes", { timeout: 60_000 }, async () => {
    const added = db.connectors.addMcpServer({
      name: "Memory",
      transport: "stdio",
      command: process.execPath,
      args: [join(ROOT, "node_modules/@modelcontextprotocol/server-memory/dist/index.js")],
      env: ["MEMORY_FILE_PATH"],
    });
    assert.ok(added.ok);
    await db.connectors.setAccountSecrets("mcpmemory", "default", { env_MEMORY_FILE_PATH: MEMORY });
    const tested = await db.connectors.testMcpServer("mcpmemory");
    assert.ok(tested?.ok, tested && !tested.ok ? tested.error : "");
    // The first Test turned on only the read-only tools; the Mac app turns on the one change used here.
    assert.equal(tested.tools.find((tool) => tool.name === "create_entities")!.enabled, false);
    assert.ok(db.connectors.setMcpTool("mcpmemory", "create_entities", { enabled: true }, { native: true }).ok);
    db.connectors.patch("mcpmemory", { enabled: true, allowChanges: true }, { native: true });

    // A read: straight away, as outside data.
    script.push({ calls: [call("search_nodes", { query: "Alice" })], words: "mood calm 0.4\nNothing about Alice yet." });
    await say("what do you know about alice in my memory graph?");
    assert.equal(rounds.at(-1)!.results[0]!.status, "read");
    assert.match(rounds.at(-1)!.results[0]!.content, /^<connector_result connector="mcpmemory" action="search_nodes"/);
    assert.match(trailing.at(-1)!, /mcpmemory <connector_result[^>]*>Memory<\/connector_result> \(on, MCP server[^)]*\): read_graph, search_nodes, open_nodes; changes when they ask: create_entities/);

    // A change their words don't name as a calendar-style add still goes to a read-back, not a refusal.
    const entities = [{ name: "Alice", entityType: "person", observations: ["likes green tea"] }];
    script.push({ calls: [call("create_entities", { entities })], words: "mood calm 0.4\nWant me to add Alice?" });
    const asked = await say("put alice in my memory graph, she likes green tea");
    assert.equal(rounds.at(-1)!.results[0]!.status, "pending", rounds.at(-1)!.results[0]!.content);
    assert.match(asked, /Run “Create Entities” on Memory, with entities: \[\{name: Alice, entityType: person, observations: \[likes green tea\]\}\]\./);
    assert.equal(db.connectors.pendingChanges().length, 1);

    // The yes: the hub runs it before her reply.
    script.push({ calls: [], words: "mood happy 0.5\nDone, Alice is in." });
    await say("yes");
    assert.equal(db.connectors.pendingChanges().length, 0);
    assert.match(readFileSync(MEMORY, "utf8"), /likes green tea/);
  });
});
