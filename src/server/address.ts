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
  "(?:you|u|can|could|would|will|please|pls|plz|plea\\w*|are|r|come|take|help|what|do|get|hear|listen|wake|i|we|look|check|tell|got|ready|there)\\b";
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

/**
 * The companion the owner is talking to by name in this message, if it is
 * not the one already on stage. Mentions ("Ellie's checklist", "Capella
 * would be good for this") don't count; the latest direct address wins.
 */
export function addressedAgent(text: string, current: AgentId): AgentId | null {
  let best: { index: number; id: AgentId } | null = null;
  for (const pattern of PATTERNS) {
    pattern.lastIndex = 0;
    for (const match of text.matchAll(pattern)) {
      const name = match[1]?.toLowerCase();
      const id = name ? NAMES[name] : undefined;
      if (!id) continue;
      const index = (match.index ?? 0) + match[0].toLowerCase().lastIndexOf(name!);
      if (!best || index > best.index) best = { index, id };
    }
  }
  return best && best.id !== current ? best.id : null;
}
