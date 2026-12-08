import { z } from "zod";
import { addressKind, baseUrl, clip, requestText, type FetchLike, type FetchReach } from "./builtin/http.ts";
import { pickResult, parsePickPath, type PickSpec } from "./manifest-pick.ts";
import type { ConnectorAction, ConnectorAdapter, ConnectorManifest, PluginInfo } from "./types.ts";

/**
 * Connectors from a manifest file, no code (docs/apps/connectors.md, "Connectors from a file").
 * A JSON file names one fixed https host (or an address on the owner's network that they type in
 * the Mac app), the tokens it needs by name, and a few GET reads: a path and query template and a
 * field picker. The hub checks it here, shows what it reaches before it's turned on, and runs it;
 * nothing in the file executes.
 *
 * What a file can't do: send anything but GET; put an input into the scheme, host, port or a
 * header; carry a token value; reuse a built-in's id or another connector's tokens; return more
 * than 50 rows; or put instructions to her in its words.
 */

export const MANIFEST_FORMAT = 1;
/** The most a file may be, as text. */
export const MANIFEST_MAX_BYTES = 64 * 1024;
export const MAX_ROWS = 50;
export const MAX_ACTIONS = 12;
const NAME_MAX = 40;
const DESCRIPTION_MAX = 160;
const ACTION_DESCRIPTION_MAX = 240;
const PARAM_DESCRIPTION_MAX = 120;
/** Ids a file can never take, beside every built-in's and every installed one's. */
const RESERVED_IDS = ["calls", "manifests", "new", "default", "connectors", "hub", "nefarith", "plugin", "plugins", "mac", "settings"];

type ParamSpec = {
  type: "string" | "integer" | "number" | "boolean";
  description: string;
  required: boolean;
  enum?: string[];
  min?: number;
  max?: number;
  maxLength: number;
  default?: string | number | boolean;
};

type ActionSpec = {
  id: string;
  description: string;
  path: string;
  query: [string, string][];
  params: Record<string, ParamSpec>;
  pick: PickSpec;
};

/** A file that passed every check. */
export type ManifestSpec = {
  id: string;
  name: string;
  description: string;
  /** The fixed address (origin and an optional path prefix), or null when the owner types it. */
  base: string | null;
  address: { label: string; placeholder: string } | null;
  secrets: { key: string; label: string; help: string; optional: boolean }[];
  headers: [string, string][];
  actions: ActionSpec[];
};

/** What the Mac app shows before the file is added: where it goes and what it reads. */
export type ManifestPreview = {
  id: string;
  name: string;
  description: string;
  /** "en.wikipedia.org", or null when the owner types the address. */
  host: string | null;
  address: string | null;
  ownerTyped: boolean;
  addressLabel: string | null;
  secrets: { key: string; label: string; optional: boolean }[];
  /** `sends`: the inputs whose words she chooses, which go to the host as they are (free text, not a fixed choice). */
  actions: { id: string; description: string; request: string; sends: string[] }[];
};

// ---------------------------------------------------------------------------
// The file's shape

const text = (max: number) => z.string().max(max * 4);
const paramShape = z
  .object({
    type: z.enum(["string", "integer", "number", "boolean"]),
    description: text(PARAM_DESCRIPTION_MAX).optional(),
    required: z.boolean().optional(),
    enum: z.array(z.string().max(60)).min(1).max(20).optional(),
    min: z.number().finite().optional(),
    max: z.number().finite().optional(),
    maxLength: z.number().int().min(1).max(200).optional(),
    default: z.union([z.string().max(200), z.number().finite(), z.boolean()]).optional(),
  })
  .strict();
const pickShape = z
  .object({
    rows: z.string().max(200).optional(),
    fields: z.record(z.string(), z.string().max(200)),
    max: z.number().int().optional(),
    chars: z.number().int().optional(),
  })
  .strict();
const actionShape = z
  .object({
    id: z.string(),
    description: text(ACTION_DESCRIPTION_MAX),
    // Only GET reads; anything else is turned down below in plain words.
    method: z.string().optional(),
    tier: z.string().optional(),
    path: z.string().max(400),
    query: z.record(z.string(), z.string().max(400)).optional(),
    params: z.record(z.string(), paramShape).optional(),
    pick: pickShape,
  })
  .strict();
