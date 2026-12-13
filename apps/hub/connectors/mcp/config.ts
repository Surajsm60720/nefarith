import { existsSync } from "node:fs";
import { z } from "zod";
import type { JsonSchema } from "./schema.ts";

/**
 * An MCP server as the owner saved it in Settings › Connections (docs/apps/mcp.md), and the checks on
 * what they typed. Kept as JSON in `connector_mcp`; secret values (env tokens, auth headers) are never
 * here: only their names. The values come from the Mac app's Keychain through the secrets route, like
 * any connector token, under the keys `env_<NAME>` and `header_<Name>`.
 */

export type McpTransport = "stdio" | "http";
/** Per tool: follow the server's own hints, always read back and wait for a yes, or never ask. */
export type McpAskMode = "auto" | "always" | "never";
export const MCP_ASK_MODES = ["auto", "always", "never"] as const satisfies readonly McpAskMode[];

/** One tool as the server listed it (at the last Test or Refresh), simplified. */
export type McpToolInfo = {
  /** The server's own name for it, sent back as is when it's called. */
  name: string;
  title: string;
  description: string;
  input: JsonSchema;
  readOnly: boolean;
  destructive: boolean;
  /** The server gave hints at all: a tool with none counts as a change. */
  hinted: boolean;
  /**
   * It may reach beyond this Mac (the spec's default, so anything but an explicit `openWorldHint: false`):
   * what she sends it is guarded like words sent to an address. Left out in rows kept before it was read: true.
   */
  openWorld?: boolean;
};

/** What the owner picked for one tool. */
export type McpToolPick = { enabled: boolean; ask: McpAskMode };

export type McpServerConfig = {
  name: string;
  transport: McpTransport;
  /** stdio: the program and its arguments, run as the owner with only the env given here. */
  command: string;
  args: string[];
  /** http: the server's address (http or https). */
  url: string;
  /** Names of env variables for a stdio server; their values are secrets (`env_<NAME>`). */
  env: string[];
  /** Names of headers for an http server; their values are secrets (`header_<Name>`). */
  headers: string[];
  /** What the server listed at the last Test or Refresh; empty before the first. */
  tools: McpToolInfo[];
  picks: Record<string, McpToolPick>;
  /** Also listed (shown in Settings only; she can't use them yet). */
  resources: string[];
  prompts: string[];
  server: { name: string; version: string } | null;
  testedAt: string | null;
  /**
   * Saved (added or its address changed) from the owner's paired phone, and when: reached only through the
   * guarded fetch (internet addresses only), and the phone's rights reach only these. Cleared when the Mac app
   * saves it.
   */
  changedBy?: "phone";
  changedAt?: string;
};

export const ENV_PREFIX = "env_";
export const HEADER_PREFIX = "header_";
export const envSecret = (name: string) => `${ENV_PREFIX}${name}`;
export const headerSecret = (name: string) => `${HEADER_PREFIX}${name}`;

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const HEADER_NAME = /^[A-Za-z][A-Za-z0-9-]{0,63}$/;
/** Never set from here: they'd change how the program is found or loaded. */
const RESERVED_ENV = new Set(["PATH", "HOME", "USER", "LOGNAME", "SHELL", "NODE_OPTIONS", "LD_PRELOAD", "DYLD_INSERT_LIBRARIES", "DYLD_LIBRARY_PATH"]);
/** The transport sets these itself. */
const RESERVED_HEADERS = new Set(["host", "content-type", "content-length", "accept", "connection", "mcp-session-id", "mcp-protocol-version", "cookie"]);
/** A token pasted into the command or address, where it would be kept in plain text. */
const TOKEN_IN_TEXT = /\b(?:sk-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{8,}|gho_[A-Za-z0-9]{8,}|github_pat_[A-Za-z0-9_]{8,}|xox[abp]-[A-Za-z0-9-]{8,}|glpat-[A-Za-z0-9_-]{8,}|AKIA[A-Z0-9]{12,})|\bBearer\s+\S{8,}/;

