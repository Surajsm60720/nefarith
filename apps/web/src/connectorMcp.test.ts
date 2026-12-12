import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConnectorsView } from "./ConnectorsPanel.tsx";
import { readConnectorList, setMcpTool, testMcpServer } from "./connectors.ts";

/** An MCP server as GET /api/connectors lists it (docs/apps/mcp.md). */
const memory = {
  id: "mcpmemory",
  name: "Memory",
  blurb: "MCP server on this Mac.",
  kind: "mcp",
  category: "other",
  enabled: true,
  status: "ready",
  statusText: "On.",
  allowChanges: true,
  actions: [{ id: "read_graph", tier: "read", description: "The graph." }],
  secrets: [{ key: "env_MEMORY_FILE_PATH", label: "MEMORY_FILE_PATH", help: "", set: true, source: "mac", envName: "X" }],
  config: [],
  lastUsedAt: null,
  lastError: null,
  plugin: { install: "abc", address: "", host: "", ownerTyped: false, installedAt: "2026-12-12T00:00:00Z" },
  mcp: {
    transport: "stdio",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-memory@2.2.1"],
    commandLine: "npx -y @modelcontextprotocol/server-memory@2.2.1",
    url: "",
    env: ["MEMORY_FILE_PATH"],
    headers: [],
    tools: [
      { name: "read_graph", title: "Read Graph", description: "The whole graph.", kind: "read", enabled: true, ask: "auto" },
      { name: "delete_entities", title: "", description: "Deletes.", kind: "change", enabled: false, ask: "weird" },
    ],
    resources: ["Graph"],
    prompts: [],
    server: { name: "memory-server", version: "2.2.1" },
    testedAt: "2026-12-12T00:00:00Z",
    running: false,
  },
};

afterEach(() => vi.unstubAllGlobals());

describe("MCP servers on the page", () => {
  it("reads a server, never a secret value, with unknown ask modes as auto", () => {
    const connector = readConnectorList({ connectors: [memory] }).connectors[0]!;
    expect(connector.mcp?.commandLine).toBe("npx -y @modelcontextprotocol/server-memory@2.2.1");
    expect(connector.mcp?.tools.map((tool) => [tool.name, tool.kind, tool.ask])).toEqual([
      ["read_graph", "read", "auto"],
      ["delete_entities", "change", "auto"],
    ]);
    expect(readConnectorList({ connectors: [{ ...memory, mcp: undefined }] }).connectors[0]!.mcp).toBeNull();
  });

  it("shows what runs and each tool, with “Never asks” left to the Mac app", () => {
    const list = readConnectorList({ master: { enabled: true, source: "setting" }, connectors: [memory] });
    const html = renderToStaticMarkup(createElement(ConnectorsView, { list, loadError: "", native: false }));
    expect(html).toContain("npx -y @modelcontextprotocol/server-memory@2.2.1");
    expect(html).toContain("memory-server 2.2.1: 1 of 2 tools on.");
    expect(html).toContain("Refresh tools");
    expect(html).toMatch(/Read Graph <span class="connector-mcp-kind kind-read">Reads<\/span>/);
    expect(html).toMatch(/<option value="never" disabled="">Never asks \(Mac app\)<\/option>/);
    // Its tools replace the usual "What she can look up" list.
    expect(html).not.toContain("What she can look up");
    expect(html).not.toContain("From a file");
  });

  it("asks the hub to test a server and to change a tool", async () => {
    const calls: { url: string; body: unknown }[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null });
      if (url.endsWith("/test")) return new Response(JSON.stringify({ ok: true, tools: [{}, {}, {}] }), { status: 200 });
      return new Response(JSON.stringify(memory), { status: 200 });
    });
    expect(await testMcpServer("mcpmemory")).toEqual({ ok: true, detail: "3 tools found." });
    const saved = await setMcpTool("mcpmemory", "delete_entities", { enabled: true });
    expect(saved?.id).toBe("mcpmemory");
    expect(calls[1]).toEqual({ url: "/api/connectors/mcp/mcpmemory/tools", body: { tool: "delete_entities", enabled: true } });
  });
});