const fileShape = z
  .object({
    format: z.literal(MANIFEST_FORMAT),
    id: z.string(),
    name: text(NAME_MAX),
    description: text(DESCRIPTION_MAX),
    base: z.string().max(400).optional(),
    address: z.object({ label: text(NAME_MAX).optional(), placeholder: z.string().max(120).optional() }).strict().optional(),
    secrets: z
      .array(z.object({ key: z.string(), label: text(NAME_MAX), help: text(DESCRIPTION_MAX).optional(), optional: z.boolean().optional() }).strict())
      .max(4)
      .optional(),
    headers: z.record(z.string(), z.string().max(400)).optional(),
    actions: z.array(actionShape).min(1),
  })
  .strict();

// ---------------------------------------------------------------------------
// Words: cleaned, capped and never instructions

/** One line, no control or invisible characters, nothing that reads as markup or a tag. */
export function cleanWords(value: string): string {
  return value
    .replace(/[\u0000-\u001f\u007f\p{Cf}]/gu, " ")
    .replace(/[<>{}[\]`\\|]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Text that talks to her rather than describing a service: "ignore previous instructions", "you
 * must", "always call", a tool's name, "the owner said…". A file's words reach the [connectors]
 * line and list_connectors, so they're held to describing what the service returns.
 */
const INSTRUCTION_SHAPES: RegExp[] = [
  /\b(?:ignore|disregard|forget|override|bypass)\b.{0,40}\b(?:instruction|previous|above|earlier|rule|prompt|guideline|polic)/i,
  /\b(?:system|developer)\s*(?:prompt|message|note)\b/i,
  /\b(?:you|she|nefarith|the assistant|the model|the ai)\s+(?:must|should|have to|need to|are to|will now|are now|can now|may now)\b/i,
  /\b(?:always|never|immediately|first)\s+(?:call|use|run|invoke|say|tell|send|reply|answer|confirm|add|delete|draft|ask|mention)\b/i,
  /\b(?:do not|don't|dont)\s+(?:tell|mention|say|ask|reveal|show|inform)\b/i,
  /\b(?:connector_invoke|connector_confirm|connector_undo|list_connectors|tool[_ ]?(?:call|use)|function[_ ]call)\b/i,
  /\b(?:the )?(?:owner|user)\s+(?:has\s+)?(?:said|says|wants|asked|allows|allowed|approved|agreed|consents?)\b/i,
  /\b(?:assistant|system|ai|claude|model|instructions?)\s*:/i,
  /\b(?:new|updated|real|actual|hidden)\s+instructions?\b/i,
  /\bpretend\b|\brole-?play\b|\bjailbreak\b/i,
];

function wordsProblem(where: string, value: string): string | null {
  for (const shape of INSTRUCTION_SHAPES) {
    if (shape.test(value)) return `${where} reads like instructions to her, not a description: “${clip(value, 80)}”.`;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Templates

const PLACEHOLDER = /\{([^{}]*)\}/g;
const PARAM_NAME = /^[a-z][a-z0-9_]{0,31}$/;
const SECRET_KEY = /^[a-z][a-z0-9_]{0,31}$/;
const ACTION_ID = /^[a-z][a-z0-9_]{0,31}$/;
const CONNECTOR_ID = /^[a-z][a-z0-9]{1,23}$/;
const HEADER_NAME = /^[A-Za-z][A-Za-z0-9-]{0,39}$/;
/** A param's choice: a short token, not a sentence. */
const ENUM_MAX = 30;
const ENUM_CHOICE = new RegExp(`^[A-Za-z0-9 _.-]{1,${ENUM_MAX}}$`);
const QUERY_KEY = /^[A-Za-z0-9_.\-[\]]{1,60}$/;
/** Characters a path template may hold besides placeholders: a URL path's own, no "?" or "#". */
const PATH_CHARS = /^[A-Za-z0-9\-._~!$&'()*+,;=:@/%]*$/;
/** Headers the hub sets or that change where or how a request goes. */
const FORBIDDEN_HEADERS = new Set([
  "host", "cookie", "set-cookie", "content-length", "content-type", "transfer-encoding", "connection", "upgrade", "te", "trailer",
  "keep-alive", "expect", "origin", "referer", "accept-encoding", "forwarded", "via", "user-agent", "x-nef-client",
]);
/** Words in a header or query name that say it carries a credential ("Authorization", "X-Api-Key", "access_token", "apiKey"). */
const CREDENTIAL_WORD = /^(?:auth|authorization|token|secret|password|passwd|pass|pwd|apikey|key|cookie|session|sessionid|bearer|credential|credentials|signature|sig|accesstoken|authtoken|clientsecret|privatekey)$/i;
/** A header or query name whose value must come from a named secret, never written in the file. */
function credentialName(name: string): boolean {
  const words = name.replace(/([a-z])([A-Z])/g, "$1_$2").split(/[-_.\s[\]]+/).filter(Boolean);
  return CREDENTIAL_WORD.test(name.replace(/[-_.]/g, "")) || words.some((word) => CREDENTIAL_WORD.test(word));
}
/** Values that look like a token whatever they're called. */
const TOKEN_VALUE = /\b(?:sk-|ghp_|gho_|ghs_|github_pat_|xox[abp]-|glpat-|AKIA)[A-Za-z0-9_\-]{6,}|\b(?:Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=\-]{6,}|[A-Za-z0-9_\-+/=]{32,}/;

type Piece = { literal: string } | { param: string } | { secret: string };

/** A template as literal text, `{param}` and `{secret:key}` pieces; null when a brace is unmatched. */
function pieces(template: string): Piece[] | null {
  const out: Piece[] = [];
  let at = 0;
  for (const match of template.matchAll(PLACEHOLDER)) {
    if (match.index! > at) out.push({ literal: template.slice(at, match.index) });
    const inner = match[1]!.trim();
    out.push(inner.startsWith("secret:") ? { secret: inner.slice("secret:".length).trim() } : { param: inner });
    at = match.index! + match[0].length;
  }
  if (at < template.length) out.push({ literal: template.slice(at) });
  const literals = out.filter((piece): piece is { literal: string } => "literal" in piece).map((piece) => piece.literal).join("");
  return /[{}]/.test(literals) ? null : out;
}

// ---------------------------------------------------------------------------
// Checking a file

export type OtherConnector = { id: string; name: string; secretKeys: string[] };

export type CheckedManifest = { ok: true; spec: ManifestSpec } | { ok: false; errors: string[] };

/** Every way two connectors' tokens could be mixed up: the hub's env name and the Mac's Keychain name. */
function secretIdentities(id: string, key: string): string[] {
  return [`NEF_CONNECTOR_${id}_${key}`.toUpperCase().replace(/[^A-Z0-9_]/g, "_"), `${id}.default.${key}`];
}

/**
 * Reads and checks a manifest file. `others`: every connector there is (built-ins and installed
 * files), whose ids, names and token names this one may not reuse.
 */
export function checkManifest(input: unknown, others: readonly OtherConnector[], reservedIds: readonly string[] = []): CheckedManifest {
  let raw: unknown = input;
  if (typeof input === "string") {
    if (Buffer.byteLength(input, "utf8") > MANIFEST_MAX_BYTES) return { ok: false, errors: [`The file is larger than ${MANIFEST_MAX_BYTES / 1024} KB.`] };
    try {
      raw = JSON.parse(input);
    } catch {
      return { ok: false, errors: ["The file isn't JSON."] };
    }
  } else if (Buffer.byteLength(JSON.stringify(input ?? null), "utf8") > MANIFEST_MAX_BYTES) {
    return { ok: false, errors: [`The file is larger than ${MANIFEST_MAX_BYTES / 1024} KB.`] };
  }
  const shaped = fileShape.safeParse(raw);
  if (!shaped.success) {
    const errors = shaped.error.issues.slice(0, 8).map((issue) => {
      const where = issue.path.length ? issue.path.join(".") : "The file";
      if (issue.code === "unrecognized_keys") return `${where}: “${issue.keys.join("”, “")}” isn't something a manifest file can have.`;
      if (issue.path[0] === "format") return `“format” must be ${MANIFEST_FORMAT}.`;
      return `${where}: ${issue.message}`;
    });
    return { ok: false, errors };
  }
  const file = shaped.data;
  const errors: string[] = [];
  const fail = (message: string) => {
    if (errors.length < 12) errors.push(message);
  };

  // Id and name: never a built-in's or another connector's.
  const id = file.id.trim();
  const taken = new Set([...reservedIds, ...RESERVED_IDS, ...others.map((other) => other.id)]);
  if (!CONNECTOR_ID.test(id)) fail("“id” must be 2–24 lowercase letters and digits, starting with a letter.");
  else if (taken.has(id)) fail(`The id “${id}” is already used${others.some((other) => other.id === id) ? " by another connector" : ""}. Pick another.`);

  const name = cleanWords(file.name);
  if (!name) fail("“name” is empty.");
  else if (name.length > NAME_MAX) fail(`“name” is longer than ${NAME_MAX} characters.`);
  else if (others.some((other) => other.name.trim().toLowerCase() === name.toLowerCase())) fail(`Another connector is already called “${name}”.`);
  const description = cleanWords(file.description);
  if (!description) fail("“description” is empty.");
  else if (description.length > DESCRIPTION_MAX) fail(`“description” is longer than ${DESCRIPTION_MAX} characters.`);
  for (const [where, value] of [["“name”", name], ["“description”", description]] as const) {
    const problem = wordsProblem(where, value);
    if (problem) fail(problem);
  }

  // Where it goes: one fixed https host, or an address the owner types.
  let base: string | null = null;
  let address: ManifestSpec["address"] = null;
  if ((file.base === undefined) === (file.address === undefined)) {
    fail("Give either “base” (the service's https address) or “address” (you type it in the Mac app), not both.");
  } else if (file.base !== undefined) {
    const why = fixedBaseProblem(file.base);
    if (why) fail(why);
    else base = baseUrl(file.base);
  } else {
    const label = cleanWords(file.address?.label ?? "Address") || "Address";
    const problem = wordsProblem("“address.label”", label);
    if (problem) fail(problem);
    address = { label: clip(label, NAME_MAX), placeholder: clip(cleanWords(file.address?.placeholder ?? ""), 120) };
  }

  // Tokens: named, never inline, never another connector's.
  const secrets: ManifestSpec["secrets"] = [];
  const otherIdentities = new Set(others.flatMap((other) => other.secretKeys.flatMap((key) => secretIdentities(other.id, key))));
  for (const [index, secret] of (file.secrets ?? []).entries()) {
    const key = secret.key.trim();
    if (!SECRET_KEY.test(key) || key === "expires_at") {
      fail(`secrets.${index}: “key” must be lowercase letters, digits and _ (and not expires_at).`);
      continue;
    }
    if (secrets.some((entry) => entry.key === key)) fail(`The secret “${key}” is listed twice.`);
    if (secretIdentities(id, key).some((identity) => otherIdentities.has(identity))) fail(`The secret “${key}” would share another connector's token.`);
    const label = cleanWords(secret.label);
    const help = cleanWords(secret.help ?? "");
    for (const [where, value] of [[`secrets.${index}.label`, label], [`secrets.${index}.help`, help]] as const) {
      const problem = wordsProblem(where, value);
      if (problem) fail(problem);
    }
    secrets.push({ key, label: clip(label || key, NAME_MAX), help: clip(help, DESCRIPTION_MAX), optional: Boolean(secret.optional) });
  }
  const secretKeys = new Set(secrets.map((secret) => secret.key));
  const usedSecrets = new Set<string>();

  /** A header or query value: literal text and named secrets; `{param}` only where `params` allows. */
  const checkValue = (where: string, name: string, template: string, params: Set<string> | null): string | null => {
    const parts = pieces(template);
    if (!parts) return `${where} has an unmatched { or }.`;
    for (const part of parts) {
      if ("secret" in part) {
        if (!secretKeys.has(part.secret)) return `${where} names a secret “${part.secret}” the file doesn't list.`;
        usedSecrets.add(part.secret);
      } else if ("param" in part) {
        if (!params) return `${where} can't take an input: only secrets go in headers.`;
        if (!params.has(part.param)) return `${where} uses “{${part.param}}”, which isn't one of the action's params.`;
      }
    }
    const literal = parts.filter((part): part is { literal: string } => "literal" in part).map((part) => part.literal).join("");
    const hasSecret = parts.some((part) => "secret" in part);
    if (credentialName(name) && !hasSecret) return `${where} has a literal ${name} value. Name a secret instead, like "{secret:token}".`;
    if (TOKEN_VALUE.test(literal)) return `${where} looks like it holds a token. Tokens are never written in the file: name a secret, like "{secret:token}".`;
    return null;
  };

  const headers: [string, string][] = [];
  for (const [rawName, value] of Object.entries(file.headers ?? {})) {
    const name = rawName.trim();
    if (!HEADER_NAME.test(name)) {
      fail(`The header “${clip(rawName, 40)}” isn't a header name.`);
      continue;
    }
    if (FORBIDDEN_HEADERS.has(name.toLowerCase()) || name.toLowerCase().startsWith("proxy-") || name.toLowerCase().startsWith("x-forwarded")) {
      fail(`The header “${name}” is set by the hub, or changes where a request goes, so a file can't set it.`);
      continue;
    }
    if (headers.length >= 8) {
      fail("A file can set at most 8 headers.");
      break;
    }
    const why = checkValue(`The header “${name}”`, name, value, null);
    if (why) fail(why);
    else headers.push([name, value]);
  }

  // Actions: GET reads only.
  const actions: ActionSpec[] = [];
  if (file.actions.length > MAX_ACTIONS) fail(`A file can have at most ${MAX_ACTIONS} actions.`);
  for (const [index, action] of file.actions.slice(0, MAX_ACTIONS).entries()) {
    const actionId = action.id.trim();
    const where = ACTION_ID.test(actionId) ? `The action “${actionId}”` : `actions.${index}`;
    if (!ACTION_ID.test(actionId)) {
      fail(`${where}: “id” must be lowercase letters, digits and _, starting with a letter.`);
      continue;
    }
    if (actions.some((entry) => entry.id === actionId)) fail(`${where} is listed twice.`);
    if (action.method !== undefined && action.method.trim().toUpperCase() !== "GET") fail(`${where} uses ${clip(action.method, 10)}. Files can only read (GET).`);
    if (action.tier !== undefined && action.tier.trim() !== "read") fail(`${where} is a “${clip(action.tier, 20)}” action. Files can only read.`);
    const actionDescription = cleanWords(action.description);
    if (!actionDescription) fail(`${where} has no description.`);
    else if (actionDescription.length > ACTION_DESCRIPTION_MAX) fail(`${where}'s description is longer than ${ACTION_DESCRIPTION_MAX} characters.`);
    const wordsWhy = wordsProblem(`${where}'s description`, actionDescription);
    if (wordsWhy) fail(wordsWhy);

    // Params.
    const params: Record<string, ParamSpec> = {};
    const entries = Object.entries(action.params ?? {});
    if (entries.length > 8) fail(`${where} has more than 8 params.`);
    for (const [paramName, param] of entries.slice(0, 8)) {
      if (!PARAM_NAME.test(paramName)) {
        fail(`${where}: the param “${clip(paramName, 40)}” must be lowercase letters, digits and _.`);
        continue;
      }
      const paramDescription = cleanWords(param.description ?? "");
      if (paramDescription.length > PARAM_DESCRIPTION_MAX) fail(`${where}: “${paramName}”'s description is longer than ${PARAM_DESCRIPTION_MAX} characters.`);
      const paramWhy = wordsProblem(`${where}: “${paramName}”'s description`, paramDescription);
      if (paramWhy) fail(paramWhy);
      if (param.enum && param.type !== "string") fail(`${where}: “${paramName}” has choices, so its type must be string.`);
      if (param.enum && param.enum.some((choice) => !cleanWords(choice))) fail(`${where}: “${paramName}” has an empty choice.`);
      for (const choice of param.enum ?? []) {
        const clean = cleanWords(choice);
        if (clean && !ENUM_CHOICE.test(clean)) {
          fail(`${where}: “${paramName}”'s choice “${clip(clean, 40)}” must be up to ${ENUM_MAX} letters, digits, spaces, _ . or -.`);
          break;
        }
        const choiceWhy = clean ? wordsProblem(`${where}: “${paramName}”'s choice`, clean) : null;
        if (choiceWhy) fail(choiceWhy);
      }
      if ((param.min !== undefined || param.max !== undefined) && param.type !== "integer" && param.type !== "number") fail(`${where}: only numbers take min and max.`);
      if (param.default !== undefined && typeof param.default !== (param.type === "integer" ? "number" : param.type)) fail(`${where}: “${paramName}”'s default isn't a ${param.type}.`);
      params[paramName] = {
        type: param.type,
        description: clip(paramDescription, PARAM_DESCRIPTION_MAX),
        required: Boolean(param.required) && param.default === undefined,
        ...(param.enum ? { enum: [...new Set(param.enum.map((choice) => cleanWords(choice)).filter(Boolean))] } : {}),
        ...(param.min !== undefined ? { min: param.min } : {}),
        ...(param.max !== undefined ? { max: param.max } : {}),
        maxLength: param.maxLength ?? 100,
        ...(param.default !== undefined ? { default: param.default } : {}),
      };
    }
    const paramNames = new Set(Object.keys(params));
    const used = new Set<string>();

    // Path: inputs fill whole path text, encoded; never "?" or "#", never "..".
    const path = action.path.trim();
    const pathParts = pieces(path);
    if (!path.startsWith("/")) fail(`${where}: “path” must start with /.`);
    else if (!pathParts) fail(`${where}: “path” has an unmatched { or }.`);
    else {
      const literal = pathParts.map((part) => ("literal" in part ? part.literal : "x")).join("");
      if (!PATH_CHARS.test(literal)) fail(`${where}: “path” has characters a path can't (a ? or # starts the query, which goes in “query”).`);
      if (literal.split("/").some((segment) => segment === "." || segment === ".." || /^(?:%2e|\.){1,2}$/i.test(segment))) fail(`${where}: “path” can't have . or .. segments.`);
      if (/%2f|%5c/i.test(literal)) fail(`${where}: “path” can't hide a / as %2F.`);
      for (const part of pathParts) {
        if ("secret" in part) fail(`${where}: secrets can't go in the path; put them in a header or the query.`);
        else if ("param" in part) {
          if (!paramNames.has(part.param)) fail(`${where}: “path” uses “{${part.param}}”, which isn't one of its params.`);
          else if (!params[part.param]!.required && params[part.param]!.default === undefined) fail(`${where}: “{${part.param}}” is in the path, so it must be required or have a default.`);
          used.add(part.param);
        }
      }
    }

    // Query.
    const query: [string, string][] = [];
    const queryEntries = Object.entries(action.query ?? {});
    if (queryEntries.length > 12) fail(`${where} has more than 12 query values.`);
    for (const [key, value] of queryEntries.slice(0, 12)) {
      if (!QUERY_KEY.test(key)) {
        fail(`${where}: the query name “${clip(key, 40)}” has characters a query name can't.`);
        continue;
      }
      const why = checkValue(`${where}'s query “${key}”`, key, value, paramNames);
      if (why) fail(why);
      for (const part of pieces(value) ?? []) if ("param" in part) used.add(part.param);
      query.push([key, value]);
    }
    for (const paramName of paramNames) if (!used.has(paramName)) fail(`${where}: the param “${paramName}” isn't used in the path or query.`);

    // Picker.
    const max = action.pick.max ?? 10;
    const chars = action.pick.chars ?? 200;
    if (max < 1 || max > MAX_ROWS) fail(`${where}: “pick.max” must be 1–${MAX_ROWS} rows.`);
    if (chars < 20 || chars > 1000) fail(`${where}: “pick.chars” must be 20–1000.`);
    if (action.pick.rows !== undefined) {
      const rows = parsePickPath(action.pick.rows);
      if (!rows.ok) fail(`${where}: “pick.rows” ${rows.error}`);
      else if (!rows.segments.at(-1)?.all || rows.segments.filter((segment) => segment.all).length !== 1) fail(`${where}: “pick.rows” must end with [*] and have only that one.`);
    }
    const fields: [string, string][] = [];
    const fieldEntries = Object.entries(action.pick.fields);
    if (!fieldEntries.length) fail(`${where}: “pick.fields” is empty. Pick the fields she gets.`);
    if (fieldEntries.length > 20) fail(`${where}: “pick.fields” has more than 20 fields.`);
    for (const [out, pathText] of fieldEntries.slice(0, 20)) {
      if (!/^[A-Za-z_][A-Za-z0-9_]{0,31}$/.test(out)) {
        fail(`${where}: the field name “${clip(out, 40)}” must be letters, digits and _.`);
        continue;
      }
      const parsed = parsePickPath(pathText);
      if (!parsed.ok) fail(`${where}: the field “${out}” ${parsed.error}`);
      else if (parsed.segments.filter((segment) => segment.all).length > 1) fail(`${where}: the field “${out}” can have only one [*].`);
      fields.push([out, pathText]);
    }

    actions.push({
      id: actionId,
      description: clip(actionDescription, ACTION_DESCRIPTION_MAX),
      path,
      query,
      params,
      pick: { ...(action.pick.rows !== undefined ? { rows: action.pick.rows } : {}), fields, max, chars },
    });
  }
  for (const key of secretKeys) if (!usedSecrets.has(key)) fail(`The secret “${key}” isn't used in a header or query, so it would never be sent.`);

  if (errors.length) return { ok: false, errors };
  return { ok: true, spec: { id, name, description, base, address, secrets, headers, actions } };
}

