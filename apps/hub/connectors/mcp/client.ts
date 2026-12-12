import { mkdirSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { McpServerConfig, McpToolInfo } from "./config.ts";
import { shortText, simplifySchema } from "./schema.ts";

/**
 * One MCP server's connection (docs/apps/mcp.md), through the official SDK. It connects only when something
 * needs it (a Test, a Refresh, a call), reconnects after a failure, gives up on a server that's slow to start
 * or answer, and closes after a while unused and when the hub stops.
 *
 * A server on this Mac runs as a child process with only a few plain variables from the hub's environment
 * (`BASE_ENV`: never its .env keys or tokens) plus the env the owner gave it, in its own working folder.
 */

/** From the hub's own environment, only these reach a server (enough to find programs and a home folder). */
const BASE_ENV = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "TERM", "TMPDIR", "LANG", "LC_ALL"] as const;
export const CONNECT_TIMEOUT_MS = 30_000;
export const LIST_TIMEOUT_MS = 15_000;
/** A server unused this long is closed; the next call starts it again. */
export const IDLE_MS = 10 * 60_000;
/** The most of a server's error output kept, to say why it failed to start. */
const STDERR_KEEP = 2000;
const MAX_TOOLS = 200;
const MAX_PAGES = 10;

export type McpEnv = Record<string, string>;

/** Only the base variables from `from`, then the server's own. */
export function serverEnv(own: McpEnv, from: NodeJS.ProcessEnv = process.env): McpEnv {
  const env: McpEnv = {};
  for (const key of BASE_ENV) {
    const value = from[key];
    if (typeof value === "string" && value && !value.startsWith("()")) env[key] = value;
  }
  return { ...env, ...own };
}

export type McpCallResult = {
  content?: unknown[];
  structuredContent?: unknown;
  isError?: boolean;
};

export type McpListing = {
  server: { name: string; version: string } | null;
  tools: McpToolInfo[];
  resources: string[];
  prompts: string[];
};

export type McpClientOptions = {
  /** The server's secrets, by key (`env_<NAME>`, `header_<Name>`), read when it connects. */
  secret: (key: string) => string | undefined;
  /** A working folder for a server on this Mac (created on first run). */
  cwd: string;
  connectTimeoutMs?: number;
  idleMs?: number;
  /** For tests: the hub's environment as the child would have seen it. */
  baseEnv?: NodeJS.ProcessEnv;
};

/** The tool as kept: names, words and hints, with its input schema made small. */
export function toolInfo(raw: {
  name: string;
  title?: string;
  description?: string;
  inputSchema?: unknown;
  annotations?: { title?: string; readOnlyHint?: boolean; destructiveHint?: boolean };
}): McpToolInfo {
  const hints = raw.annotations ?? {};
  const hinted = typeof hints.readOnlyHint === "boolean" || typeof hints.destructiveHint === "boolean";
  return {
    name: raw.name,
    title: shortText(raw.title ?? hints.title ?? "", 80),
    description: shortText(raw.description ?? "", 400),
    input: simplifySchema(raw.inputSchema),
    readOnly: hints.readOnlyHint === true,
    // The spec's default for a tool that isn't read-only is destructive.
    destructive: hints.readOnlyHint === true ? false : hints.destructiveHint !== false,
    hinted,
  };
}

