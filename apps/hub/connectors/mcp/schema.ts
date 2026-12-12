import { z } from "zod";

/**
 * An MCP tool's input schema, made small enough to describe and safe enough to check (docs/apps/mcp.md).
 * Servers send any JSON Schema; she gets a short shape in the tool's description (`paramsShape`), and her
 * params are checked against a zod schema built from the simplified copy before anything reaches the server.
 *
 * What's kept: type, properties, required, items, enum, const, anyOf/oneOf, allOf (merged), minimum/maximum,
 * min/max length and items, default, and a short description. What goes: $ref (and $defs), formats, patterns,
 * conditionals, and anything past a few levels deep: it becomes "any value" rather than a guess.
 *
 * When the copy had to leave something out that could turn valid input away (a long enum or union, more
 * properties than are kept, a top-level union, extra keys the server allows), it's marked `loose`: her params
 * are then only checked to be an object, and the server checks the rest. The gateway's outside-data guard
 * walks every value she gives either way. Otherwise the top level is strict: a key the tool doesn't take is
 * turned away before it reaches the server.
 */

export type JsonSchema = {
  type?: string | string[];
  description?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  enum?: unknown[];
  const?: unknown;
  anyOf?: JsonSchema[];
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  minItems?: number;
  maxItems?: number;
  default?: unknown;
  additionalProperties?: boolean | JsonSchema;
  /** Top level only: the copy left out something that could turn valid input away (see above). */
  loose?: boolean;
};

const MAX_DEPTH = 4;
const MAX_PROPERTIES = 40;
const MAX_ENUM = 200;
const MAX_UNION = 24;
const DESCRIPTION_MAX = 120;
const TYPES = new Set(["string", "number", "integer", "boolean", "object", "array", "null"]);

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const count = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0;