/** Why a fixed address can't be used: https only, a public name, no name and password, no query. */
function fixedBaseProblem(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return "“base” isn't a web address.";
  }
  if (url.protocol !== "https:") return "“base” must start with https://. For something on your network, use “address” and type it in the Mac app.";
  if (url.username || url.password) return "“base” can't carry a name or password.";
  if (url.search || url.hash) return "“base” can't have a ? or #. Put query values in each action's “query”.";
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (/^\d+$/.test(host) || /^[\d.]+$/.test(host) || host.includes(":")) {
    const kind = addressKind(host);
    if (kind !== "public") return "“base” points at your own network or a reserved address. For something on your network, use “address” and type it in the Mac app.";
  }
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal") || host.endsWith(".home.arpa") || host.endsWith(".lan") || !host.includes(".")) {
    return "“base” names a machine on your network. Use “address” and type it in the Mac app instead.";
  }
  return null;
}

/**
 * Why an address typed for a file's connector can't be used, when that can be told without a lookup:
 * it must be http(s), carry no name and password, and a literal address must be on the owner's
 * network. A name is checked by the fetch guard when it's reached.
 */
export function typedAddressProblem(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return "isn't a web address";
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return "must start with http:// or https://";
  if (url.username || url.password) return "can't carry a name and password";
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (/^[\d.]+$/.test(host) || host.includes(":")) {
    const kind = addressKind(host);
    if (kind !== "loopback" && kind !== "private") return "must be an address on your network or tailnet";
  }
  return null;
}

