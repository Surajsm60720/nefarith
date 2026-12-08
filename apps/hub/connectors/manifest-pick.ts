import { clip } from "./builtin/http.ts";

/**
 * A manifest's field picker: dotted paths plus [*], a row cap and a string cap. No filters, no
 * expressions. What she gets is only the fields the file names, never the service's whole answer.
 *
 *   { "rows": "pages[*]", "fields": { "title": "title", "tags": "tags[*].name" }, "max": 10, "chars": 200 }
 *
 * With `rows`, the answer is `{ rows: [...], count, more? }`, each row picked from one item; without
 * it, one object picked from the whole answer. A field that isn't there is left out.
 */

export type PickSpec = { rows?: string; fields: [string, string][]; max: number; chars: number };

/** About the most a picked answer may come to; past it the read fails plainly. */
export const PICK_BUDGET = 64 * 1024;
/** How many lists inside lists a picked value may be. */
export const PICK_DEPTH = 4;

/** A picked answer too big or too deep to hand on, in plain words. */
export class PickTooLarge extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PickTooLarge";
  }
}

/** What's left of the budget for one answer: every value picked is counted as it goes in. */
type Budget = { left: number };

function spend(budget: Budget, size: number): void {
  budget.left -= size;
  if (budget.left < 0) throw new PickTooLarge(`what it picked came to more than ${PICK_BUDGET / 1024} KB, too much to read; the file should pick fewer rows or fields`);
}

/** One step: a key (or an array index), then [*] to take every item. */
export type PickSegment = { key: string; all: boolean };

const SEGMENT = /^([A-Za-z0-9_$@-]*)(\[\*\])?$/;

export function parsePickPath(text: string): { ok: true; segments: PickSegment[] } | { ok: false; error: string } {
  const trimmed = text.trim();
  if (!trimmed) return { ok: false, error: "is empty." };
  const parts = trimmed.split(".");
  if (parts.length > 8) return { ok: false, error: "goes more than 8 steps deep." };
  const segments: PickSegment[] = [];
  for (const [index, part] of parts.entries()) {
    const match = SEGMENT.exec(part);
    // A bare [*] only at the start (the answer itself is a list).
    if (!match || (!match[1] && !(match[2] && index === 0))) return { ok: false, error: `isn't a path like "items[*].name" (at “${clip(part, 30)}”).` };
    segments.push({ key: match[1]!, all: Boolean(match[2]) });
  }
  return { ok: true, segments };
}

const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);

/** One key of an object, or one index of a list; own properties only. */
function step(value: unknown, key: string): unknown {
  if (!key) return value;
  if (Array.isArray(value)) return /^\d+$/.test(key) ? value[Number(key)] : undefined;
  if (isRecord(value) && Object.hasOwn(value, key)) return value[key];
  return undefined;
}

function walk(value: unknown, segments: PickSegment[], at: number, max: number): unknown {
  if (at === segments.length) return value;
  const segment = segments[at]!;
  const next = step(value, segment.key);
  if (next === undefined) return undefined;
  if (!segment.all) return walk(next, segments, at + 1, max);
  if (!Array.isArray(next)) return undefined;
  return next
    .slice(0, max)
    .map((item) => walk(item, segments, at + 1, max))
    .filter((item) => item !== undefined);
}

/** A value as she gets it: text one line and capped, numbers and yes/no as they are, anything bigger as capped JSON text. */
function shape(value: unknown, chars: number, max: number, budget: Budget, depth = 0): unknown {
  if (value === null || typeof value === "boolean") {
    spend(budget, 5);
    return value;
  }
  if (typeof value === "number") {
    spend(budget, 24);
    return value;
  }
  if (typeof value === "string") {
    const text = clip(value, chars);
    spend(budget, text.length + 2);
    return text;
  }
  if (Array.isArray(value)) {
    if (depth >= PICK_DEPTH) throw new PickTooLarge(`its answer has lists more than ${PICK_DEPTH} deep where the file picks, too deep to read`);
    spend(budget, 2);
    return value.slice(0, max).map((item) => shape(item, chars, max, budget, depth + 1));
  }
  if (isRecord(value)) {
    // Only as much JSON as fits in `chars` is kept, so only that much is written out.
    const text = clip(clippedJson(value, chars + 1), chars);
    spend(budget, text.length + 2);
    return text;
  }
  return undefined;
}

/** An object as JSON text, written only until it's past `limit` characters (a big object isn't written out whole). */
function clippedJson(value: unknown, limit: number): string {
  let out = "";
  const write = (item: unknown, depth: number): void => {
    if (out.length > limit) return;
    if (typeof item === "string") out += JSON.stringify(item.slice(0, limit));
    else if (typeof item === "number") out += Number.isFinite(item) ? String(item) : "null";
    else if (item === null || typeof item === "boolean") out += String(item);
    else if (depth > 32) out += "…";
    else if (Array.isArray(item)) {
      out += "[";
      for (let index = 0; index < item.length && out.length <= limit; index++) {
        if (index) out += ",";
        write(item[index], depth + 1);
      }
      out += "]";
    } else if (isRecord(item)) {
      out += "{";
      let first = true;
      for (const key in item) {
        if (out.length > limit) break;
        if (!Object.hasOwn(item, key)) continue;
        out += `${first ? "" : ","}${JSON.stringify(key)}:`;
        first = false;
        write(item[key], depth + 1);
      }
      out += "}";
    } else out += "null";
  };
  write(value, 0);
  return out;
}

function pickFields(item: unknown, pick: PickSpec, budget: Budget): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [name, path] of pick.fields) {
    const parsed = parsePickPath(path);
    if (!parsed.ok) continue;
    const value = shape(walk(item, parsed.segments, 0, pick.max), pick.chars, pick.max, budget);
    if (value !== undefined) {
      spend(budget, name.length + 4);
      out[name] = value;
    }
  }
  return out;
}

/** The picked answer. Throws PickTooLarge, in plain words, past PICK_BUDGET or PICK_DEPTH. */
export function pickResult(body: unknown, pick: PickSpec, budgetBytes = PICK_BUDGET): unknown {
  const budget: Budget = { left: budgetBytes };
  if (pick.rows === undefined) return pickFields(body, pick, budget);
  const parsed = parsePickPath(pick.rows);
  if (!parsed.ok) return { rows: [], count: 0 };
  // Every item up to the last [*], then the list itself.
  const listPath = parsed.segments.map((segment, index) => (index === parsed.segments.length - 1 ? { key: segment.key, all: false } : segment));
  const list = walk(body, listPath, 0, pick.max);
  const items = Array.isArray(list) ? list : [];
  const rows = items.slice(0, pick.max).map((item) => pickFields(item, pick, budget));
  return { rows, count: items.length, ...(items.length > pick.max ? { more: items.length - pick.max } : {}) };
}
