import { isAgentId, type AgentId } from "./agents.ts";

/**
 * Every name the owner might use for a companion, including what speech-to-text
 * commonly makes of them. `common` marks names that are also everyday words
 * ("sunny", "sony", "ally"): they need clearer address before they count.
 */
const ALIASES: Record<string, { id: AgentId; common?: boolean }> = {
  nef: { id: "nef" },
  neff: { id: "nef" },
  nev: { id: "nef" },
  neph: { id: "nef" },
  nefarith: { id: "nef" },
  nepharith: { id: "nef" },
  yuri: { id: "yuri" },
  yury: { id: "yuri" },
  yuli: { id: "yuri" },
  uri: { id: "yuri" },
  capella: { id: "capella" },
  capela: { id: "capella" },
  kapella: { id: "capella" },
  ellie: { id: "capella" },
  elly: { id: "capella" },
  elli: { id: "capella" },
  eli: { id: "capella" },
  amethyst: { id: "amethyst" },
  amy: { id: "amethyst" },
  amie: { id: "amethyst" },
  aimee: { id: "amethyst" },
  aimie: { id: "amethyst" },
  ami: { id: "amethyst" },
  sonora: { id: "sonora" },
  sunny: { id: "sonora", common: true },
  sonny: { id: "sonora", common: true },
  sony: { id: "sonora", common: true },
};

/** Japanese forms, katakana and hiragana. */
const JA_ALIASES: Record<string, AgentId> = {
  ネファリス: "nef",
  ネフ: "nef",
  ユリ: "yuri",
  ゆり: "yuri",
  カペラ: "capella",
  エリー: "capella",
  アメジスト: "amethyst",
  エイミー: "amethyst",
  アミー: "amethyst",
  ソノラ: "sonora",
  サニー: "sonora",
};

/**
 * The cast's names as the transcriber should spell them (its hotwords): the
 * short and full English names, and the Japanese forms.
 */
export const SPOKEN_NAMES: readonly string[] = [
  "Nef", "Nefarith", "Yuri", "Ellie", "Capella", "Amy", "Amethyst", "Sunny", "Sonora",
  "ネフ", "ユリ", "エリー", "エイミー", "サニー",
];

const byLength = (a: string, b: string) => b.length - a.length;
const NAME = `(${Object.keys(ALIASES).sort(byLength).join("|")})`;
const JA_NAME = `(${Object.keys(JA_ALIASES).sort(byLength).join("|")})`;
/** Words that usually follow a name when someone is talking *to* her. */
const ADDRESS_FOLLOW =
  "(?:you|u|ya|can|could|would|will|please|pls|plz|plea\\w*|are|r|come|take|help|what|whats|what's|where|do|did|get|hear|listen|wake|i|i'm|im|we|let's|lets|look|check|tell|got|ready|there|any\\s+(?:thoughts|ideas?|news|updates?|questions|tips|suggestions)|anything|thoughts|both|y'all|guys|too|over|here|quick|real|is\\s+that|have|need|want)\\b";
/** What may follow a name after a soft verb ("get Yuri", "I want Nef"), so "get Sony headphones" doesn't count. */
const AFTER_SOFT = `(?=\\s*(?:[,.!?:;~]|$|\\s+(?:here|please|pls|over\\s+here|again|instead|real\\s+quick|too|already|right\\s+now|for\\s+(?:this|that|a\\s+(?:sec|second|minute|moment|bit)))\\b|\\s+${ADDRESS_FOLLOW}))`;
/** What closes a name said on its own. A full stop only counts for names that aren't everyday words. */
const CLOSE = "(?:[,!?:;~]|\\.|$)";
const GREET = "(?:hey|hi|hello|hiya|yo|oi|oy|ok|okay|morning|evening)";
const SOFT_LEAD = "(?:so|and|oh|um|uh|well|excuse\\s+me|ah|wait)";
/** Where a vocative can start: a sentence or clause, or after a greeting or filler word. */
const VOCATIVE_START = `(?:^|[,.!?;:\\n]\\s*|\\b(?:${GREET}|${SOFT_LEAD})\\s*,?\\s+)`;
/**
 * What, right after a name, makes it a mention of someone, not a call: an
 * apposition ("Amy, my coworker, is sick"), a third-person verb, a pronoun
 * for her ("Call Amy, she's waiting"), a thing being asked about ("Amethyst,
 * any good for a ring?") or a title going on ("Yuri!!! on Ice").
 */