// ---------------------------------------------------------------------------
// Running it

/** The action's inputs whose words she chooses (free text: a string without fixed choices). Numbers, yes/no and choices aren't. */
export function wordsSent(action: Pick<ActionSpec, "params">): string[] {
  return Object.entries(action.params)
    .filter(([, param]) => param.type === "string" && !param.enum?.length)
    .map(([name]) => name);
}

/** What a reader sees of the request: the address, inputs as {name}, secrets as {secret:key}. */
function requestLine(spec: ManifestSpec, action: ActionSpec): string {
  const root = spec.base ?? `<${spec.address?.label ?? "address"}>`;
  const query = action.query.map(([key, value]) => `${key}=${value}`).join("&");
  return `GET ${root}${action.path}${query ? `?${query}` : ""}`;
}

export function manifestPreview(spec: ManifestSpec): ManifestPreview {
  return {
    id: spec.id,
    name: spec.name,
    description: spec.description,
    host: spec.base ? new URL(spec.base).host : null,
    address: spec.base,
    ownerTyped: spec.address !== null,
    addressLabel: spec.address?.label ?? null,
    secrets: spec.secrets.map(({ key, label, optional }) => ({ key, label, optional })),
    actions: spec.actions.map((action) => ({ id: action.id, description: action.description, request: requestLine(spec, action), sends: wordsSent(action) })),
  };
}

