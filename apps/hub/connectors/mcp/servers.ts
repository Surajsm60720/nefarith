import { randomBytes } from "node:crypto";
import { rmSync } from "node:fs";
import { join } from "node:path";
import type { ConnectorSecrets } from "../secrets.ts";
import { redactText, type ConnectorStore } from "../store.ts";
import type { ConnectorAdapter, McpToolView, McpView } from "../types.ts";
import { actionIds, mcpAdapter, serverId, serverSecrets, tierFor, toolClass } from "./adapter.ts";
import { createMcpClient, plainError, type McpClient, type McpListing } from "./client.ts";
import { phoneServerProblem } from "./phone.ts";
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

/** How much each ask mode asks: a browser may only move a tool up this list. */
const ASK_RANK: Record<McpAskMode, number> = { never: 0, auto: 1, always: 2 };

const hostOf = (url: string) => {
  try {
    return url ? new URL(url).host.toLowerCase() : "";
  } catch {
    return url;
  }
};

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
  /** The Test or Refresh under way for each server: a second one waits for it rather than starting another. */
  const testing = new Map<string, Promise<McpTestResult | null>>();

  /**
   * A stdio server's working folder: keyed by its install, so a new server under an old id never starts in
   * the old one's files. Removed with the server.
   */
  const folderOf = (entry: Pick<Entry, "id" | "install">) => join(deps.workDir, `${entry.id}-${entry.install}`);

  function clientOf(entry: Entry): McpClient {
    entry.client ??= createMcpClient(entry.config, {
      secret: (key) => deps.secrets.get(entry.id, key),
      // Saved from the phone: internet addresses only, checked at every connection, and no answer text in errors.
      ...(entry.config.changedBy === "phone" ? { fromPhone: true } : {}),
      cwd: folderOf(entry),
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

  async function testOnce(id: string): Promise<McpTestResult | null> {
    const entry = servers.get(id);
    if (!entry) return null;
    let listing: McpListing;
    try {
      // A fresh start each time: the owner may have just set a token or fixed the command.
      await closeClient(entry);
      listing = await clientOf(entry).list();
    } catch (error) {
      // What the server printed can hold a value it was given: those values are cut out before it's kept.
      const message = redactText(plainError(error), deps.secrets.values(id, serverSecrets(entry.config).map((secret) => secret.key)));
      deps.store.setLastError(id, message);
      deps.notify(id);
      return { ok: false, error: message };
    }
    if (servers.get(id) !== entry) return null;
    const first = entry.config.testedAt === null && entry.config.tools.length === 0;
    const before = new Map(entry.config.tools.map((tool) => [tool.name, JSON.stringify(tool)]));
    const picks: Record<string, McpToolPick> = {};
    for (const tool of listing.tools) {
      const kept = entry.config.picks[tool.name];
      // A tool that now says something else (its words, params or hints) is picked again from off.
      const same = before.get(tool.name) === JSON.stringify(tool);
      picks[tool.name] = kept && same ? kept : { enabled: first && tool.readOnly, ask: "auto" };
    }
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
  }

  async function closeClient(entry: Entry): Promise<void> {
    const client = entry.client;
    entry.client = null;
    await client?.shutdown().catch(() => undefined);
  }

  /**
   * The paired phone may switch this server on, let it change things, test it and turn its tools on: only a
   * server the phone itself saved, at an https address on the internet (reached through the guarded fetch).
   * A server the owner added in the Mac app (on this Mac, their network, or anywhere) is the Mac app's.
   */
  function phoneMay(id: string): boolean {
    const config = servers.get(id)?.config;
    return !!config && config.transport === "http" && config.changedBy === "phone" && phoneServerProblem(config) === null;
  }

  return {
    has: (id: string) => servers.has(id),
    /** How a server is reached: "stdio" runs a command on this Mac, "http" goes to an address. */
    transportOf: (id: string): McpServerConfig["transport"] | null => servers.get(id)?.config.transport ?? null,
    phoneMay,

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
        changedBy: config.changedBy ?? null,
        changedAt: config.changedBy ? (config.changedAt ?? null) : null,
      };
    },

    /**
     * Saves a new server (the Mac app only; routes.ts checks). It starts off, with changes off and no tools
     * until the owner runs Test. Nothing runs here.
     */
    add(input: McpServerInput, from: { phone?: boolean } = {}): { ok: true; id: string } | { ok: false; error: string } {
      const checked = checkServerInput(input);
      if (!checked.ok) return checked;
      const id = serverId(checked.server.name, (candidate) => deps.taken(candidate) || servers.has(candidate) || deps.registry.get(candidate) !== undefined);
      const config: McpServerConfig = {
        ...checked.server,
        tools: [],
        picks: {},
        resources: [],
        prompts: [],
        server: null,
        testedAt: null,
        ...(from.phone ? { changedBy: "phone" as const, changedAt: new Date(deps.now()).toISOString() } : {}),
      };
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
    async edit(
      id: string,
      input: McpServerInput,
      from: { phone?: boolean } = {},
    ): Promise<{ ok: true; dropped: string[]; moved: boolean } | { ok: false; error: string; reason?: "not-found" }> {
      const entry = servers.get(id);
      if (!entry) return { ok: false, error: "There's no MCP server by that name.", reason: "not-found" };
      const checked = checkServerInput(input);
      if (!checked.ok) return checked;
      const before = entry.config;
      // Saved from the phone, it's the phone's (guarded) until the Mac app saves it again.
      const { changedBy: _was, changedAt: _when, ...kept } = before;
      const next: McpServerConfig = { ...kept, ...checked.server, ...(from.phone ? { changedBy: "phone" as const, changedAt: new Date(deps.now()).toISOString() } : {}) };
      const reached = (config: McpServerConfig) => JSON.stringify([config.transport, config.command, config.args, config.url, config.env, config.headers]);
      const moved = reached(before) !== reached(next);
      // Another program or address is another server: what was turned on for the old one starts over.
      const code = (config: McpServerConfig) => JSON.stringify([config.transport, config.command, config.args, config.url]);
      const replaced = code(before) !== code(next);
      // A header's value was set for one host: it never goes to another.
      const hostMoved = hostOf(before.url) !== hostOf(next.url);
      const dropped: string[] = [];
      for (const key of before.env) if (!next.env.includes(key)) dropped.push(envSecret(key));
      for (const key of before.headers) if (!next.headers.includes(key) || hostMoved) dropped.push(headerSecret(key));
      for (const key of dropped) deps.secrets.set(id, key, null);
      entry.config = replaced ? { ...next, tools: [], picks: {}, resources: [], prompts: [], server: null, testedAt: null } : moved ? { ...next, testedAt: null } : next;
      const guardChanged = (before.changedBy === "phone") !== (next.changedBy === "phone");
      if (moved || guardChanged) {
        await closeClient(entry);
        entry.client = null;
        deps.dropPending(id);
      }
      save(entry);
      mount(entry);
      deps.notify(id);
      return { ok: true, dropped, moved };
    },

    /**
     * Test and Refresh: starts (or reaches) the server and lists what it offers. The first listing turns on
     * only the tools the server marks read-only; the rest, and tools that show up later, start off for the
     * owner to pick. A tool that's gone loses its pick, and so does one whose definition changed. One at a
     * time per server: a second Test waits for the first.
     */
    test(id: string): Promise<McpTestResult | null> {
      const running = testing.get(id);
      if (running) return running;
      const run = testOnce(id).finally(() => {
        if (testing.get(id) === run) testing.delete(id);
      });
      testing.set(id, run);
      return run;
    },

    /**
     * Turns a tool on or off, or sets how it asks. Any client may turn a tool off or make it ask more
     * (never → auto → always); only the Mac app (`native`) may turn one on or make it ask less.
     */
    setTool(
      id: string,
      tool: string,
      body: { enabled?: boolean; ask?: McpAskMode },
      from: { native?: boolean; device?: boolean },
    ): { ok: true } | { ok: false; error: string; reason: "not-found" | "native-only" | "invalid" } {
      const entry = servers.get(id);
      if (!entry) return { ok: false, error: "There's no MCP server by that name.", reason: "not-found" };
      const known = entry.config.tools.find((item) => item.name === tool);
      if (!known) return { ok: false, error: `${entry.config.name} has no tool “${tool.slice(0, 60)}”.`, reason: "not-found" };
      const pick = entry.config.picks[tool] ?? { enabled: false, ask: "auto" as const };
      const next: McpToolPick = { enabled: body.enabled ?? pick.enabled, ask: body.ask ?? pick.ask };
      if (next.enabled === pick.enabled && next.ask === pick.ask) return { ok: true };
      if (!from.native) {
        // The owner's paired phone may turn on a tool only of a server it saved itself, at an internet address
        // (`phoneMay`); never one on this Mac or the owner's network, never one the Mac app added.
        const phoneMayRaise = !!from.device && phoneMay(id);
        if (next.enabled && !pick.enabled && !phoneMayRaise) return { ok: false, error: "Turning a tool on is done in the Mac app.", reason: "native-only" };
        // Asking less is the Mac app's, whoever asks.
        if (ASK_RANK[next.ask] < ASK_RANK[pick.ask]) {
          return { ok: false, error: next.ask === "never" ? "Letting a tool run with no yes is set in the Mac app." : "Making a tool ask less is set in the Mac app.", reason: "native-only" };
        }
      }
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

    /** The server's connector was removed: its connection closes and its working folder goes. The gateway forgets its row and tokens. */
    async removed(id: string): Promise<void> {
      const entry = servers.get(id);
      if (!entry) return;
      servers.delete(id);
      await closeClient(entry);
      try {
        rmSync(folderOf(entry), { recursive: true, force: true });
      } catch {
        // Nothing there, or it can't go: a new server never starts in it (each install has its own).
      }
    },

    /** For tests: where this server runs. */
    folderOf: (id: string) => {
      const entry = servers.get(id);
      return entry ? folderOf(entry) : null;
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