const MENTION_AFTER =
  /^[\s,:!?.~]*(?:(?:my|our|his|her|their|the|a|an|your)\s+[\w'-]+(?:\s+[\w'-]+)?\s*,|(?:is|was|says|said|has|had|does|did|isn't|wasn't|doesn't|she|she's|he|he's|they|they're|any\s+good|worth)\b)|^[!?.]+\s*(?:on|of|in|at)\s+[a-z]/i;

/** Two or more names in a row: "ellie, amy", "yuri and sunny", "nef & amy", "Amy Yuri." (speech-to-text drops the comma). */
const NAME_LIST = `${NAME}(?:(?:\\s*(?:,|&|\\+|and|or|n)\\s*|\\s+)${NAME})+`;

/** A list of names being talked to: at a clause start, or followed by a comma or an address word. */
const LIST_PATTERN = new RegExp(
  `(?:^|[,.!?;:\\n]\\s*|\\b(?:${GREET}|${SOFT_LEAD})\\s+)(${NAME_LIST})(?=\\s*(?:${CLOSE}|\\s+${ADDRESS_FOLLOW}))`,
  "gi",
);

type Pattern = { re: RegExp; kind: "strong" | "soft" | "standalone" | "follow" };
type Kind = Pattern["kind"] | "list";
const PATTERNS: Pattern[] = [
  // "summon yuri", "let me talk to Amy", "switch to nef", "pass this to sunny"
  {
    kind: "strong",
    re: new RegExp(
      `\\b(?:summon|call\\s+in|bring\\s+in|switch\\s+(?:over\\s+)?to|talk\\s+(?:to|with)|speak\\s+(?:to|with)|chat\\s+with|pass(?:\\s+(?:it|this|that))?\\s+(?:over\\s+)?to|hand(?:\\s+(?:it|this|that))?\\s+(?:over\\s+)?to|over\\s+to)\\s+${NAME}\\b(?!')`,
      "gi",
    ),
  },
  // "get Ellie", "I want Nef", "where's Yuri", "is Amy there?"
  {
    kind: "soft",
    re: new RegExp(
      `\\b(?:get(?:\\s+me)?|call|bring(?:\\s+(?:me|back))?|i\\s+want|i\\s+need|i'?d\\s+like|put|let\\s+me\\s+see|where(?:'s|s|\\s+is|\\s+are)|wheres|where'd)\\s+(?:in\\s+)?${NAME}\\b(?!')${AFTER_SOFT}`,
      "gi",
    ),
  },
  {
    kind: "soft",
    re: new RegExp(`\\b(?:is|are)\\s+${NAME}\\s+(?:there|around|here|awake|up|free|in|available|on)\\b`, "gi"),
  },
  // "Sonora, you up??", "amy, please", "Yuri: thoughts?"
  { kind: "follow", re: new RegExp(`${VOCATIVE_START}${NAME}\\s*[,:!?]\\s*${ADDRESS_FOLLOW}`, "gi") },
  // A greeting then a name, anywhere: "ok cool, hey amy what's up", "Hey Amy."
  {
    kind: "standalone",
    re: new RegExp(`\\b${GREET}\\s*,?\\s+${NAME}\\b(?!')(?=\\s*(?:${CLOSE}|\\s+${ADDRESS_FOLLOW}))`, "gi"),
  },
  // A name opening a sentence or clause: "Ellie!", "yo capella you…", "…, amy pleaes hear me out"
  {
    kind: "standalone",
    re: new RegExp(
      `(?:^|[,.!?;:\\n]\\s*)(?:${SOFT_LEAD}\\s*,?\\s+)?${NAME}\\b(?!')(?=\\s*(?:${CLOSE}|\\s+${ADDRESS_FOLLOW}))`,
      "gi",
    ),
  },
  // "…what do you think, ellie?"
  { kind: "standalone", re: new RegExp(`,\\s*${NAME}\\s*[!?.~]*\\s*(?:$|[!?.]\\s)`, "gi") },
  // A message that opens with a name and goes on in Japanese: "Yuri ちょっと見た。"
  {
    kind: "strong",
    re: new RegExp(`^\\s*${NAME}(?:\\s+(?=[\\u3040-\\u309f\\u30a0-\\u30ff\\u4e00-\\u9fff])|(?=[\\u3040-\\u309f\\u30a0-\\u30ff]))(?!の)`, "gi"),
  },
];