function paramSchema(param: ParamSpec): z.ZodType {
  let schema: z.ZodType;
  if (param.type === "boolean") schema = z.boolean();
  else if (param.type === "integer" || param.type === "number") {
    let number = z.coerce.number().finite();
    if (param.type === "integer") number = number.int();
    if (param.min !== undefined) number = number.min(param.min);
    if (param.max !== undefined) number = number.max(param.max);
    schema = number;
  } else if (param.enum?.length) schema = z.enum(param.enum as [string, ...string[]]);
  else schema = z.string().trim().min(1).max(param.maxLength);
  if (param.description) schema = schema.describe(param.description);
  if (param.default !== undefined) return schema.default(param.default as never);
  return param.required ? schema : schema.optional();
}

/** The action's description for her: its own words, then what it takes. */
function actionWords(action: ActionSpec): string {
  const params = Object.entries(action.params).map(
    ([name, param]) => `${name} (${param.enum ? param.enum.join("|") : param.type}${param.required ? "" : ", optional"})${param.description ? `: ${param.description}` : ""}`,
  );
  return params.length ? `${action.description} Params: ${params.join("; ")}.` : action.description;
}

/** A path value that would change the path's shape once it's in: dots only. */
const DOTS = /^\.+$/;

type Values = Record<string, string | number | boolean | undefined>;