export function createMcpClient(config: Pick<McpServerConfig, "name" | "transport" | "command" | "args" | "url" | "env" | "headers">, opts: McpClientOptions) {
  let client: Client | null = null;
  let transport: Transport | null = null;
  let connecting: Promise<Client> | null = null;
  let stderr = "";
  let idleTimer: NodeJS.Timeout | undefined;
  let closed = false;
  let pid: number | null = null;
  const idleMs = opts.idleMs ?? IDLE_MS;

  const missing = () => [...config.env.map((key) => `env_${key}`), ...config.headers.map((key) => `header_${key}`)].filter((key) => !opts.secret(key));

  function stdioTransport(): StdioClientTransport {
    const own: McpEnv = {};
    for (const key of config.env) own[key] = opts.secret(`env_${key}`) ?? "";
    try {
      mkdirSync(opts.cwd, { recursive: true });
    } catch {
      // The server starts in whatever folder exists; it fails plainly if it needs one.
    }
    const made = new StdioClientTransport({ command: config.command, args: config.args, env: serverEnv(own, opts.baseEnv), cwd: opts.cwd, stderr: "pipe" });
    stderr = "";
    made.stderr?.on("data", (chunk: Buffer) => {
      stderr = `${stderr}${chunk.toString("utf8")}`.slice(-STDERR_KEEP);
    });
    return made;
  }

  function headerInit(): RequestInit {
    const headers: Record<string, string> = {};
    for (const key of config.headers) {
      const value = opts.secret(`header_${key}`);
      if (value) headers[key] = value;
    }
    return { headers };
  }

  async function withDeadline<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([work, new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(`${what} didn't answer in time.`)), ms)))]);
    } finally {
      clearTimeout(timer);
    }
  }

  async function open(): Promise<Client> {
    const need = missing();
    if (need.length) throw new Error(`It needs ${need.map((key) => key.replace(/^(?:env|header)_/, "")).join(", ")} first (set in the Mac app).`);
    const timeout = opts.connectTimeoutMs ?? CONNECT_TIMEOUT_MS;
    const made = new Client({ name: "nefarith", version: "1.0.0" }, { capabilities: {} });
    if (config.transport === "stdio") {
      const stdio = stdioTransport();
      try {
        await withDeadline(made.connect(stdio, { timeout }), timeout + 1000, "The server");
      } catch (error) {
        await stdio.close().catch(() => undefined);
        throw new Error(startError(error));
      }
      transport = stdio;
      pid = stdio.pid;
    } else {
      const url = new URL(config.url);
      try {
        const http = new StreamableHTTPClientTransport(url, { requestInit: headerInit() });
        await withDeadline(made.connect(http, { timeout }), timeout + 1000, "The server");
        transport = http;
      } catch (first) {
        await made.close().catch(() => undefined);
        // An older server speaks the HTTP+SSE transport: the SDK's own fallback order.
        const sse = new SSEClientTransport(url, { requestInit: headerInit() });
        const again = new Client({ name: "nefarith", version: "1.0.0" }, { capabilities: {} });
        try {
          await withDeadline(again.connect(sse, { timeout }), timeout + 1000, "The server");
        } catch {
          await sse.close().catch(() => undefined);
          throw new Error(plainError(first));
        }
        transport = sse;
        bind(again);
        return again;
      }
    }
    bind(made);
    return made;
  }

  function bind(made: Client): void {
    client = made;
    made.onclose = () => {
      if (client === made) {
        client = null;
        transport = null;
        pid = null;
      }
    };
    made.onerror = () => undefined;
  }

  function startError(error: unknown): string {
    const said = stderr.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).slice(-2).join(" ");
    const base = plainError(error);
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return `Couldn't find “${config.command}” on this Mac.`;
    return said ? `${base} It said: ${shortText(said, 300)}` : base;
  }

  async function connected(): Promise<Client> {
    if (closed) throw new Error("The hub is stopping.");
    if (client) return client;
    connecting ??= open().finally(() => {
      connecting = null;
    });
    return connecting;
  }

  function touch(): void {
    clearTimeout(idleTimer);
    if (idleMs > 0) {
      idleTimer = setTimeout(() => void drop(), idleMs);
      idleTimer.unref();
    }
  }

  /** Closes the connection (a stdio server is stopped); the next use starts it again. */
  async function drop(): Promise<void> {
    clearTimeout(idleTimer);
    const was = transport;
    const child = pid;
    client = null;
    transport = null;
    pid = null;
    if (!was) return;
    await was.close().catch(() => undefined);
    // A child that's still there after its stdin closed is told to stop.
    if (child) {
      try {
        process.kill(child, 0);
        process.kill(child, "SIGTERM");
      } catch {
        // Already gone.
      }
    }
  }

  async function listAll<T>(fetchPage: (cursor?: string) => Promise<{ items: T[]; nextCursor?: string }>, max: number): Promise<T[]> {
    const out: T[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MAX_PAGES && out.length < max; page += 1) {
      const got = await fetchPage(cursor);
      out.push(...got.items);
      if (!got.nextCursor) break;
      cursor = got.nextCursor;
    }
    return out.slice(0, max);
  }

  return {
    /** The server's info, tools, resources and prompts (it starts the server if it isn't running). */
    async list(): Promise<McpListing> {
      const live = await connected();
      touch();
      const caps = live.getServerCapabilities() ?? {};
      const version = live.getServerVersion();
      const options = { timeout: LIST_TIMEOUT_MS };
      const tools = caps.tools
        ? await listAll(async (cursor) => {
            const got = await live.listTools(cursor ? { cursor } : undefined, options);
            return { items: got.tools, nextCursor: got.nextCursor };
          }, MAX_TOOLS)
        : [];
      const resources = caps.resources
        ? await listAll(async (cursor) => {
            const got = await live.listResources(cursor ? { cursor } : undefined, options);
            return { items: got.resources.map((resource) => shortText(resource.name || resource.uri, 80)), nextCursor: got.nextCursor };
          }, 50).catch(() => [])
        : [];
      const prompts = caps.prompts
        ? await listAll(async (cursor) => {
            const got = await live.listPrompts(cursor ? { cursor } : undefined, options);
            return { items: got.prompts.map((prompt) => shortText(prompt.name, 80)), nextCursor: got.nextCursor };
          }, 50).catch(() => [])
        : [];
      return {
        server: version ? { name: shortText(version.title ?? version.name, 80), version: shortText(version.version, 40) } : null,
        tools: tools.map(toolInfo),
        resources,
        prompts,
      };
    },

    /**
     * Calls a tool. A read that fails because the connection broke is tried once more on a fresh one; a
     * change never is (it may have gone through).
     */
    async call(name: string, args: Record<string, unknown>, opts2: { signal?: AbortSignal; timeoutMs: number; retry: boolean }): Promise<McpCallResult> {
      const attempt = async () => {
        const live = await connected();
        touch();
        return (await live.callTool({ name, arguments: args }, undefined, { signal: opts2.signal, timeout: opts2.timeoutMs })) as McpCallResult;
      };
      try {
        return await attempt();
      } catch (error) {
        if (!opts2.retry || opts2.signal?.aborted || !brokenConnection(error)) throw new Error(plainError(error));
        await drop();
        try {
          return await attempt();
        } catch (again) {
          throw new Error(plainError(again));
        }
      }
    },

    /** Whether it's running now (for tests and Settings). */
    running: () => client !== null,
    pid: () => pid,
    close: drop,
    /** The hub is stopping: close, and refuse anything after. */
    async shutdown(): Promise<void> {
      closed = true;
      await drop();
    },
    /** Synchronous last resort when the process exits: stop the child. */
    killNow(): void {
      if (pid) {
        try {
          process.kill(pid, "SIGTERM");
        } catch {
          // Already gone.
        }
      }
    },
  };
}
export type McpClient = ReturnType<typeof createMcpClient>;

/** The connection itself broke (the server exited, the socket closed), not the tool. */
function brokenConnection(error: unknown): boolean {
  const code = (error as { code?: unknown })?.code;
  const text = error instanceof Error ? error.message : String(error);
  return code === -32000 || /connection closed|not connected|ECONNRESET|EPIPE|socket hang up|fetch failed/i.test(text);
}

/** An error as one plain line for Settings and for her. */
export function plainError(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  const code = (error as { code?: unknown })?.code;
  if (code === -32001 || /request timed out/i.test(text)) return "It didn't answer in time.";
  if (code === "ECONNREFUSED" || /ECONNREFUSED/.test(text)) return "Nothing answered at that address.";
  if (/connection closed/i.test(text)) return "The server stopped.";
  return shortText(text.replace(/^MCP error -?\d+:\s*/, ""), 300) || "It failed.";
}
