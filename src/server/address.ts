import type { AgentId } from "./agents.ts";

/** Every name the owner might use for a companion. */
const NAMES: Record<string, AgentId> = {
  nef: "nef",
  nefarith: "nef",
  yuri: "yuri",
  capella: "capella",
  ellie: "capella",
  amethyst: "amethyst",
  amy: "amethyst",
  sonora: "sonora",
  sunny: "sonora",
};

const NAME = `(${Object.keys(NAMES).join("|")})`;
/** Words that usually follow a name when someone is talking *to* her. */
const ADDRESS_FOLLOW =
  "(?:you|u|can|could|would|will|please|pls|plz|plea\\w*|are|r|come|take|help|what|whats|what's|do|get|hear|listen|wake|i|we|look|check|tell|got|ready|there|any|anything|thoughts|both|y'all|guys|too)\\b";
/** Two or more names in a row: "ellie, amy", "yuri and sunny", "nef & amy". */
const NAME_LIST = `${NAME}(?:\\s*(?:,|&|\\+|and|or|n)\\s*${NAME})+`;
const PATTERNS: RegExp[] = [
  // "summon yuri", "can you get Ellie", "let me talk to Amy", "pass this to sunny"
  new RegExp(
    `\\b(?:summon|call(?:\\s+in)?|get|bring(?:\\s+in)?|switch\\s+to|talk\\s+to|speak\\s+to|pass(?:\\s+(?:it|this))?\\s+to|hand(?:\\s+(?:it|this))?\\s+(?:over\\s+)?to|over\\s+to|i\\s+want|i\\s+need)\\s+(?:in\\s+)?${NAME}\\b(?!')`,
    "gi",
  ),
  // "Sonora, you up??", "amy, please"
  new RegExp(`\\b${NAME}\\s*[,:!]\\s*${ADDRESS_FOLLOW}`, "gi"),
  // A name opening a sentence or clause: "yo capella you…", "…, amy pleaes hear me out"
  new RegExp(`(?:^|[,.!?;:\\n]\\s*)(?:(?:hey|hi|hello|yo|oi|ok|okay|so|and|oh)\\s+)?${NAME}\\b(?!')(?=\\s*(?:[,!?:]|$|\\s+${ADDRESS_FOLLOW}))`, "gi"),
  // "…what do you think, ellie?"
  new RegExp(`,\\s*${NAME}\\s*[!?.~]*\\s*$`, "gi"),
];

/** A list of names being talked to: at a clause start, or followed by a comma or an address word. */
const LIST_PATTERN = new RegExp(
  `(?:^|[,.!?;:\\n]\\s*|\\b(?:hey|hi|hello|yo|oi|ok|okay|so|and|oh)\\s+)(${NAME_LIST})(?=\\s*(?:[,!?:]|$|\\s+${ADDRESS_FOLLOW}))`,
  "gi",
);

/** Talking to the whole cast: "all of you", "you guys", "y'all", "hey everyone", "everyone!". */
const EVERYONE: RegExp[] = [
  /\b(?:all of you|you all|all you(?: guys)?|you guys|y'?all|all five(?: of you)?|the (?:whole )?(?:gang|crew|squad|team))\b/i,
  /\b(?:hey|hi|hello|morning|evening|night|yo|ok|okay|oi|listen)\s+(?:everyone|everybody|all|guys|girls|ladies|team|gang)\b/i,
  /(?:^|[,.!?;:]\s*)(?:everyone|everybody|guys|girls|ladies)\s*[,!?:]/i,
  /,\s*(?:everyone|everybody|guys|girls|ladies)\s*[!?.~]*\s*$/i,
];

export function addressesEveryone(text: string): boolean {
  return EVERYONE.some((pattern) => pattern.test(text));
}

/**
 * Every companion the owner is talking to by name in this message, in the
 * order they were named. Mentions ("Ellie's checklist", "Capella would be good
 * for this") don't count.
 */
export function addressedAgents(text: string): AgentId[] {
  const hits: { index: number; id: AgentId }[] = [];
  const add = (name: string | undefined, index: number) => {
    const id = name ? NAMES[name.toLowerCase()] : undefined;
    if (id) hits.push({ index, id });
  };
  for (const pattern of PATTERNS) {
    pattern.lastIndex = 0;
    for (const match of text.matchAll(pattern)) {
      const name = match[1];
      if (name) add(name, (match.index ?? 0) + match[0].toLowerCase().lastIndexOf(name.toLowerCase()));
    }
  }
  LIST_PATTERN.lastIndex = 0;
  for (const match of text.matchAll(LIST_PATTERN)) {
    const list = match[1] ?? "";
    const start = (match.index ?? 0) + match[0].indexOf(list);
    for (const name of list.matchAll(new RegExp(NAME, "gi"))) add(name[1], start + (name.index ?? 0));
  }
  const order: AgentId[] = [];
  for (const hit of hits.sort((a, b) => a.index - b.index)) if (!order.includes(hit.id)) order.push(hit.id);
  return order;
}

/** The single companion to bring on stage, if it is not the one already there (latest address wins). */
export function addressedAgent(text: string, current: AgentId): AgentId | null {
  const all = addressedAgents(text);
  const last = all.at(-1) ?? null;
  return last && last !== current ? last : null;
}