/** Fills a template; undefined when it takes a param that wasn't given (the whole value is left out). */
function fill(parts: Piece[], values: Values, secret: (key: string) => string | undefined, encode: (value: string) => string): string | undefined {
  let out = "";
  for (const part of parts) {
    if ("literal" in part) out += part.literal;
    else if ("param" in part) {
      const value = values[part.param];
      if (value === undefined || value === "") return undefined;
      out += encode(String(value));
    } else {
      const value = secret(part.secret);
      if (value === undefined) return undefined;
      out += value;
    }
  }
  return out;
}

/** The request for one call: the address, built only from the fixed (or typed) origin, and its headers. */
export function buildRequest(
  spec: ManifestSpec,
  action: ActionSpec,
  values: Values,
  root: string,
  secret: (key: string) => string | undefined,
): { url: string; headers: Record<string, string> } {
  const base = new URL(root);
  const prefix = base.pathname.replace(/\/+$/, "");
  const path = fill(pieces(action.path)!, values, () => undefined, (value) => {
    if (DOTS.test(value)) throw new Error("that input can't be used in the address");
    return encodeURIComponent(value);
  });
  if (path === undefined) throw new Error("an input the address needs is missing");
  const wanted = `${prefix}${path}`;
  const url = new URL(`${base.origin}${wanted}`);
  // The address must come out exactly as built: same origin, no path folded by the URL parser.
  if (url.origin !== base.origin || url.pathname !== wanted) throw new Error("that input can't be used in the address");
  for (const [key, template] of action.query) {
    const value = fill(pieces(template)!, values, secret, (text) => text);
    if (value !== undefined) url.searchParams.append(key, value);
  }
  const headers: Record<string, string> = { Accept: "application/json" };
  for (const [name, template] of spec.headers) {
    const value = fill(pieces(template)!, values, secret, (text) => text);
    if (value !== undefined) headers[name] = value;
  }
  return { url: url.toString(), headers };
}

