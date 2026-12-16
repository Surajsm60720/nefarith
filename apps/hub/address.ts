import { isAgentId, type AgentId } from "./agents.ts";
import {
  customShortNames,
  DEFAULT_SHORT_NAMES,
  foldName,
  FULL_NAMES,
  quotedText,
  shortNameMemory,
  shortNameOf,
  shortNameShape,
  tidyName,
  type ShortName,
} from "./cast-names.ts";

/**
 * Every name the owner might use for a companion, including what speech-to-text
 * commonly makes of them. `common` marks names that are also everyday words
 * ("sunny", "sony", "ally"): they need clearer address before they count.
 */
type Alias = { id: AgentId; common?: boolean };
const BASE_ALIASES: Readonly<Record<string, Alias>> = {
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
const BASE_JA_ALIASES: Readonly<Record<string, AgentId>> = {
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

/** The hotwords with the owner's own short names added ("Elle" for Capella). */
export function spokenNames(shortNames: readonly ShortName[] = customShortNames()): string[] {
  return [...new Set([...SPOKEN_NAMES, ...shortNames.map((entry) => entry.name)])];
}

const byLength = (a: string, b: string) => b.length - a.length;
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

const JA_BEFORE = "(?<![\\u30a0-\\u30ff\\u3040-\\u309f\\u4e00-\\u9fff]|ねえ|ねぇ|おい|ほら|やあ)";
const HONORIFIC = "(?:ちゃん|さん|くん|様)?";

type Pattern = { re: RegExp; kind: "strong" | "soft" | "standalone" | "follow" };
type Kind = Pattern["kind"] | "list";

/** Every name in play, and the patterns built from them. */
type Grammar = {
  aliases: Readonly<Record<string, Alias>>;
  ja: Readonly<Record<string, AgentId>>;
  name: string;
  list: RegExp;
  patterns: Pattern[];
  jaPatterns: RegExp[];
};

/**
 * Everyday words a short name can also be: like "sunny", they need clearer
 * address before they count ("it's sunny" is the weather, "Sunny, you up?" is her).
 */
const EVERYDAY = new Set([
  "sunny", "sonny", "sony", "sun", "sunshine", "star", "sky", "moon", "rain", "snow", "storm", "stormy", "rainy", "windy", "cloudy", "misty",
  "honey", "sugar", "sweetie", "sweet", "dear", "darling", "love", "babe", "baby", "angel", "cutie", "buddy", "pal", "boss", "chief", "doc", "sis", "bro",
  "rose", "lily", "ivy", "daisy", "violet", "iris", "poppy", "jade", "ruby", "pearl", "amber", "crystal", "peach", "cookie", "bean", "bunny", "kitty", "kit", "bee", "bug",
  "april", "may", "june", "august", "summer", "autumn", "dawn", "eve", "hope", "joy", "faith", "grace", "glory", "happy", "lucky", "sandy", "rusty", "penny", "candy",
  "will", "mark", "bill", "frank", "art", "pat", "sue", "ray", "rob", "jack", "max", "gene", "dot", "echo", "nova", "spark", "button", "pumpkin",
  "mom", "mum", "mommy", "mummy", "mother", "dad", "daddy", "father", "mama", "papa", "nana", "nan", "gran", "granny", "grandma", "auntie", "aunty", "aunt",
  "sister", "sissy", "brother", "big sis", "little sis", "lil sis", "big bro", "little bro", "kiddo", "kid", "bestie", "friend",
]);

/** A custom name's regex: words matched case-insensitively, any run of spaces between them. */
const aliasPattern = (alias: string) => escapeRegExp(alias).replace(/ /g, "\\s+");
const JA_SCRIPT = /[\u3040-\u309f\u30a0-\u30ff\u3400-\u4dbf\u4e00-\u9fff]/;
const KATAKANA_ONLY = /^[\u30a0-\u30ff]+$/;

/**
 * The built-in names plus the owner's own. An owner's name never takes a
 * built-in form that belongs to someone else ("Amy" set for Yuri still means
 * Amethyst; the editors refuse it anyway); greetings, filler and words that
 * follow a name can't be names, so they're skipped.
 */
function compile(shortNames: readonly ShortName[]): Grammar {
  const aliases: Record<string, Alias> = { ...BASE_ALIASES };
  const ja: Record<string, AgentId> = { ...BASE_JA_ALIASES };
  for (const { name, id } of shortNames) {
    const clean = normalize(name).trim().replace(/\s+/g, " ");
    if (JA_SCRIPT.test(clean)) {
      if (clean.length >= 2 && (BASE_JA_ALIASES[clean] ?? id) === id) ja[clean] = id;
      continue;
    }
    const lower = clean.toLowerCase();
    if (!usableName(lower) || (BASE_ALIASES[lower]?.id ?? id) !== id) continue;
    aliases[lower] = { id, ...(EVERYDAY.has(lower) || BASE_ALIASES[lower]?.common ? { common: true } : {}) };
  }
  const NAME = `(${Object.keys(aliases).sort(byLength).map(aliasPattern).join("|")})`;
  const JA_NAME = `(${Object.keys(ja).sort(byLength).map(escapeRegExp).join("|")})`;
  const KATAKANA_NAME = `(${Object.keys(ja).filter((alias) => KATAKANA_ONLY.test(alias)).sort(byLength).join("|")})`;

  /** Two or more names in a row: "ellie, amy", "yuri and sunny", "nef & amy", "Amy Yuri." (speech-to-text drops the comma). */
  const nameList = `${NAME}(?:(?:\\s*(?:,|&|\\+|and|or|n)\\s*|\\s+)${NAME})+`;

  /** A list of names being talked to: at a clause start, or followed by a comma or an address word. */
  const list = new RegExp(
    `(?:^|[,.!?;:\\n]\\s*|\\b(?:${GREET}|${SOFT_LEAD})\\s+)(${nameList})(?=\\s*(?:${CLOSE}|\\s+${ADDRESS_FOLLOW}))`,
    "gi",
  );

  const patterns: Pattern[] = [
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

  const jaPatterns: RegExp[] = [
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
      `^\\s*(?:ねえ|ねぇ|おい)?\\s*${KATAKANA_NAME}${HONORIFIC}(?![\\u30a0-\\u30ffの])(?![\\u3400-\\u4dbf\\u4e00-\\u9fff](?:$|[^\\u3041-\\u3096\\u3400-\\u4dbf\\u4e00-\\u9fff]|[のをはがもにへとでさちくや]))`,
      "g",
    ),
  ];

  return { aliases, ja, name: NAME, list, patterns, jaPatterns };
}

let compiled: { key: string; grammar: Grammar } | null = null;
/** The grammar for these names, rebuilt only when they change. */
function grammarFor(shortNames: readonly ShortName[]): Grammar {
  const key = shortNames.map((entry) => `${entry.id}:${entry.name}`).join("\n");
  if (compiled?.key !== key) compiled = { key, grammar: compile(shortNames) };
  return compiled.grammar;
}

/** Words before an everyday-word name that make it the word, not the name: "it's sunny, can we go out". */
const COMMON_WORD_BEFORE =
  /\b(?:so|very|too|really|pretty|quite|it'?s|its|is|was|be|been|looks?|seems?|a|an|the|and|nice|bright|warm|hot|my|our|your|his|her|their)\s*,?\s*$/i;

/** Japanese and full-width punctuation to plain ASCII, and curly apostrophes to straight. */
function normalize(text: string): string {
  return text
    .normalize("NFKC")
    // Accents go, as in the Mac's WakeMatcher ("Zoë" is "Zoe"); Japanese keeps its marks.
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .normalize("NFC")
    .replace(/[。｡]/g, ". ")
    .replace(/[、､]/g, ", ")
    .replace(/[「」『』]/g, " ")
    .replace(/[‘’]/g, "'")
    .replace(/…/g, "...");
}

/** A proper surname right after the name ("Amy Winehouse") means a different person. */
function followedBySurname(text: string, end: number, aliases: Grammar["aliases"]): boolean {
  const next = /^\s+([A-Z][a-z]+)/.exec(text.slice(end));
  if (!next?.[1]) return false;
  const word = next[1].toLowerCase();
  return !(word in aliases) && !new RegExp(`^${ADDRESS_FOLLOW}`, "i").test(word);
}

/**
 * The whole cast in Japanese, at the start of a sentence (after 「ねえ」「おい」「ところで」 at most). Longer forms
 * first, so 皆さん isn't read as 皆. Never after a comma inside a sentence: speech-to-text adds commas freely,
 * and 「昨日、みんなで飲んだ」 is about other people.
 */
const JA_GROUP_AT_START = /^\s*(?:(?:ねえ|ねぇ|おい|あのさ|あの|じゃあ|ところで|さて|で)\s*,?\s*)?(みなさん|みなさま|皆さん|皆様|みんな|全員|皆)/;
/** Reported or wondered, not asked: 「…んだろう」「…らしい」「…んだって」「…って言ってた」. */
const JA_NOT_ASKED = /(?:だろう|だろうか|でしょ|らしい|みたい|んだって|って言ってた|って言ってる|(?:いつ|どこ|誰|だれ|何|なに)か)$/;
/** Said to the room as a hello, thanks or goodnight: everyone answers. */
const JA_GREETING = /(?:おはよう(?:ございます)?|こんにちは|こんばんは|おやすみ(?:なさい)?|ありがとう(?:ございます)?|ただいま|お疲れ(?:様|さま)?(?:です)?|よろしく(?:ね|お願いします)?)$/;
/**
 * The end of a clause that asks the listeners something or for something: a question mark, か, a sentence-final
 * どう(思う), a request (〜て(ください/ね/よ), ください, ちょうだい, 集合, 聞きたい), or an invitation (〜しよう, 〜ましょう,
 * 行こう). Past and ongoing forms (来てくれた, 決めてた) end in た and never count.
 */
function jaAsks(rest: string): boolean {
  const end = rest.trim().replace(/[.!~…\s]+$/u, "");
  const asked = /\?$/.test(end);
  const core = end.replace(/[?\s]+$/u, "");
  if (!core || JA_NOT_ASKED.test(core)) return false;
  if (asked) return true;
  return (
    /か$/.test(core) ||
    /どう(?:思う|思います)?$/.test(core) ||
    // 〜て (聞いて, 教えて, 来て): a quoted 「すごいって」 isn't.
    (/(?:て|んで)(?:ください|ね|よ|ほしい)?$/.test(core) && !/[だいたねよん]って$/.test(core)) ||
    /(?:ください|ちょうだい|お願い(?:します)?|頼む|集合|聞きたい(?:んだけど)?|知りたい)$/.test(core) ||
    /(?:しよう|しましょう|ましょう|よう|こう|もう|ぼう|ごう|(?<!だ)ろう)$/.test(core)
  );
}

/**
 * The cast addressed in Japanese: "asks" when the sentence that starts with them asks something of them
 * (「みんなはどう思う？」「みんな聞いて」「みんなの意見を聞かせて」), "calls" when they are only called
 * (「みんな、昨日ね…」), null when they aren't addressed (「みんなが言ってた」「みんなは来てくれた」).
 */
function jaAddress(clean: string): "asks" | "calls" | null {
  let found: "asks" | "calls" | null = null;
  for (const sentence of clean.match(/[^.!?\n]+[.!?]*/g) ?? []) {
    const match = JA_GROUP_AT_START.exec(sentence);
    if (!match) continue;
    const group = match[1]!;
    const rest = sentence.slice(match[0].length);
    let says: "asks" | "calls" | null = null;
    if (/^\s*(?:[!?~.]|$)/.test(rest)) says = "asks"; // 「みんな！」: called by name, everyone answers
    else if (/^\s*,/.test(rest)) {
      const after = rest.replace(/^\s*,\s*/, "");
      says = jaAsks(after) || JA_GREETING.test(after.trim().replace(/[.!~…\s]+$/u, "")) ? "asks" : "calls";
    } else if (/^(?:は|も|で|って)/.test(rest)) says = jaAsks(rest) ? "asks" : null;
    else if (/^に/.test(rest)) says = /(?:聞きたい|質問|相談|お願い)/.test(rest) || jaAsks(rest) ? "asks" : null;
    else if (/^の/.test(rest)) says = /^の(?:意見|考え|感想|おすすめ|好き)/.test(rest) && jaAsks(rest) ? "asks" : null;
    else if (/^(?:が|を|と|から|まで|より|や|へ|だ|じゃ|な)/.test(rest)) says = null;
    // No particle (「みんなどう思う？」「みんなおはよう」). Not 皆 alone: 「皆勤賞…」 isn't the cast.
    else if (group !== "皆") says = jaAsks(rest) || JA_GREETING.test(rest.trim().replace(/[.!~…\s]+$/u, "")) ? "asks" : null;
    if (says === "asks") return "asks";
    found = found ?? says;
  }
  return found;
}

/** Talking to the whole cast: "all of you", "you guys", "y'all", "hey everyone", "everyone!", 「みんな」. */
const EVERYONE: RegExp[] = [
  /\b(?:all of you|you all|all you(?: guys)?|you guys|y'?all|all five(?: of you)?|the (?:whole )?(?:gang|crew|squad|team))\b/i,
  /\b(?:hey|hi|hello|morning|evening|night|yo|ok|okay|oi|listen)\s+(?:everyone|everybody|all|guys|girls|ladies|team|gang)\b/i,
  /(?:^|[,.!?;:]\s*)(?:everyone|everybody|guys|girls|ladies)\s*[,!?:]/i,
  /,\s*(?:everyone|everybody|guys|girls|ladies)\s*[!?.~]*\s*$/i,
];

export function addressesEveryone(text: string): boolean {
  const clean = normalize(text);
  return EVERYONE.some((pattern) => pattern.test(clean)) || jaAddress(clean) !== null;
}

/** Hello or goodnight to the room: everyone answers a greeting. */
const GREETS_EVERYONE: RegExp[] = [EVERYONE[1]!];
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
  // 「みんなはどう思う？」: Japanese has its own grammar (jaAddress).
  if (jaAddress(clean) === "asks") return true;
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
  const quoted = quotedText(content);
  if (quoted) return quoted;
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
 * that happens to be a name ("a sunny afternoon", "it's sunny"). The owner's
 * own short names (`name.<id>` memories, "Elle" for Capella) count like the
 * built-in ones.
 */
export function addressedAgents(
  text: string,
  wakePhrases: readonly WakePhrase[] = currentWakePhrases(),
  shortNames: readonly ShortName[] = customShortNames(),
): AgentId[] {
  const { aliases, ja, name: NAME, list: LIST_PATTERN, patterns: PATTERNS, jaPatterns: JA_PATTERNS } = grammarFor(shortNames);
  const clean = normalize(text);
  const hits: { index: number; id: AgentId }[] = [];
  const wake = wakePhrases.length ? wakePhraseHit(clean, wakePhrases) : null;
  if (wake) hits.push(wake);
  const atStart = (index: number) => /^\s*(?:(?:hey|hi|hello|yo|oi|ok|okay)\s*,?\s*)?$/i.test(clean.slice(0, index));

  const addLatin = (name: string, index: number, kind: Kind, matchEnd: number) => {
    const alias = aliases[name.toLowerCase().replace(/\s+/g, " ")];
    if (!alias) return;
    const end = index + name.length;
    if (followedBySurname(clean, end, aliases)) return;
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
      const id = name ? ja[name] : undefined;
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
export function addressedAgent(
  text: string,
  current: AgentId,
  wakePhrases?: readonly WakePhrase[],
  shortNames?: readonly ShortName[],
): AgentId | null {
  const all = addressedAgents(text, wakePhrases, shortNames);
  const last = all.at(-1) ?? null;
  return last && last !== current ? last : null;
}

/** Folded, the name is only greetings or filler, or a word that follows a name ("you", "will"): it can't call anyone. */
function usableName(folded: string): boolean {
  const words = folded.split(" ");
  if (words.join("").length < 2 || words.every((word) => FILLER.has(word))) return false;
  return !new RegExp(`^${ADDRESS_FOLLOW}$`, "i").test(folded);
}

export const SHORT_NAME_WHY = {
  shape: "Use a short name: up to three words, letters first.",
  sentence: (name: string) => `“${name}” would be heard as part of a sentence. Pick another.`,
  taken: (other: AgentId, name: string) => `${FULL_NAMES[other]} already goes by ${name}.`,
} as const;

/**
 * Whether a short name can be hers. The same rules as `checkShortName` in
 * apps/web/src/shortNames.ts and `OwnerProfile.problem` in the Mac app: a
 * word or three, letters first, at least two letters; not a greeting, filler
 * or a word that follows a name; and not a name another companion goes by
 * (her full name, default or chosen short name, or one of her built-in forms).
 */
export function checkShortName(
  id: AgentId,
  raw: string,
  current: readonly ShortName[] = customShortNames(),
): { ok: true; name: string } | { ok: false; why: string } {
  const name = tidyName(raw);
  if (!shortNameShape(name)) return { ok: false, why: SHORT_NAME_WHY.shape };
  const folded = foldName(name);
  if (!JA_SCRIPT.test(folded) && !usableName(folded)) return { ok: false, why: SHORT_NAME_WHY.sentence(name) };
  for (const other of Object.keys(FULL_NAMES) as AgentId[]) {
    if (other === id) continue;
    const taken = [FULL_NAMES[other], DEFAULT_SHORT_NAMES[other], shortNameOf(other, current)].find((form) => foldName(form) === folded);
    if (taken) return { ok: false, why: SHORT_NAME_WHY.taken(other, taken) };
    if (BASE_ALIASES[folded]?.id === other || BASE_JA_ALIASES[name] === other) return { ok: false, why: SHORT_NAME_WHY.taken(other, name) };
  }
  return { ok: true, name };
}

/**
 * A `name.<id>` memory as it's kept: "Calls Capella “Elle”". Whatever words a
 * companion or the owner wrote, the quoted name is what counts, checked like
 * the editors check it. Null for any other key.
 */
export function nameMemoryFor(
  key: string | null | undefined,
  content: string,
  current?: readonly ShortName[],
): { ok: true; content: string } | { ok: false; why: string } | null {
  const id = /^name\.([a-z]+)$/.exec(key ?? "")?.[1];
  if (!id || !isAgentId(id)) return null;
  const quoted = quotedText(content);
  if (!quoted) return { ok: false, why: `Put the name in quotes: ${shortNameMemory(id, DEFAULT_SHORT_NAMES[id])}.` };
  const check = checkShortName(id, quoted, current);
  return check.ok ? { ok: true, content: shortNameMemory(id, check.name) } : check;
}
