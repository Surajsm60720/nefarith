import type { AgentId } from "./agents.ts";

/**
 * The cast's names. Each companion has a full name (what the app shows) and a
 * short name (what the owner calls her day to day). The short names below are
 * the defaults; the owner may pick their own in Settings › Shortcuts or by
 * asking ("call Capella Elle from now on"), kept as a `name.<id>` memory like
 * "Calls Capella “Elle”". The Mac app mirrors these in `Companion.swift`.
 */
export const FULL_NAMES: Readonly<Record<AgentId, string>> = {
  nef: "Nefarith",
  yuri: "Yuri",
  capella: "Capella",
  amethyst: "Amethyst",
  sonora: "Sonora",
};

export const DEFAULT_SHORT_NAMES: Readonly<Record<AgentId, string>> = {
  nef: "Nef",
  yuri: "Yuri",
  capella: "Ellie",
  amethyst: "Amy",
  sonora: "Sunny",
};

const IDS = Object.keys(FULL_NAMES) as AgentId[];

/** One of the owner's own short names, from a `name.<id>` memory. */
export type ShortName = { name: string; id: AgentId };

/** Longest a short name may be: a word or two, not a sentence. */
export const SHORT_NAME_MAX = 24;

/**
 * Where the owner's names come from. The hub points this at its memories
 * (app.ts); until then there are none and the defaults hold. Read on every
 * call, so a name saved in Settings or by asking counts from the next message.
 */
let source: () => readonly ShortName[] = () => [];
export function useShortNames(next: () => readonly ShortName[]): void {
  source = next;
}

/** The owner's own short names, newest last. */
export function customShortNames(): readonly ShortName[] {
  try {
    return source();
  } catch {
    return [];
  }
}

/** What the owner calls her now: their own short name, or the default. */
export function shortNameOf(id: AgentId, names: readonly ShortName[] = customShortNames()): string {
  return names.findLast((entry) => entry.id === id)?.name ?? DEFAULT_SHORT_NAMES[id];
}

/** The memory text for a short name: "Calls Capella “Elle”". */
export function shortNameMemory(id: AgentId, name: string): string {
  return `Calls ${FULL_NAMES[id]} “${name}”`;
}

/** The text inside the first pair of quotes (“…”, "…", 「…」), trimmed of spaces and punctuation. */
export function quotedText(content: string): string | null {
  for (const [open, close] of [["“", "”"], ['"', '"'], ["「", "」"]] as const) {
    const start = content.indexOf(open);
    if (start < 0) continue;
    const end = content.indexOf(close, start + 1);
    if (end < 0) continue;
    const inner = trimEnds(content.slice(start + 1, end));
    if (inner) return inner;
  }
  return null;
}

const trimEnds = (text: string) => text.replace(/^[\s\p{P}]+|[\s\p{P}]+$/gu, "");

/**
 * The short name inside a `name.<id>` memory: "Calls Capella “Elle”" → "Elle".
 * Only a quoted name counts; memory-store rewrites every saved one to this
 * shape. The same rule as `WakeMatcher.shortName(fromMemory:)` in the Mac app.
 */
export function shortNameFromMemory(content: string): string | null {
  const name = quotedText(content);
  return name && shortNameShape(name) ? tidyName(name) : null;
}

/** Spaces collapsed, compatibility forms folded: what's kept as the name. */
export const tidyName = (name: string) => trimEnds(name.normalize("NFKC")).replace(/\s+/g, " ");

/** Lowercase, accents gone ("Zoë" → "zoe"), for comparing names. Japanese keeps its marks. */
export const foldName = (name: string) =>
  tidyName(name).normalize("NFD").replace(/[\u0300-\u036f]/g, "").normalize("NFC").toLowerCase();

/** A name, not a sentence: one to three words, letters first, at least two letters, at most SHORT_NAME_MAX characters. */
export function shortNameShape(raw: string): boolean {
  const name = tidyName(raw);
  if (!name || [...name].length > SHORT_NAME_MAX || name.split(" ").length > 3) return false;
  if ((name.match(/\p{L}/gu) ?? []).length < 2) return false;
  return /^[\p{L}][\p{L}\p{M}\p{N}' -]*$/u.test(name);
}

/** The owner's names from their active `name.<id>` memories; unknown companions are skipped. */
export function shortNamesFrom(memories: readonly { key: string | null; content: string }[]): ShortName[] {
  const out: ShortName[] = [];
  for (const memory of memories) {
    const id = /^name\.([a-z]+)$/.exec(memory.key ?? "")?.[1] as AgentId | undefined;
    if (!id || !IDS.includes(id)) continue;
    const name = shortNameFromMemory(memory.content);
    if (name) out.push({ name, id });
  }
  return out;
}

/**
 * For the companions' prompts: the names the owner uses that aren't the
 * defaults their notes were written with, one line, or "" when nothing
 * changed. "The owner calls Capella “Elle” now (your notes say Ellie)."
 */
export function renamedLine(names: readonly ShortName[] = customShortNames()): string {
  const changed = IDS.flatMap((id) => {
    const name = shortNameOf(id, names);
    return name === DEFAULT_SHORT_NAMES[id] ? [] : [`${FULL_NAMES[id]} “${name}” (the notes above say ${DEFAULT_SHORT_NAMES[id]})`];
  });
  if (!changed.length) return "";
  return `The owner's own short names for the cast: ${changed.join(", ")}. Use those, the way they do; the full names still work too.`;
}
