import type { ConnectorAction, ConnectorAdapter, ConnectorSecret, ConnectorTier } from "../types.ts";
import type { McpCallResult, McpClient } from "./client.ts";
import { envSecret, headerSecret, type McpServerConfig, type McpToolInfo, type McpToolPick } from "./config.ts";
import { inputValidator, schemaShape, shortText } from "./schema.ts";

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

/** A value's words, nested keys left out ("Alice, person, likes tea"), for a read-back that's said aloud. */
function leafWords(value: unknown, depth = 0): string[] {
  if (value === null || value === undefined) return [];
  if (typeof value === "string") return value.trim() ? [value.trim()] : [];
  if (typeof value === "number" || typeof value === "boolean") return [String(value)];
  if (depth > 3) return [];
  if (Array.isArray(value)) return value.flatMap((item) => leafWords(item, depth + 1));
  if (typeof value === "object") return Object.values(value as Record<string, unknown>).flatMap((item) => leafWords(item, depth + 1));
  return [];
}

/** Params as the owner hears them: "path: /notes/a.txt; content: hello", capped. */
export function spokenParams(params: unknown, max = 180): string {
  if (!params || typeof params !== "object" || Array.isArray(params)) return "";
  const parts = Object.entries(params as Record<string, unknown>)
    .map(([key, value]) => {
      const words = leafWords(value).join(", ").replace(/\s+/g, " ");
      return words ? `${key.replace(/[_-]+/g, " ")}: ${words}` : "";
    })
    .filter(Boolean);
  const text = parts.join("; ");
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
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
    const label = tool.title || tool.name;
    const about = shortText(`${tool.title && tool.title !== tool.name ? `${tool.title}. ` : ""}${tool.description}`, DESCRIPTION_MAX) || label;
    const description = `${about} Params ${schemaShape(tool.input)}.`;
    const strings = Object.entries(tool.input.properties ?? {})
      .filter(([, value]) => value.type === "string" || (Array.isArray(value.type) && value.type.includes("string")))
      .map(([key]) => key);
    const kind = /(?:^|[_-])(?:delete|remove|drop|destroy)(?:[_-]|$)/i.test(tool.name) ? "delete" : /(?:^|[_-])(?:add|create|new|insert|write|append|save)(?:[_-]|$)/i.test(tool.name) ? "add" : "edit";
    return {
      id: action,
      tier,
      description,
      input: inputValidator(tool.input),
      resultCap: MCP_RESULT_CAP,
      // A server at an address gets none of her words in a turn that read outside data from elsewhere.
      ...(remote && strings.length ? { sendsWords: strings } : {}),
      ...(tier === "write"
        ? {
            change: kind,
            // Its kind of change can't be read from the owner's words: the read-back and their yes are the consent.
            anyAsk: true,
            alwaysAsk: true,
            summary: (params: unknown) => {
              const given = spokenParams(params);
              return `Run “${label}” on ${config.name}${given ? `, with ${given}` : ""}`;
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