export const NAME_MAX = 40;
const COMMAND_MAX = 300;
const ARG_MAX = 1000;
const ARGS_MAX = 40;
const URL_MAX = 2000;
const KEYS_MAX = 20;

/** What Add and Edit take. */
export const serverInput = z
  .object({
    name: z.string().max(200),
    transport: z.enum(["stdio", "http"]),
    command: z.string().max(2000).optional(),
    args: z.array(z.string().max(4000)).max(100).optional(),
    url: z.string().max(4000).optional(),
    env: z.array(z.string().max(200)).max(100).optional(),
    headers: z.array(z.string().max(200)).max(100).optional(),
  })
  .strict();
export type McpServerInput = z.infer<typeof serverInput>;

/** The parts of a server the owner types, checked. Errors are plain words for Settings. */
export type CheckedServer = Pick<McpServerConfig, "name" | "transport" | "command" | "args" | "url" | "env" | "headers">;

export function checkServerInput(input: McpServerInput): { ok: true; server: CheckedServer } | { ok: false; error: string } {
  const name = input.name.replace(/[\u0000-\u001f\u007f\p{Cf}]+/gu, " ").replace(/\s+/g, " ").trim();
  if (!name) return { ok: false, error: "Give it a name." };
  if (name.length > NAME_MAX) return { ok: false, error: `Keep the name under ${NAME_MAX} characters.` };
  if (!/\p{L}|\p{N}/u.test(name)) return { ok: false, error: "The name needs a letter or a number." };
  const unique = (list: string[]) => [...new Set(list.map((item) => item.trim()).filter(Boolean))];
  if (input.transport === "stdio") {
    const command = (input.command ?? "").trim();
    if (!command) return { ok: false, error: "Type the command that starts the server." };
    if (command.length > COMMAND_MAX) return { ok: false, error: "That command is too long." };
    if (/[\u0000-\u001f]/.test(command)) return { ok: false, error: "The command can't have line breaks." };
    // "npx -y pkg" pasted whole: the program is one thing, each argument another (a path with spaces is fine).
    if (/\s/.test(command) && !existsSync(command)) return { ok: false, error: "Put the program in Command and each argument on its own line under Arguments." };
    const args = (input.args ?? []).map((arg) => arg.trim()).filter((arg) => arg !== "");
    if (args.length > ARGS_MAX) return { ok: false, error: `Use at most ${ARGS_MAX} arguments.` };
    if (args.some((arg) => arg.length > ARG_MAX || /[\u0000-\u0008\u000a-\u001f]/.test(arg))) return { ok: false, error: "An argument is too long or has a line break." };
    if ([command, ...args].some((part) => TOKEN_IN_TEXT.test(part))) return { ok: false, error: "That looks like a token. Put it in a secret env variable instead, so it stays in the Keychain." };
    const env = unique(input.env ?? []);
    if (env.length > KEYS_MAX) return { ok: false, error: `Use at most ${KEYS_MAX} env variables.` };
    const badEnv = env.find((key) => !ENV_NAME.test(key));
    if (badEnv) return { ok: false, error: `“${badEnv.slice(0, 40)}” isn't an env variable name (letters, digits and _).` };
    const reservedEnv = env.find((key) => RESERVED_ENV.has(key.toUpperCase()));
    if (reservedEnv) return { ok: false, error: `${reservedEnv} can't be set here.` };
    if ((input.headers ?? []).some((key) => key.trim())) return { ok: false, error: "Headers are for servers at a web address." };
    return { ok: true, server: { name, transport: "stdio", command, args, url: "", env, headers: [] } };
  }
  const url = (input.url ?? "").trim();
  const why = urlProblem(url);
  if (why) return { ok: false, error: why };
  const headers = unique(input.headers ?? []);
  if (headers.length > KEYS_MAX) return { ok: false, error: `Use at most ${KEYS_MAX} headers.` };
  const badHeader = headers.find((key) => !HEADER_NAME.test(key));
  if (badHeader) return { ok: false, error: `“${badHeader.slice(0, 40)}” isn't a header name.` };
  const reservedHeader = headers.find((key) => RESERVED_HEADERS.has(key.toLowerCase()));
  if (reservedHeader) return { ok: false, error: `${reservedHeader} is set by Nefarith itself.` };
  if (new Set(headers.map((key) => key.toLowerCase())).size !== headers.length) return { ok: false, error: "A header is listed twice." };
  if ((input.env ?? []).some((key) => key.trim())) return { ok: false, error: "Env variables are for servers that run on this Mac." };
  return { ok: true, server: { name, transport: "http", command: "", args: [], url, env: [], headers } };
}