const JA_BEFORE = "(?<![\\u30a0-\\u30ff\\u3040-\\u309f\\u4e00-\\u9fff]|ねえ|ねぇ|おい|ほら|やあ)";
const HONORIFIC = "(?:ちゃん|さん|くん|様)?";
const JA_PATTERNS: RegExp[] = [
  // 「ユリ、ちょっと見て」「エリー！」「ねえサニー」
  new RegExp(`(?:^|(?<![\\u30a0-\\u30ff\\u3040-\\u309f\\u4e00-\\u9fff]))(?:ねえ|ねぇ|おい|ほら|やあ)?${JA_NAME}${HONORIFIC}(?=\\s*(?:[,.!?~]|$))`, "g"),
  // 「エイミーを呼んで」「ユリと話したい」「サニーいる？」「ネフはどこ」
  new RegExp(
    `${JA_BEFORE}${JA_NAME}${HONORIFIC}(?:を|に|と|は)?\\s*(?:呼んで|よんで|呼べ|来て|きて|出て|話したい|話させて|はなしたい|代わって|かわって|替わって|変わって|いる[?か]|いますか|どこ)`,
    "g",
  ),
  // A message that opens with a katakana name: 「ユリちょっと見て」 (speech-to-text drops the comma).
  // Not 「ユリの…」 (her something), and not the start of a longer word: 「ユリカ」「ユリ根を」「ユリ子」「カペラ座の」.
  // One kanji straight after counts only as a verb (kanji then okurigana): 「ユリ見て」「エイミー来て」;
  // a longer kanji word is a new word: 「サニー名前が欲しい」.
  new RegExp(
    `^\\s*(?:ねえ|ねぇ|おい)?\\s*(ネファリス|ネフ|ユリ|カペラ|エリー|アメジスト|エイミー|アミー|ソノラ|サニー)${HONORIFIC}(?![\\u30a0-\\u30ffの])(?![\\u3400-\\u4dbf\\u4e00-\\u9fff](?:$|[^\\u3041-\\u3096\\u3400-\\u4dbf\\u4e00-\\u9fff]|[のをはがもにへとでさちくや]))`,
    "g",
  ),
];

/** Words before an everyday-word name that make it the word, not the name: "it's sunny, can we go out". */
const COMMON_WORD_BEFORE =
  /\b(?:so|very|too|really|pretty|quite|it'?s|its|is|was|be|been|looks?|seems?|a|an|the|and|nice|bright|warm|hot|my|our|your|his|her|their)\s*,?\s*$/i;

/** Japanese and full-width punctuation to plain ASCII, and curly apostrophes to straight. */
function normalize(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/[。｡]/g, ". ")
    .replace(/[、､]/g, ", ")
    .replace(/[「」『』]/g, " ")
    .replace(/[‘’]/g, "'")
    .replace(/…/g, "...");
}

/** A proper surname right after the name ("Amy Winehouse") means a different person. */
function followedBySurname(text: string, end: number): boolean {
  const next = /^\s+([A-Z][a-z]+)/.exec(text.slice(end));
  if (!next?.[1]) return false;
  const word = next[1].toLowerCase();
  return !(word in ALIASES) && !new RegExp(`^${ADDRESS_FOLLOW}`, "i").test(word);
}

