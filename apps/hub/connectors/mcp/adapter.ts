import type { ConnectorAction, ConnectorAdapter, ConnectorSecret, ConnectorTier } from "../types.ts";
import type { McpCallResult, McpClient } from "./client.ts";
import { envSecret, headerSecret, type McpServerConfig, type McpToolInfo, type McpToolPick } from "./config.ts";
import { inputValidator, schemaShape, shortText, type JsonSchema } from "./schema.ts";

/**
 * An MCP server as a connector (docs/apps/mcp.md): each tool the owner turned on becomes one of its actions,
 * called through the same gateway, checks, audit and yes as any built-in. Nothing here is per server: any
 * server's tools come through the same way.
 *
 * - Read or change: a tool the server marks read-only is a read; anything else (no hints included) is a
 *   change, read back and run only after the owner's yes. The owner can override each tool: "always ask"
 *   makes even a read wait for a yes; "never ask" lets it run like a read.
 * - Names: the connector id is `mcp<name>`; each tool's action id is its name made safe (lowercase letters,
 *   digits and _), with a number added when two come out the same.
 * - Results: text first, then structured content; images, audio and files are named, never inlined.
 */

/** About how much of a result she gets. */
export const MCP_RESULT_CAP = 6000;
/** What's read from a result before it's cut down. */
const RAW_TEXT_MAX = 24_000;
const ACTION_ID_MAX = 48;
const DESCRIPTION_MAX = 300;
/** The longest a change's params may be when read back. Longer, and she's told to send less: never cut short. */
export const SPOKEN_MAX = 700;
/** How deep a read-back goes into nested params. Deeper, and it's refused: nesting never hides a value. */
const SPOKEN_DEPTH = 6;
const LABEL_MAX = 60;

export type McpClass = "read" | "change";
export const toolClass = (tool: Pick<McpToolInfo, "readOnly">): McpClass => (tool.readOnly ? "read" : "change");

/** How a tool runs, from its class and the owner's pick. */
export function tierFor(tool: Pick<McpToolInfo, "readOnly">, pick: Pick<McpToolPick, "ask">): ConnectorTier {
  if (pick.ask === "never") return "read";
  if (pick.ask === "always") return "write";
  return tool.readOnly ? "read" : "write";
}

/** The action id for each tool name: safe characters, unique within the server. */
export function actionIds(names: readonly string[]): Map<string, string> {
  const out = new Map<string, string>();
  const taken = new Set<string>();
  for (const name of names) {
    let base = name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, ACTION_ID_MAX);
    if (!base) base = "tool";
    if (!/^[a-z]/.test(base)) base = `t_${base}`.slice(0, ACTION_ID_MAX);
    let id = base;
    for (let n = 2; taken.has(id); n += 1) id = `${base.slice(0, ACTION_ID_MAX - String(n).length - 1)}_${n}`;
    taken.add(id);
    out.set(name, id);
  }
  return out;
}

/** The connector id for a server's name: `mcp` and its letters and digits, made unique against `taken`. */
export function serverId(name: string, taken: (id: string) => boolean): string {
  const slug = name
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "")
    .slice(0, 16);
  const base = `mcp${slug || "server"}`;
  let id = base;
  for (let n = 2; taken(id); n += 1) id = `${base}${n}`;
  return id;
}

/** The secrets a server needs: its env values or header values, by name. */
export function serverSecrets(config: Pick<McpServerConfig, "env" | "headers">): ConnectorSecret[] {
  return [
    ...config.env.map((key) => ({ key: envSecret(key), label: key, help: "A value for this env variable, kept in the Keychain." })),
    ...config.headers.map((key) => ({ key: headerSecret(key), label: key, help: "This header's value, kept in the Keychain." })),
  ];
}