/** Why an address can't be used, or null: http or https only, no name and password in it, no token in it. */
export function urlProblem(raw: string): string | null {
  if (!raw) return "Type the server's address.";
  if (raw.length > URL_MAX) return "That address is too long.";
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "That isn't a web address.";
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return "The address must start with http:// or https://.";
  if (url.username || url.password) return "Leave the name and password out of the address; add them as a header.";
  // Plain http only on this Mac or the tailnet: anywhere else, a header's token and her words would cross in the clear.
  if (url.protocol === "http:" && !privateHost(url.hostname)) return "Use https:// for a server on the internet. Plain http:// is only for this Mac or your tailnet.";
  if (TOKEN_IN_TEXT.test(raw)) return "That address has a token in it. Add it as a header instead, so it stays in the Keychain.";
  return null;
}

/**
 * A host plain http may reach: this Mac (localhost, 127.0.0.0/8, ::1) or the tailnet (100.64.0.0/10, *.ts.net).
 */
export function privateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (host === "localhost" || host.endsWith(".localhost") || host === "::1") return true;
  if (host.endsWith(".ts.net")) return true;
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!ipv4) return false;
  const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
  if (ipv4.slice(1).some((part) => Number(part) > 255)) return false;
  return a === 127 || (a === 100 && b >= 64 && b <= 127);
}

/** A shell-style quote for showing the exact command: plain words as they are, anything else in single quotes. */
export function quoteArg(arg: string): string {
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, `'\\''`)}'`;
}

/** The exact command that will run, as the owner sees it before the first run. */
export function commandLine(server: Pick<McpServerConfig, "command" | "args">): string {
  return [server.command, ...server.args].map(quoteArg).join(" ");
}

/** A kept row read back; anything malformed is filled with safe defaults (a tool with no pick stays off). */
export function readConfig(text: string): McpServerConfig | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Partial<McpServerConfig>;
  const strings = (list: unknown) => (Array.isArray(list) ? list.filter((item): item is string => typeof item === "string") : []);
  if (typeof value.name !== "string" || (value.transport !== "stdio" && value.transport !== "http")) return null;
  const picks: Record<string, McpToolPick> = {};
  if (value.picks && typeof value.picks === "object") {
    for (const [tool, pick] of Object.entries(value.picks)) {
      if (!pick || typeof pick !== "object") continue;
      const ask = MCP_ASK_MODES.includes((pick as McpToolPick).ask) ? (pick as McpToolPick).ask : "auto";
      picks[tool] = { enabled: (pick as McpToolPick).enabled === true, ask };
    }
  }
  return {
    name: value.name,
    transport: value.transport,
    command: typeof value.command === "string" ? value.command : "",
    args: strings(value.args),
    url: typeof value.url === "string" ? value.url : "",
    env: strings(value.env),
    headers: strings(value.headers),
    tools: Array.isArray(value.tools) ? (value.tools.filter((tool) => tool && typeof tool.name === "string") as McpToolInfo[]) : [],
    picks,
    resources: strings(value.resources),
    prompts: strings(value.prompts),
    server: value.server && typeof value.server.name === "string" ? { name: value.server.name, version: String(value.server.version ?? "") } : null,
    testedAt: typeof value.testedAt === "string" ? value.testedAt : null,
    ...(value.changedBy === "phone" ? { changedBy: "phone" as const, changedAt: typeof value.changedAt === "string" ? value.changedAt : "" } : {}),
  };
}
