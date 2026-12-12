import { z } from "zod";

/**
 * An MCP tool's input schema, made small enough to describe and safe enough to check (docs/apps/mcp.md).
 * Servers send any JSON Schema; she gets a short shape in the tool's description (`paramsShape`), and her
 * params are checked against a zod schema built from the simplified copy before anything reaches the server.
 *
 * What's kept: type, properties, required, items, enum, const, anyOf/oneOf, minimum/maximum, min/max length
 * and items, default, and a short description. What goes: $ref (and $defs), formats, patterns, conditionals,
 * and anything past a few levels deep or a few dozen properties: it becomes "any value" rather than a guess.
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
};

const MAX_DEPTH = 4;
const MAX_PROPERTIES = 40;
const MAX_ENUM = 30;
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

function simplifyAt(raw: unknown, depth: number): JsonSchema {
  if (!isRecord(raw) || depth > MAX_DEPTH) return {};
  const out: JsonSchema = {};
  const description = shortText(raw.description);
  if (description) out.description = description;
  if (Array.isArray(raw.enum)) {
    const values = raw.enum.filter((value) => value === null || ["string", "number", "boolean"].includes(typeof value)).slice(0, MAX_ENUM);
    if (values.length) out.enum = values;
  }
  if (raw.const !== undefined && (raw.const === null || ["string", "number", "boolean"].includes(typeof raw.const))) out.const = raw.const;
  const union = Array.isArray(raw.anyOf) ? raw.anyOf : Array.isArray(raw.oneOf) ? raw.oneOf : null;
  if (union && !out.enum && out.const === undefined) {
    const options = union.slice(0, 8).map((option) => simplifyAt(option, depth + 1));
    // An option that's "anything" makes the whole union anything.
    if (options.length && options.every((option) => Object.keys(option).some((key) => key !== "description"))) out.anyOf = options;
  }
  const types = (Array.isArray(raw.type) ? raw.type : [raw.type]).filter((type): type is string => typeof type === "string" && TYPES.has(type));
  if (types.length === 1) out.type = types[0];
  else if (types.length > 1) out.type = types;
  const has = (type: string) => types.includes(type);
  if (has("object") || (!types.length && isRecord(raw.properties))) {
    if (!types.length) out.type = "object";
    if (isRecord(raw.properties)) {
      const entries = Object.entries(raw.properties).slice(0, MAX_PROPERTIES);
      out.properties = Object.fromEntries(entries.map(([key, value]) => [key, simplifyAt(value, depth + 1)]));
      const keys = new Set(entries.map(([key]) => key));
      const required = Array.isArray(raw.required) ? raw.required.filter((key): key is string => typeof key === "string" && keys.has(key)) : [];
      if (required.length) out.required = required;
    }
    if (raw.additionalProperties === false) out.additionalProperties = false;
  }
  if (has("array") || (!types.length && raw.items !== undefined)) {
    if (!types.length) out.type = "array";
    if (raw.items !== undefined && !Array.isArray(raw.items)) out.items = simplifyAt(raw.items, depth + 1);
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
  const simple = simplifyAt(raw, 0);
  if (simple.type !== "object") return { type: "object", properties: {} };
  return { ...simple, properties: simple.properties ?? {} };
}

/**
 * The zod schema her params are checked against. Unknown keys pass through to the server (many servers
 * accept extras); a schema zod can't read becomes "any object", and the server checks it itself.
 */
export function inputValidator(schema: JsonSchema): z.ZodType {
  try {
    return z.fromJSONSchema({ ...schema, type: "object" } as Parameters<typeof z.fromJSONSchema>[0]);
  } catch {
    return z.record(z.string(), z.unknown());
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
