import { z } from "zod";

/**
 * Action params as she sends them. Two helpers:
 * - `withAliases`: names she reaches for first ("query" for PromQL) are moved onto the real key
 *   before the schema checks them, so a near miss still runs.
 * - `paramsHint`: when params still don't fit, what the action takes and, when the fix is plain
 *   (one key she shouldn't have sent, one required key missing), the corrected params, so she can
 *   retry in the same turn. A live chat (6 Dec) had her send {"query": …} to Prometheus's query
 *   twice and give up on "wrong name for the field".
 */

/** The schema with alias keys renamed to their real key first (only when the real key isn't there too). */
export function withAliases<T extends z.ZodType>(schema: T, aliases: Record<string, string>) {
  return z.preprocess((raw) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
    const out: Record<string, unknown> = { ...(raw as Record<string, unknown>) };
    for (const [alias, real] of Object.entries(aliases)) {
      if (alias in out && !(real in out)) {
        out[real] = out[alias];
        delete out[alias];
      }
    }
    return out;
  }, schema);
}

/** The object schema under any preprocess (`withAliases`) or transform. */
function innerSchema(schema: z.ZodType): z.ZodType {
  let current: z.ZodType = schema;
  for (let depth = 0; depth < 5 && current instanceof z.ZodPipe; depth += 1) {
    current = (current.in instanceof z.ZodTransform ? current.out : current.in) as z.ZodType;
  }
  return current;
}

type JsonSchema = {
  type?: string | string[];
  enum?: unknown[];
  const?: unknown;
  minimum?: number;
  maximum?: number;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  anyOf?: JsonSchema[];
  items?: JsonSchema;
};

function typeText(schema: JsonSchema): string {
  if (Array.isArray(schema.enum)) return schema.enum.slice(0, 8).map((value) => JSON.stringify(value)).join("|");
  if (schema.const !== undefined) return JSON.stringify(schema.const);
  if (Array.isArray(schema.anyOf)) return schema.anyOf.map(typeText).join("|");
  const type = Array.isArray(schema.type) ? schema.type.join("|") : schema.type;
  if (type === "integer" || type === "number") {
    return schema.minimum !== undefined && schema.maximum !== undefined ? `${schema.minimum}–${schema.maximum}` : "number";
  }
  if (type === "array") return `[${schema.items ? typeText(schema.items) : "…"}]`;
  return type ?? "…";
}

function objectSchema(schema: z.ZodType): JsonSchema | null {
  try {
    const json = z.toJSONSchema(innerSchema(schema), { io: "input", unrepresentable: "any" }) as JsonSchema;
    return json.type === "object" ? json : null;
  } catch {
    return null;
  }
}

/** What the action takes, short: `{"promql": string, "range"?: "15m"|"1h"}`, or `no params`. */
export function paramsShape(schema: z.ZodType): string | null {
  const json = objectSchema(schema);
  if (!json) return null;
  const required = new Set(json.required ?? []);
  const keys = Object.entries(json.properties ?? {});
  if (!keys.length) return "no params";
  return `{${keys.map(([key, value]) => `"${key}"${required.has(key) ? "" : "?"}: ${typeText(value)}`).join(", ")}}`;
}

/** Her params with the one stray key moved onto the one missing required key, when that then fits. */
export function correctedParams(schema: z.ZodType, params: unknown): Record<string, unknown> | null {
  const json = objectSchema(schema);
  if (!json || !params || typeof params !== "object" || Array.isArray(params)) return null;
  const sent = params as Record<string, unknown>;
  const known = new Set(Object.keys(json.properties ?? {}));
  const stray = Object.keys(sent).filter((key) => !known.has(key));
  const missing = (json.required ?? []).filter((key) => !(key in sent));
  if (stray.length !== 1 || missing.length !== 1) return null;
  const { [stray[0]!]: value, ...rest } = sent;
  const fixed = { ...rest, [missing[0]!]: value };
  return innerSchema(schema).safeParse(fixed).success ? fixed : null;
}

/**
 * "It takes {…}; send {…}." for a refusal; empty when the schema can't be described. The corrected
 * params are offered only when `correct` (reads): for a draft or a change, guessing which value goes
 * where isn't hers to be handed, so she gets the shape and decides.
 */
export function paramsHint(schema: z.ZodType, params: unknown, correct = true): string {
  const shape = paramsShape(schema);
  if (!shape) return "";
  const fixed = correct ? correctedParams(schema, params) : null;
  const example = fixed ? JSON.stringify(fixed) : "";
  return `It takes ${shape}${example && example.length <= 240 ? `; send ${example} instead` : ""}.`;
}