/** A plain line: no control characters, capped. */
export function shortText(value: unknown, max = DESCRIPTION_MAX): string {
  if (typeof value !== "string") return "";
  const line = value.replace(/[\u0000-\u001f\u007f\p{Cf}]+/gu, " ").replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

type Lost = { lossy: boolean };

/** allOf merged into one schema: properties and required joined, the first type and description kept. */
function mergeAllOf(raw: Record<string, unknown>, lost: Lost): Record<string, unknown> {
  if (!Array.isArray(raw.allOf)) return raw;
  const { allOf, ...rest } = raw;
  let out: Record<string, unknown> = { ...rest };
  for (const part of (allOf as unknown[]).slice(0, 8)) {
    if (!isRecord(part)) continue;
    const merged = mergeAllOf(part, lost);
    const properties = { ...(isRecord(out.properties) ? out.properties : {}), ...(isRecord(merged.properties) ? merged.properties : {}) };
    const required = [...(Array.isArray(out.required) ? out.required : []), ...(Array.isArray(merged.required) ? merged.required : [])];
    out = { ...merged, ...out, properties, required };
    if (merged.additionalProperties !== undefined && merged.additionalProperties !== false) lost.lossy = true;
  }
  if ((allOf as unknown[]).length > 8) lost.lossy = true;
  if (!Object.keys(out.properties as object).length) delete out.properties;
  if (!(out.required as unknown[]).length) delete out.required;
  return out;
}

/**
 * A top-level anyOf/oneOf of objects: one object with every option's properties, required only where every
 * option requires it. Marked loose: which combination is valid is the server's to check.
 */
function mergeRootUnion(raw: Record<string, unknown>, lost: Lost): Record<string, unknown> {
  const union = Array.isArray(raw.anyOf) ? raw.anyOf : Array.isArray(raw.oneOf) ? raw.oneOf : null;
  if (!union || isRecord(raw.properties)) return raw;
  const options = union.filter(isRecord).map((option) => mergeAllOf(option, lost));
  if (!options.length) return raw;
  lost.lossy = true;
  const properties: Record<string, unknown> = {};
  for (const option of options) if (isRecord(option.properties)) Object.assign(properties, option.properties);
  const required = options
    .map((option) => (Array.isArray(option.required) ? option.required : []))
    .reduce<unknown[]>((all, next, index) => (index === 0 ? next : all.filter((key) => next.includes(key))), []);
  const { anyOf: _a, oneOf: _o, ...rest } = raw;
  return { ...rest, type: "object", properties, ...(required.length ? { required } : {}) };
}

function simplifyAt(given: unknown, depth: number, lost: Lost): JsonSchema {
  if (!isRecord(given) || depth > MAX_DEPTH) return {};
  const raw = mergeAllOf(given, lost);
  const out: JsonSchema = {};
  const description = shortText(raw.description);
  if (description) out.description = description;
  if (Array.isArray(raw.enum)) {
    const values = raw.enum.filter((value) => value === null || ["string", "number", "boolean"].includes(typeof value));
    // A list too long to keep whole isn't cut short (that would turn the rest away): it's left to the server.
    if (values.length > MAX_ENUM || values.length < raw.enum.length) lost.lossy = true;
    else if (values.length) out.enum = values;
  }
  if (raw.const !== undefined && (raw.const === null || ["string", "number", "boolean"].includes(typeof raw.const))) out.const = raw.const;
  const union = Array.isArray(raw.anyOf) ? raw.anyOf : Array.isArray(raw.oneOf) ? raw.oneOf : null;
  if (union && !out.enum && out.const === undefined) {
    // A union too long to keep whole is left to the server, never cut short.
    if (union.length > MAX_UNION) lost.lossy = true;
    else {
      const options = union.map((option) => simplifyAt(option, depth + 1, lost));
      // An option that's "anything" makes the whole union anything.
      if (options.length && options.every((option) => Object.keys(option).some((key) => key !== "description"))) out.anyOf = options;
    }
  }
  const types = (Array.isArray(raw.type) ? raw.type : [raw.type]).filter((type): type is string => typeof type === "string" && TYPES.has(type));
  if (types.length === 1) out.type = types[0];
  else if (types.length > 1) out.type = types;
  const has = (type: string) => types.includes(type);
  if (has("object") || (!types.length && isRecord(raw.properties))) {
    if (!types.length) out.type = "object";
    if (isRecord(raw.properties)) {
      const all = Object.entries(raw.properties);
      if (all.length > MAX_PROPERTIES) lost.lossy = true;
      const entries = all.slice(0, MAX_PROPERTIES);
      out.properties = Object.fromEntries(entries.map(([key, value]) => [key, simplifyAt(value, depth + 1, lost)]));
      const keys = new Set(entries.map(([key]) => key));
      const required = Array.isArray(raw.required) ? raw.required.filter((key): key is string => typeof key === "string" && keys.has(key)) : [];
      if (required.length) out.required = required;
    }
    // Strict only when every property was kept: otherwise a key past the cut would be turned away.
    if (raw.additionalProperties === false && !(isRecord(raw.properties) && Object.keys(raw.properties).length > MAX_PROPERTIES)) out.additionalProperties = false;
    if (depth === 0 && raw.additionalProperties !== undefined && raw.additionalProperties !== false) lost.lossy = true;
  }
  if (has("array") || (!types.length && raw.items !== undefined)) {
    if (!types.length) out.type = "array";
    if (raw.items !== undefined && !Array.isArray(raw.items)) out.items = simplifyAt(raw.items, depth + 1, lost);
    if (count(raw.minItems)) out.minItems = raw.minItems;
    if (count(raw.maxItems)) out.maxItems = raw.maxItems;
  }
  if (has("number") || has("integer")) {
    if (finite(raw.minimum)) out.minimum = raw.minimum;
    if (finite(raw.maximum)) out.maximum = raw.maximum;
  }
  if (has("string")) {
    if (count(raw.minLength)) out.minLength = raw.minLength;
    if (count(raw.maxLength)) out.maxLength = raw.maxLength;
  }
  if (raw.default !== undefined && (raw.default === null || ["string", "number", "boolean"].includes(typeof raw.default))) out.default = raw.default;
  return out;
}

/** The input schema as kept and described: always an object schema at the top. */
export function simplifySchema(raw: unknown): JsonSchema {
  const lost: Lost = { lossy: false };
  const root = isRecord(raw) ? mergeRootUnion(mergeAllOf(raw, lost), lost) : raw;
  const simple = simplifyAt(root, 0, lost);
  // Anything at the top that isn't an object (no schema, "any value"): she may give any object.
  if (simple.type !== "object") return { type: "object", properties: {}, loose: true };
  const { anyOf: _union, ...rest } = simple;
  return { ...rest, properties: simple.properties ?? {}, ...(lost.lossy || _union ? { loose: true } : {}) };
}

/** Any object: the check for a schema the copy couldn't keep whole (`loose`), or one zod can't read. */
const anyObject = () => z.record(z.string(), z.unknown());

/**
 * The zod schema her params are checked against. Strict at the top: a key the tool doesn't list is turned
 * away. A `loose` schema (or one zod can't read) is only checked to be an object; the server checks the rest.
 */
export function inputValidator(schema: JsonSchema): z.ZodType {
  if (schema.loose) return anyObject();
  const { loose: _loose, ...rest } = schema;
  try {
    return z.fromJSONSchema({ ...rest, type: "object", additionalProperties: false } as Parameters<typeof z.fromJSONSchema>[0]);
  } catch {
    return anyObject();
  }
}

function typeText(schema: JsonSchema, depth = 0): string {
  if (Array.isArray(schema.enum)) return schema.enum.slice(0, 8).map((value) => JSON.stringify(value)).join("|");
  if (schema.const !== undefined) return JSON.stringify(schema.const);
  if (schema.anyOf?.length) return schema.anyOf.map((option) => typeText(option, depth + 1)).join("|");
  const type = Array.isArray(schema.type) ? schema.type.join("|") : schema.type;
  if (type === "array") return `[${schema.items ? typeText(schema.items, depth + 1) : "…"}]`;
  if (type === "object" && schema.properties && depth < 2) {
    const required = new Set(schema.required ?? []);
    const keys = Object.entries(schema.properties).slice(0, 8);
    return `{${keys.map(([key, value]) => `${key}${required.has(key) ? "" : "?"}: ${typeText(value, depth + 1)}`).join(", ")}}`;
  }
  return type ?? "any";
}

/** What a tool takes, short: `{"path": string, "head"?: number}`, or `no params`. Capped so a huge schema can't flood her context. */
export function schemaShape(schema: JsonSchema, max = 300): string {
  const required = new Set(schema.required ?? []);
  const keys = Object.entries(schema.properties ?? {});
  if (!keys.length) return "no params";
  const text = `{${keys.map(([key, value]) => `"${key}"${required.has(key) ? "" : "?"}: ${typeText(value, 1)}`).join(", ")}}`;
  return text.length > max ? `${text.slice(0, max - 1)}…}` : text;
}