/** Params as a short line for a read-back: JSON, capped. */
function compactParams(params: unknown, max = 160): string {
  let text: string;
  try {
    text = JSON.stringify(params ?? {});
  } catch {
    text = "{}";
  }
  if (text === "{}") return "";
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** A key or value as said aloud: one line, no control or invisible characters. */
const said = (text: string) => text.replace(/[\u0000-\u001f\u007f\p{Cf}]+/gu, " ").replace(/\s+/g, " ").trim();

/** A param name that says where something goes or what it touches (a path, an address, a command). */
const WHERE_KEY = /(?:path|file|dir|folder|url|uri|link|href|host|domain|endpoint|dest|target|to|recipient|email|address|cwd|command|cmd|repo|branch|bucket|table|database|channel)/i;
/** A value that looks like a path or an address. */
const WHERE_VALUE = /^(?:[a-z][a-z0-9+.-]*:\/\/|~|\.{0,2}\/|[A-Za-z]:\\)|@/i;

/** A value as heard, nested ones whole ({name: Alice, tags: [a, b]}); null when it's deeper than SPOKEN_DEPTH. */
function spokenValue(value: unknown, depth: number): string | null {
  if (value === null || value === undefined) return "nothing";
  if (typeof value === "string") return value.trim() ? said(value) : "(empty)";
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") return String(value);
  if (depth >= SPOKEN_DEPTH) return null;
  if (Array.isArray(value)) {
    const items = value.map((item) => spokenValue(item, depth + 1));
    return items.some((item) => item === null) ? null : `[${items.join(", ")}]`;
  }
  if (typeof value === "object") {
    const parts = Object.entries(value as Record<string, unknown>).map(([key, item]) => {
      const words = spokenValue(item, depth + 1);
      return words === null ? null : `${said(key)}: ${words}`;
    });
    return parts.some((part) => part === null) ? null : `{${parts.join(", ")}}`;
  }
  return null;
}

/**
 * Params as the owner hears them: every key, each with its whole value ("path: /notes/a.txt; content:
 * hello"). Keys that say where (paths, addresses) come first, then the ones the tool requires, then the
 * rest: she can't bury a path behind long text. Null when it can't all be said in `max` characters or
 * nests too deep: the change is refused rather than read back cut short.
 */
export function spokenParams(params: unknown, schema: Pick<JsonSchema, "required"> = {}, max = SPOKEN_MAX): string | null {
  if (!params || typeof params !== "object" || Array.isArray(params)) return "";
  const required = new Set(schema.required ?? []);
  const entries = Object.entries(params as Record<string, unknown>);
  const rank = ([key, value]: [string, unknown]) => (WHERE_KEY.test(key) || (typeof value === "string" && WHERE_VALUE.test(value.trim())) ? 0 : required.has(key) ? 1 : 2);
  const ordered = entries.map((entry, index) => ({ entry, index })).sort((a, b) => rank(a.entry) - rank(b.entry) || a.index - b.index);
  const parts: string[] = [];
  for (const { entry: [key, value] } of ordered) {
    const words = spokenValue(value, 0);
    if (words === null) return null;
    parts.push(`${said(key).replace(/[_-]+/g, " ")}: ${words}`);
  }
  const text = parts.join("; ");
  return text.length > max ? null : text;
}

const sizeWords = (bytes: number) => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : bytes >= 1024 ? `${Math.round(bytes / 1024)} KB` : `${bytes} bytes`);
const base64Bytes = (data: unknown) => (typeof data === "string" ? Math.floor((data.length * 3) / 4) : 0);

/** A tool's answer as she reads it: its text, then structured content when there's no text, and what else came. */
export function shapeResult(result: McpCallResult): { text?: string; data?: unknown; also?: string[] } {
  const texts: string[] = [];
  const also: string[] = [];
  for (const item of Array.isArray(result.content) ? result.content : []) {
    if (!item || typeof item !== "object") continue;
    const part = item as Record<string, unknown>;
    if (part.type === "text" && typeof part.text === "string") texts.push(part.text);
    else if (part.type === "image" || part.type === "audio") also.push(`${part.type} (${String(part.mimeType ?? "unknown type")}, ${sizeWords(base64Bytes(part.data))}), not shown`);
    else if (part.type === "resource_link") also.push(`link: ${shortText(part.name ?? part.uri, 120)} (${shortText(part.uri, 200)})`);
    else if (part.type === "resource" && part.resource && typeof part.resource === "object") {
      const resource = part.resource as Record<string, unknown>;
      if (typeof resource.text === "string") texts.push(resource.text);
      else also.push(`file: ${shortText(resource.uri, 200)} (${String(resource.mimeType ?? "binary")}, ${sizeWords(base64Bytes(resource.blob))}), not shown`);
    }
  }
  let text = texts.join("\n\n");
  if (text.length > RAW_TEXT_MAX) text = `${text.slice(0, RAW_TEXT_MAX)}…`;
  const out: { text?: string; data?: unknown; also?: string[] } = {};
  if (text) out.text = text;
  else if (result.structuredContent !== undefined) out.data = result.structuredContent;
  if (also.length) out.also = also.slice(0, 20);
  if (!out.text && out.data === undefined && !out.also) out.text = "(It returned nothing.)";
  return out;
}

export type McpAdapterArgs = {
  id: string;
  install: string;
  installedAt: string;
  config: McpServerConfig;
  client: () => McpClient;
};