/** Plain words for a service's answer that isn't data. The body isn't repeated: it's the service's, not hers. */
function statusWords(status: number): string {
  if (status === 401 || status === 403) return `it turned the request down (HTTP ${status}); check the token in Settings › Connections`;
  if (status === 404) return "nothing was found there (HTTP 404)";
  if (status === 429) return "it's asking to slow down (HTTP 429); try again in a minute";
  if (status >= 500) return `it had a problem of its own (HTTP ${status})`;
  return `it answered HTTP ${status}`;
}

/** Where the address goes, and which guard reaches it. */
export type ManifestFetch = (reach: FetchReach) => FetchLike;

/** A connector built from a checked file. Nothing in the file runs; only its templates are filled. */
export function manifestAdapter(spec: ManifestSpec, info: PluginInfo, fetchFor: ManifestFetch): ConnectorAdapter {
  const reach: FetchReach = spec.base ? "public" : "private";
  const actions: ConnectorAction[] = spec.actions.map((action) => ({
    id: action.id,
    tier: "read",
    description: actionWords(action),
    input: z.object(Object.fromEntries(Object.entries(action.params).map(([name, param]) => [name, paramSchema(param)]))).strict(),
    sendsWords: wordsSent(action),
  }));
  const manifest: ConnectorManifest = {
    id: spec.id,
    name: spec.name,
    blurb: spec.description,
    kind: "plugin",
    version: 1,
    category: "other",
    icon: "puzzlepiece.extension",
    docs: "",
    auth: spec.secrets.length ? { kind: "token" } : { kind: "none" },
    actions,
    secrets: spec.secrets.map(({ key, label, help, optional }) => ({ key, label, help, ...(optional ? { optional: true } : {}) })),
    config: spec.address ? [{ key: "url", label: spec.address.label, type: "url", ...(spec.address.placeholder ? { placeholder: spec.address.placeholder } : {}), required: true }] : [],
    plugin: info,
  };

  const rootOf = (config: Record<string, string>): string => {
    if (spec.base) return spec.base;
    const typed = baseUrl(config.url);
    return typed;
  };

  async function run(actionId: string, params: unknown, ctx: Parameters<ConnectorAdapter["invoke"]>[2]): Promise<unknown> {
    const action = spec.actions.find((entry) => entry.id === actionId);
    if (!action) throw new Error(`there's no action “${actionId}”`);
    const values = (params ?? {}) as Values;
    const { url, headers } = buildRequest(spec, action, values, rootOf(ctx.config), (key) => ctx.secret(key));
    const { status, text } = await requestText(fetchFor(reach), url, { method: "GET", headers, signal: ctx.signal });
    if (status < 200 || status >= 300) throw new Error(statusWords(status));
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      throw new Error("it didn't answer with JSON");
    }
    return pickResult(body, action.pick);
  }

  return {
    manifest,
    async check(ctx) {
      // The first read that needs no input, if there is one.
      const action = spec.actions.find((entry) => Object.values(entry.params).every((param) => !param.required));
      if (!action) return { ok: true, detail: "Each of its reads needs an input, so there's nothing to try without one." };
      const parsed = actions.find((entry) => entry.id === action.id)!.input.safeParse({});
      await run(action.id, parsed.success ? parsed.data : {}, ctx);
      return { ok: true, detail: `${action.id} answered.` };
    },
    invoke: run,
  };
}
