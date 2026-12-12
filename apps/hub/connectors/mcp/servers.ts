import { randomBytes } from "node:crypto";
import { join } from "node:path";
import type { ConnectorSecrets } from "../secrets.ts";
import type { ConnectorStore } from "../store.ts";
import type { ConnectorAdapter, McpToolView, McpView } from "../types.ts";
import { actionIds, mcpAdapter, serverId, tierFor, toolClass } from "./adapter.ts";
import { createMcpClient, plainError, type McpClient, type McpListing } from "./client.ts";
import {
  checkServerInput,
  commandLine,
  envSecret,
  headerSecret,
  readConfig,
  type McpAskMode,
  type McpServerConfig,
  type McpServerInput,
  type McpToolPick,
} from "./config.ts";
import { schemaShape } from "./schema.ts";

/**
 * The MCP servers the owner added in Settings › Connections (docs/apps/mcp.md): kept in `connector_mcp`,
 * each one a connector in the registry, each with one lazy connection. Saving a server never runs it; the
 * owner's Test (or Refresh) does, after Settings has shown the exact command, and lists its tools. Nothing
 * runs at hub start: tools come from the last listing until a call needs the server.
 */

type Registry = {
  get(id: string): ConnectorAdapter | undefined;
  add(adapter: ConnectorAdapter): void;
  remove(id: string): boolean;
};

export type McpTestResult =
  | { ok: true; server: McpListing["server"]; tools: McpToolView[]; resources: string[]; prompts: string[] }
  | { ok: false; error: string };