/** Talking to the whole cast: "all of you", "you guys", "y'all", "hey everyone", "everyone!", 「みんな」. */
const EVERYONE: RegExp[] = [
  /\b(?:all of you|you all|all you(?: guys)?|you guys|y'?all|all five(?: of you)?|the (?:whole )?(?:gang|crew|squad|team))\b/i,
  /\b(?:hey|hi|hello|morning|evening|night|yo|ok|okay|oi|listen)\s+(?:everyone|everybody|all|guys|girls|ladies|team|gang)\b/i,
  /(?:^|[,.!?;:]\s*)(?:everyone|everybody|guys|girls|ladies)\s*[,!?:]/i,
  /,\s*(?:everyone|everybody|guys|girls|ladies)\s*[!?.~]*\s*$/i,
  /(?:^|[,.!?]\s*)(?:ねえ|おい)?\s*(?:みんな|皆|皆さん|みなさん)(?:[,.!?]|$)/,
];

export function addressesEveryone(text: string): boolean {
  const clean = normalize(text);
  return EVERYONE.some((pattern) => pattern.test(clean));
}

/** Hello or goodnight to the room, or 「みんな」 called: everyone answers a greeting. */
const GREETS_EVERYONE: RegExp[] = [EVERYONE[1]!, EVERYONE[4]!];
/** The group named in a sentence. */
const GROUP = /\b(?:all of you(?: guys)?|you all|all you(?: guys)?|you guys|y'?all|all five(?: of you)?|everyone|everybody)\b/gi;
/**
 * Right before the group, words that make it what the sentence is about, not
 * who is asked: "being around all you guys", "love you guys", "for you all to
 * remember", "what would I do without you guys?".
 */
const GROUP_AS_OBJECT =
  /\b(?:around|with|without|to|for|about|from|near|like|than|among|between|behind|beside|love|loving|loved|miss|missing|missed|thank|thanks|adore|appreciate|need|needed)\s+$/i;
/** A sentence that wants an answer or a hand from them: a question, or a request word. */
const WANTS_ANSWER =
  /\?\s*$|\b(?:can|could|would|will|should|what|which|who|how|where|when|ready|thoughts|ideas|tell me|come|give|help|listen|guess|vote|pick|choose|weigh in|let'?s)\b/i;

/**
 * The owner asks the whole cast for an answer: a greeting to the room, or a
 * question or request with the group as the one asked ("what do you guys
 * think?", "y'all ready?", "all of you come and give me hugs"). A warm remark
 * to the room ("thanks, everyone!", "I love being around all you guys",
 * "you guys actually remembered") is said to them all, but asks nobody in
 * particular: it doesn't need five answers.
 */
export function asksEveryone(text: string): boolean {
  const clean = normalize(text);
  if (!EVERYONE.some((pattern) => pattern.test(clean))) return false;
  if (GREETS_EVERYONE.some((pattern) => pattern.test(clean))) return true;
  for (const sentence of clean.match(/[^.!?\n]+[.!?]*/g) ?? []) {
    for (const match of sentence.matchAll(GROUP)) {
      if (GROUP_AS_OBJECT.test(sentence.slice(0, match.index))) continue;
      if (WANTS_ANSWER.test(sentence)) return true;
    }
  }
  return false;
}

/** One of the owner's own phrases for calling a companion ("Sis" for Yuri), from a `wake.<id>` memory. */
export type WakePhrase = { phrase: string; id: AgentId };

/**
 * Where the owner's phrases come from. The hub points this at its memories
 * (app.ts); until then there are none. Read on every call, so a phrase saved in
 * Settings or by asking her counts from the next message.
 */
let wakeSource: () => readonly WakePhrase[] = () => [];
export function useWakePhrases(source: () => readonly WakePhrase[]): void {
  wakeSource = source;
}
function currentWakePhrases(): readonly WakePhrase[] {
  try {
    return wakeSource();
  } catch {
    return [];
  }
}

/**
 * The phrase inside a `wake.<id>` memory: "Calls Yuri with “Sis”" → "Sis".
 * The same rule as `WakeMatcher.phrase(fromMemory:)` in the Mac app.
 */
export function wakePhraseFromMemory(content: string): string | null {
  const trim = (text: string) => text.replace(/^[\s\p{P}]+|[\s\p{P}]+$/gu, "");
  for (const [open, close] of [["“", "”"], ['"', '"'], ["「", "」"]] as const) {
    const start = content.indexOf(open);
    if (start < 0) continue;
    const end = content.indexOf(close, start + 1);
    if (end < 0) continue;
    const inner = trim(content.slice(start + 1, end));
    if (inner) return inner;
  }
  const at = content.search(/ with /i);
  if (at >= 0) {
    const rest = trim(content.slice(at + " with ".length));
    if (rest) return rest;
  }
  return null;
}

/** The owner's phrases from their active `wake.<id>` memories; unknown companions are skipped. */
export function wakePhrasesFrom(memories: readonly { key: string | null; content: string }[]): WakePhrase[] {
  const out: WakePhrase[] = [];
  for (const memory of memories) {
    const id = /^wake\.([a-z]+)$/.exec(memory.key ?? "")?.[1];
    if (!id || !isAgentId(id)) continue;
    const phrase = wakePhraseFromMemory(memory.content);
    if (phrase) out.push({ phrase, id });
  }
  return out;
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const CJK_END = /[\u3040-\u309f\u30a0-\u30ff\u3400-\u4dbf\u4e00-\u9fff]$/;
/**
 * Greetings and filler that can't be a phrase on their own: "Hey", "OK" or
 * "Morning" would catch every message. Kept in step with `WakeMatcher.filler`
 * in the Mac app.
 */
const FILLER = new Set([
  "hey", "hay", "hei", "hi", "hiya", "hello", "yo", "oi", "oy", "ok", "okay", "morning", "evening", "afternoon", "night", "good", "there",
  "so", "and", "oh", "um", "uh", "well", "excuse", "me", "ah", "wait",
]);
/** After a Latin phrase: what makes it a call, as after a name said on its own ("Sis, …", "sis got a minute"). Not "sis can't come". */
const WAKE_AFTER = `(?=\\s*(?:${CLOSE}|\\s+${ADDRESS_FOLLOW}(?!['’]t\\b)))`;
/** After a Japanese phrase: not a particle that makes it the subject or a possessive (「お姉ちゃんが来た」「お姉ちゃんの」). */
const WAKE_AFTER_JA = "(?![がはもの])";

/**
 * The owner's own phrase opening the message ("Sis, got a minute?" when "Sis"
 * calls Yuri), counted like calling her by name: followed by what follows a
 * name said on its own (a pause, a question, "you", "got", "can you"…). A
 * greeting may come before a phrase that has none ("hey sis"), and a phrase's
 * own greeting may be any greeting ("hi sis" for "Hey sis"). Only at the
 * start: later on it's more likely talk about someone. Mentions ("Sis just
 * texted me", "Sis is sick") don't count, and neither do phrases made only of
 * greetings or filler.
 */
function wakePhraseHit(clean: string, phrases: readonly WakePhrase[]): { index: number; end: number; id: AgentId } | null {
  const sorted = [...phrases].sort((a, b) => b.phrase.length - a.phrase.length);
  for (const { phrase, id } of sorted) {
    const words = normalize(phrase)
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter(Boolean);
    if (!words.length || words.every((word) => FILLER.has(word))) continue;
    const greeted = words.length > 1 && new RegExp(`^${GREET}$`, "i").test(words[0]!);
    const body = greeted ? words.slice(1) : words;
    if (body.join("").length < 2) continue;
    const joined = body.map(escapeRegExp).join("[\\s,.!?;:~'-]+");
    const lead = greeted ? `${GREET}\\s*,?\\s+` : `(?:${GREET}\\s*,?\\s+)?`;
    const tail = CJK_END.test(body.at(-1)!) ? WAKE_AFTER_JA : `(?![\\p{L}\\p{N}])${WAKE_AFTER}`;
    const match = new RegExp(`^\\s*${lead}(${joined})${tail}`, "iu").exec(clean);
    if (!match?.[1]) continue;
    if (MENTION_AFTER.test(clean.slice(match[0].length))) continue;
    return { index: match[0].length - match[1].length, end: match[0].length, id };
  }
  return null;
}

/**
 * Every companion the owner is talking to by name in this message, in the
 * order they were named. One of the owner's own wake phrases opening the
 * message counts as her name. Mentions ("Ellie's checklist", "Capella would be good
 * for this", "my friend amy") don't count, and neither does an everyday word
 * that happens to be a name ("a sunny afternoon", "it's sunny").
 */
export function addressedAgents(text: string, wakePhrases: readonly WakePhrase[] = currentWakePhrases()): AgentId[] {
  const clean = normalize(text);
  const hits: { index: number; id: AgentId }[] = [];
  const wake = wakePhrases.length ? wakePhraseHit(clean, wakePhrases) : null;
  if (wake) hits.push(wake);
  const atStart = (index: number) => /^\s*(?:(?:hey|hi|hello|yo|oi|ok|okay)\s*,?\s*)?$/i.test(clean.slice(0, index));

  const addLatin = (name: string, index: number, kind: Kind, matchEnd: number) => {
    const alias = ALIASES[name.toLowerCase()];
    if (!alias) return;
    const end = index + name.length;
    if (followedBySurname(clean, end)) return;
    if (kind !== "list" && kind !== "strong" && MENTION_AFTER.test(clean.slice(end))) return;
    // In a list of names ("yuri and sunny, thoughts?") the word before is the list itself.
    if (alias.common && kind !== "list") {
      if (COMMON_WORD_BEFORE.test(clean.slice(0, index))) return;
      // "How's the weather? Sunny." is the weather; "Sunny." alone or "hey sunny." is her.
      const rest = clean.slice(end, Math.max(end, matchEnd) + 2);
      const greeted = new RegExp(`\\b${GREET}\\s*,?\\s*$`, "i").test(clean.slice(0, index));
      if (kind === "standalone" && /^\s*\.(?!\.)/.test(rest) && !greeted && !atStart(index)) return;
    }
    hits.push({ index, id: alias.id });
  };

  for (const { re, kind } of PATTERNS) {
    re.lastIndex = 0;
    for (const match of clean.matchAll(re)) {
      const name = match[1];
      if (!name) continue;
      const start = (match.index ?? 0) + match[0].toLowerCase().lastIndexOf(name.toLowerCase());
      addLatin(name, start, kind, (match.index ?? 0) + match[0].length);
    }
  }
  LIST_PATTERN.lastIndex = 0;
  for (const match of clean.matchAll(LIST_PATTERN)) {
    const list = match[1] ?? "";
    const start = (match.index ?? 0) + match[0].indexOf(list);
    for (const name of list.matchAll(new RegExp(NAME, "gi"))) {
      if (name[1]) addLatin(name[1], start + (name.index ?? 0), "list", start + list.length);
    }
  }
  for (const re of JA_PATTERNS) {
    re.lastIndex = 0;
    for (const match of clean.matchAll(re)) {
      const name = match[1];
      const id = name ? JA_ALIASES[name] : undefined;
      if (name && id) hits.push({ index: (match.index ?? 0) + match[0].indexOf(name), id });
    }
  }
  // The owner's own phrase wins over a cast name inside it ("Amy" or "Hey Nef" set for Yuri), as on the Mac.
  const kept = wake ? hits.filter((hit) => hit === wake || hit.index >= wake.end) : hits;
  const order: AgentId[] = [];
  for (const hit of kept.sort((a, b) => a.index - b.index)) if (!order.includes(hit.id)) order.push(hit.id);
  return order;
}

/** The single companion to bring on stage, if it is not the one already there (latest address wins). */
export function addressedAgent(text: string, current: AgentId, wakePhrases?: readonly WakePhrase[]): AgentId | null {
  const all = addressedAgents(text, wakePhrases);
  const last = all.at(-1) ?? null;
  return last && last !== current ? last : null;
}
