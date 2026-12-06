import type { CastAgent, CastAgentId } from "./cast.ts";

/**
 * What the owner calls each companion ("Elle" for Capella), kept by the hub
 * as `name.<id>` memories: "Calls Capella “Elle”". Every companion has one,
 * her default until the owner picks another. The rules match
 * `checkShortName` in apps/hub/address.ts and `OwnerProfile.problem` in the Mac app.
 */
export const SHORT_NAME_MAX = 24;

/** The memory key for her short name. */
export const shortNameKey = (id: CastAgentId) => `name.${id}`;

/** The memory text: "Calls Capella “Elle”". */
export const shortNameMemory = (agent: Pick<CastAgent, "displayName">, name: string) => `Calls ${agent.displayName} “${name}”`;

/** Her default short name. */
export const defaultNameOf = (agent: CastAgent) => agent.defaultShortName ?? agent.shortName;

/** Spaces collapsed; for comparing, lowercase and without accents ("Zoë" is "zoe"). */
const tidy = (name: string) => name.normalize("NFKC").trim().replace(/\s+/g, " ");
const fold = (name: string) => tidy(name).normalize("NFD").replace(/[̀-ͯ]/g, "").normalize("NFC").toLowerCase();

/** Built-in forms each companion answers to, besides her names (apps/hub/address.ts). */
const BUILT_IN: Record<CastAgentId, string[]> = {
  nef: ["nef", "neff", "nev", "neph", "nefarith", "nepharith", "ネファリス", "ネフ"],
  yuri: ["yuri", "yury", "yuli", "uri", "ユリ", "ゆり"],
  capella: ["capella", "capela", "kapella", "ellie", "elly", "elli", "eli", "カペラ", "エリー"],
  amethyst: ["amethyst", "amy", "amie", "aimee", "aimie", "ami", "アメジスト", "エイミー", "アミー"],
  sonora: ["sonora", "sunny", "sonny", "sony", "ソノラ", "サニー"],
};

/** Greetings and filler (`FILLER` in apps/hub/address.ts): a name made only of these would catch everything. */
const FILLER = new Set([
  "hey", "hay", "hei", "hi", "hiya", "hello", "yo", "oi", "oy", "ok", "okay", "morning", "evening", "afternoon", "night", "good", "there",
  "so", "and", "oh", "um", "uh", "well", "excuse", "me", "ah", "wait",
]);
/** Words that usually follow a name (`ADDRESS_FOLLOW` in apps/hub/address.ts): "Will, you there?" reads as a sentence. */
const FOLLOW = new Set([
  "you", "u", "ya", "can", "could", "would", "will", "please", "pls", "plz", "are", "r", "come", "take", "help", "what", "whats", "what's",
  "where", "do", "did", "get", "hear", "listen", "wake", "i", "i'm", "im", "we", "let's", "lets", "look", "check", "tell", "got", "ready",
  "there", "anything", "thoughts", "both", "y'all", "guys", "too", "over", "here", "quick", "real", "have", "need", "want",
]);

export const SHORT_NAME_WHY = {
  shape: "Use a short name: up to three words, letters first.",
  sentence: (name: string) => `“${name}” would be heard as part of a sentence. Pick another.`,
  taken: (other: string, name: string) => `${other} already goes by ${name}.`,
} as const;

/** What to save for what was typed, or why it can't be hers. Empty means her default. */
export function checkShortName(
  agent: CastAgent,
  typed: string,
  cast: readonly CastAgent[],
): { ok: true; name: string } | { ok: false; why: string } {
  const name = tidy(typed) || defaultNameOf(agent);
  const letters = (name.match(/\p{L}/gu) ?? []).length;
  if ([...name].length > SHORT_NAME_MAX || letters < 2 || name.split(" ").length > 3 || !/^[\p{L}][\p{L}\p{M}\p{N}' -]*$/u.test(name)) {
    return { ok: false, why: SHORT_NAME_WHY.shape };
  }
  const folded = fold(name);
  const words = folded.split(" ");
  if (words.every((word) => FILLER.has(word)) || FOLLOW.has(folded) || /^plea\w*$|^any (?:thoughts|ideas?|news|updates?|questions|tips|suggestions)$|^is that$/.test(folded)) return { ok: false, why: SHORT_NAME_WHY.sentence(name) };
  for (const other of cast) {
    if (other.id === agent.id) continue;
    const taken = [other.displayName, defaultNameOf(other), other.shortName].find((form) => fold(form) === folded);
    if (taken) return { ok: false, why: SHORT_NAME_WHY.taken(other.displayName, taken) };
    if (BUILT_IN[other.id]?.includes(folded)) return { ok: false, why: SHORT_NAME_WHY.taken(other.displayName, name) };
  }
  return { ok: true, name };
}