export function createMcpServers(deps: {
  store: ConnectorStore;
  secrets: ConnectorSecrets;
  registry: Registry;
  /** Ids a server can't take (built-ins, connectors from files, words the routes use). */
  taken: (id: string) => boolean;
  notify: (id: string) => void;
  /** Changes waiting for a yes on this server go (its tools or how they run changed). */
  dropPending: (id: string) => void;
  /** Where a server on this Mac runs (its working folder), by connector id. */
  workDir: string;
  now: () => number;
  /** For tests: a shorter idle time, the environment a child would have seen. */
  idleMs?: number;
  baseEnv?: NodeJS.ProcessEnv;
}) {
  type Entry = { id: string; install: string; installedAt: string; config: McpServerConfig; client: McpClient | null };
  const servers = new Map<string, Entry>();

  function clientOf(entry: Entry): McpClient {
    entry.client ??= createMcpClient(entry.config, {
      secret: (key) => deps.secrets.get(entry.id, key),
      cwd: join(deps.workDir, entry.id),
      ...(deps.idleMs !== undefined ? { idleMs: deps.idleMs } : {}),
      ...(deps.baseEnv ? { baseEnv: deps.baseEnv } : {}),
    });
    return entry.client;
  }

  /** Puts the server's connector in the registry as its config is now. */
  function mount(entry: Entry): ConnectorAdapter {
    deps.registry.remove(entry.id);
    const adapter = mcpAdapter({ id: entry.id, install: entry.install, installedAt: entry.installedAt, config: entry.config, client: () => clientOf(entry) });
    deps.registry.add(adapter);
    return adapter;
  }

  function save(entry: Entry): void {
    deps.store.saveMcpServer(entry.id, entry.install, JSON.stringify(entry.config), entry.installedAt);
  }

  function toolViews(config: McpServerConfig): McpToolView[] {
    const ids = actionIds(config.tools.map((tool) => tool.name));
    return config.tools.map((tool) => {
      const pick = config.picks[tool.name] ?? { enabled: false, ask: "auto" as const };
      return {
        name: tool.name,
        action: ids.get(tool.name)!,
        title: tool.title,
        description: tool.description,
        kind: toolClass(tool),
        destructive: tool.destructive,
        hinted: tool.hinted,
        enabled: pick.enabled,
        ask: pick.ask,
        tier: tierFor(tool, pick),
        params: schemaShape(tool.input),
      };
    });
  }

  // Servers added before this start: listed from what they said last, not started.
  for (const row of deps.store.mcpServers()) {
    const config = readConfig(row.config);
    if (!config) continue;
    const entry: Entry = { id: row.id, install: row.install, installedAt: row.installedAt, config, client: null };
    servers.set(row.id, entry);
    deps.secrets.skipEnv(row.id);
    try {
      mount(entry);
    } catch {
      servers.delete(row.id);
    }
  }

  async function closeClient(entry: Entry): Promise<void> {
    const client = entry.client;
    entry.client = null;
    await client?.shutdown().catch(() => undefined);
  }

  return {
    has: (id: string) => servers.has(id),

    view(id: string): McpView | undefined {
      const entry = servers.get(id);
      if (!entry) return undefined;
      const { config } = entry;
      return {
        transport: config.transport,
        command: config.command,
        args: [...config.args],
        commandLine: config.transport === "stdio" ? commandLine(config) : "",
        url: config.url,
        env: [...config.env],
        headers: [...config.headers],
        tools: toolViews(config),
        resources: [...config.resources],
        prompts: [...config.prompts],
        server: config.server ? { ...config.server } : null,
        testedAt: config.testedAt,
        running: entry.client?.running() ?? false,
      };
    },

    /**
     * Saves a new server (the Mac app only; routes.ts checks). It starts off, with changes off and no tools
     * until the owner runs Test. Nothing runs here.
     */
    add(input: McpServerInput): { ok: true; id: string } | { ok: false; error: string } {
      const checked = checkServerInput(input);
      if (!checked.ok) return checked;
      const id = serverId(checked.server.name, (candidate) => deps.taken(candidate) || servers.has(candidate) || deps.registry.get(candidate) !== undefined);
      const config: McpServerConfig = { ...checked.server, tools: [], picks: {}, resources: [], prompts: [], server: null, testedAt: null };
      const entry: Entry = { id, install: randomBytes(6).toString("hex"), installedAt: new Date(deps.now()).toISOString(), config, client: null };
      // Anything left under this id from before goes first.
      deps.store.forget(id);
      deps.secrets.dropConnector(id);
      deps.secrets.skipEnv(id);
      servers.set(id, entry);
      save(entry);
      mount(entry);
      deps.notify(id);
      return { ok: true, id };
    },

    /**
     * Changes how a server is reached (the Mac app only). Its connection closes; tools it listed stay, with
     * their picks, until the next Test. A secret whose name went is dropped from memory.
     */
    async edit(id: string, input: McpServerInput): Promise<{ ok: true } | { ok: false; error: string; reason?: "not-found" }> {
      const entry = servers.get(id);
      if (!entry) return { ok: false, error: "There's no MCP server by that name.", reason: "not-found" };
      const checked = checkServerInput(input);
      if (!checked.ok) return checked;
      const before = entry.config;
      const next = { ...before, ...checked.server };
      const reached = (config: McpServerConfig) => JSON.stringify([config.transport, config.command, config.args, config.url, config.env, config.headers]);
      const moved = reached(before) !== reached(next);
      for (const key of before.env) if (!next.env.includes(key)) deps.secrets.set(id, envSecret(key), null);
      for (const key of before.headers) if (!next.headers.includes(key)) deps.secrets.set(id, headerSecret(key), null);
      entry.config = moved ? { ...next, testedAt: null } : next;
      if (moved) {
        await closeClient(entry);
        deps.dropPending(id);
      }
      save(entry);
      mount(entry);
      deps.notify(id);
      return { ok: true };
    },

    /**
     * Test and Refresh: starts (or reaches) the server and lists what it offers. The first listing turns
     * every tool on; tools that show up later start off, for the owner to pick. A tool that's gone loses its pick.
     */
    async test(id: string): Promise<McpTestResult | null> {
      const entry = servers.get(id);
      if (!entry) return null;
      let listing: McpListing;
      try {
        // A fresh start each time: the owner may have just set a token or fixed the command.
        await closeClient(entry);
        listing = await clientOf(entry).list();
      } catch (error) {
        const message = plainError(error);
        deps.store.setLastError(id, message);
        deps.notify(id);
        return { ok: false, error: message };
      }
      const first = entry.config.testedAt === null && entry.config.tools.length === 0;
      const picks: Record<string, McpToolPick> = {};
      for (const tool of listing.tools) picks[tool.name] = entry.config.picks[tool.name] ?? { enabled: first, ask: "auto" };
      const changed = JSON.stringify(entry.config.tools) !== JSON.stringify(listing.tools);
      entry.config = {
        ...entry.config,
        tools: listing.tools,
        picks,
        resources: listing.resources,
        prompts: listing.prompts,
        server: listing.server,
        testedAt: new Date(deps.now()).toISOString(),
      };
      if (changed) deps.dropPending(id);
      save(entry);
      mount(entry);
      if (deps.store.get(id).lastError) deps.store.setLastError(id, null);
      deps.notify(id);
      return { ok: true, server: listing.server, tools: toolViews(entry.config), resources: listing.resources, prompts: listing.prompts };
    },

    /**
     * Turns a tool on or off, or sets how it asks. Turning one off and "always ask" are open to any client;
     * "never ask" (a change with no yes) is the Mac app's (`native`), like "Ask me first" off.
     */
    setTool(
      id: string,
      tool: string,
      body: { enabled?: boolean; ask?: McpAskMode },
      from: { native?: boolean },
    ): { ok: true } | { ok: false; error: string; reason: "not-found" | "native-only" | "invalid" } {
      const entry = servers.get(id);
      if (!entry) return { ok: false, error: "There's no MCP server by that name.", reason: "not-found" };
      const known = entry.config.tools.find((item) => item.name === tool);
      if (!known) return { ok: false, error: `${entry.config.name} has no tool “${tool.slice(0, 60)}”.`, reason: "not-found" };
      if (body.ask === "never" && !from.native) return { ok: false, error: "Letting a tool run with no yes is set in the Mac app.", reason: "native-only" };
      const pick = entry.config.picks[tool] ?? { enabled: false, ask: "auto" as const };
      const next: McpToolPick = { enabled: body.enabled ?? pick.enabled, ask: body.ask ?? pick.ask };
      if (next.enabled === pick.enabled && next.ask === pick.ask) return { ok: true };
      entry.config = { ...entry.config, picks: { ...entry.config.picks, [tool]: next } };
      // A change read back under the old rules doesn't run under the new ones.
      deps.dropPending(id);
      save(entry);
      mount(entry);
      deps.notify(id);
      return { ok: true };
    },

    /** Its secrets changed: the connection closes, and the next use starts it with the new values. */
    async reset(id: string): Promise<void> {
      const entry = servers.get(id);
      if (entry) await closeClient(entry);
    },

    /** The server's connector was removed: its connection closes. The gateway forgets its row and tokens. */
    async removed(id: string): Promise<void> {
      const entry = servers.get(id);
      if (!entry) return;
      servers.delete(id);
      await closeClient(entry);
    },

    /** The hub is stopping: every server closes. */
    async shutdown(): Promise<void> {
      await Promise.all([...servers.values()].map((entry) => closeClient(entry)));
    },

    /** The process is exiting right now: stop every child, synchronously. */
    killAll(): void {
      for (const entry of servers.values()) entry.client?.killNow();
    },

    /** For tests: the running server's process id. */
    pidOf: (id: string) => servers.get(id)?.client?.pid() ?? null,
  };
}
export type McpServers = ReturnType<typeof createMcpServers>;