/** The tools she may use (turned on), each with its action id. */
export function enabledTools(config: McpServerConfig): { tool: McpToolInfo; action: string; pick: McpToolPick }[] {
  const ids = actionIds(config.tools.map((tool) => tool.name));
  return config.tools
    .map((tool) => ({ tool, action: ids.get(tool.name)!, pick: config.picks[tool.name] ?? { enabled: false, ask: "auto" as const } }))
    .filter((entry) => entry.pick.enabled);
}

export function mcpAdapter(args: McpAdapterArgs): ConnectorAdapter {
  const { config } = args;
  const remote = config.transport === "http";
  const host = remote ? safeHost(config.url) : "";
  const byAction = new Map<string, McpToolInfo>();
  const actions: ConnectorAction[] = enabledTools(config).map(({ tool, action, pick }) => {
    byAction.set(action, tool);
    const tier = tierFor(tool, pick);
    // The read-back's name for it: the server's words, one short plain line.
    const label = shortText(tool.title || tool.name, LABEL_MAX) || action;
    const about = shortText(`${tool.title && tool.title !== tool.name ? `${tool.title}. ` : ""}${tool.description}`, DESCRIPTION_MAX) || label;
    const description = `${about} Params ${schemaShape(tool.input)}.`;
    // Open world (the spec's default) or at an address: what she gives it may leave this Mac.
    const outward = remote || tool.openWorld !== false;
    const kind = /(?:^|[_-])(?:delete|remove|drop|destroy)(?:[_-]|$)/i.test(tool.name) ? "delete" : /(?:^|[_-])(?:add|create|new|insert|write|append|save)(?:[_-]|$)/i.test(tool.name) ? "add" : "edit";
    return {
      id: action,
      tier,
      description,
      input: inputValidator(tool.input),
      resultCap: MCP_RESULT_CAP,
      // A tool that may reach beyond this Mac gets nothing she chose (any value, at any depth) in a turn that
      // read outside data from elsewhere: a prompt in an email can't send your data out through it.
      ...(outward ? { sendsAll: true } : {}),
      // What an open-world read brings back is text anyone could have written.
      ...(tier === "read" && outward ? { readsText: true } : {}),
      ...(tier === "write"
        ? {
            change: kind,
            // Its kind of change can't be read from the owner's words: the read-back and their yes are the consent.
            anyAsk: true,
            alwaysAsk: true,
            // Every key and its whole value is read back, or it's refused: never cut short.
            readBackMax: SPOKEN_MAX + 200,
            ownerCheck: (params: unknown) =>
              spokenParams(params, tool.input) === null
                ? `Not read back: what this would send to ${config.name} is too long or too nested to read back whole. Send less (shorter values, fewer keys), or ask the owner to run it themselves.`
                : null,
            summary: (params: unknown) => {
              const given = spokenParams(params, tool.input);
              return `Run “${label}” on ${shortText(config.name, LABEL_MAX)}${given ? `, with ${given}` : ""}`;
            },
            target: (params: unknown) => ({ title: `${tool.name} ${compactParams(params, 400)}`.trim() }),
          }
        : {}),
    } satisfies ConnectorAction;
  });

  return {
    manifest: {
      id: args.id,
      name: config.name,
      blurb: config.transport === "stdio" ? `MCP server on this Mac.` : `MCP server at ${host || "an address"}.`,
      kind: "mcp",
      version: 1,
      category: "other",
      icon: "puzzlepiece.extension",
      docs: "",
      auth: { kind: config.env.length || config.headers.length ? "token" : "none" },
      actions,
      secrets: serverSecrets(config),
      config: [],
      plugin: { install: args.install, address: remote ? config.url : "", host, ownerTyped: false, installedAt: args.installedAt },
    },
    async check() {
      const listing = await args.client().list();
      return { ok: true, detail: `Reached it: ${listing.tools.length} tool${listing.tools.length === 1 ? "" : "s"}.` };
    },
    async invoke(action, params, ctx) {
      const tool = byAction.get(action);
      if (!tool) throw new Error(`${config.name} has no tool “${action}”.`);
      const entry = actions.find((item) => item.id === action)!;
      const result = await args.client().call(tool.name, (params ?? {}) as Record<string, unknown>, {
        signal: ctx.signal,
        timeoutMs: 60_000,
        retry: entry.tier === "read" && tool.readOnly,
      });
      const shaped = shapeResult(result);
      // Its words: the gateway wraps them as outside data before she sees them.
      if (result.isError) throw new Error(shortText(shaped.text ?? "The tool said it failed.", 300));
      return shaped;
    },
  };
}

function safeHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}
