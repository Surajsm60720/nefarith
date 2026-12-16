import { confirmAnswer } from "../consent.ts";
import { EVENT_TYPE_GAMES, matchEnum, typeWords, type Enums } from "./lifeos-snapshot.ts";
import type { AddParams } from "./lifeos-intents.ts";

/**
 * A new LifeOS event, filled in one short question at a time before it's read back (13 Dec plan, item 3), so
 * one complete entry goes to LifeOS at once instead of an add and then edits.
 *
 * She calls `add_event` with what she has (even nothing, on "I want to add an event to LifeOS"); the hub keeps
 * what's been said in this chat (a draft per chat and companion) and answers with everything still missing, as
 * one short question (14 Dec, owner: one question for what's missing, never one at a time, never twice):
 *
 * 1. What LifeOS needs: a title, IRL / game / entertainment, the game or kind, the event type (for the games that
 *    have them), when it starts. Asked until given.
 * 2. A game or event type she picked that their own words don't say ("Gen GenImpact" → Genshin Impact, a type
 *    they never named): checked with them, at most twice, never guessed past that.
 * 3. Once 1 is known, what LifeOS supports for that kind of event, each asked once: how long it lasts (unless
 *    it's all day), whether it repeats, a reminder (IRL and the games LifeOS reminds for), and for IRL a place
 *    and, when it doesn't repeat, expenses. Their own words answer these too ("it's a one-off", "no need for any
 *    reminders"); a call in a later turn without one means they didn't want it. She may also send it as
 *    declined (null, or [] for lists).
 *
 * In memory, 30 minutes from the last call: a hub restart or a long pause starts over.
 */

export const DRAFT_MS = 30 * 60_000;
/** A draft read back (complete) is kept this long only for a fix to it ("make it 7"), and grants nothing. */
export const DONE_MS = 5 * 60_000;

/** The fields asked about, in order. */
type DraftField = "title" | "category" | "subCategory" | "eventType" | "start" | "durationSeconds" | "recurrence" | "notifications" | "locations" | "expenses";

/** What a field is set to when they don't want it. */
const DECLINED: Partial<Record<DraftField, unknown>> = { durationSeconds: null, recurrence: null, notifications: [], locations: [], expenses: null };

export type Draft = {
  params: Record<string, unknown>;
  /** Optional fields asked about already: never asked again. */
  asked: Set<DraftField>;
  /** The owner turn each field was last asked in: a call later in that same turn without it isn't their no yet. */
  askedTurn: Map<DraftField, number>;
  /** How many turns asked to check a value she picked (the game, the event type), and the last turn that did. */
  checks: Map<DraftField, { times: number; turn: number }>;
  /** The owner turns this draft has seen (`newTurn`). */
  turn: number;
  /** The owner's own words over the questions, oldest first (what the change's checks read as theirs). */
  words: string[];
  /** The field asked last, for her context line. */
  last: DraftField | null;
  /** The questions the hub gave her in this owner turn: a second call in the same reply isn't asked them again. */
  askedNow?: { turn: number; questions: Set<string> };
  /** Read back: the questions are over. */
  done?: boolean;
  /** What they said just before asking for the add (a note dictated first): only a note's words are read from it. */
  before?: string[];
  at: number;
};

const list = (values: readonly string[]) => (values.length <= 1 ? values.join("") : `${values.slice(0, -1).join(", ")} or ${values.at(-1)}`);

/** The category a game or a kind implies, when she sent the game but not the category. */
export function impliedCategory(params: { category?: string; subCategory?: string | null }, enums: Enums): string | undefined {
  if (params.category || !params.subCategory) return params.category;
  if (matchEnum(params.subCategory, enums.games, "games")) return "game";
  if (matchEnum(params.subCategory, enums.entertainment)) return "entertainment";
  return undefined;
}

/** May this event take a reminder in LifeOS (its `allowsNotifications`)? */
function remindable(category: string | undefined, game: string | null | undefined, enums: Enums): boolean {
  if (category === "irl") return true;
  if (category !== "game" || !game) return false;
  const named = matchEnum(game, enums.games, "games");
  return !!named && (EVENT_TYPE_GAMES as readonly string[]).includes(named);
}

export type Ask = { field: DraftField; question: string; optional: boolean; check?: boolean };

/** The one question to ask next, or null when the event is complete. `asked` holds the optional ones asked before. */
export function nextQuestion(params: AddParams, enums: Enums, asked: ReadonlySet<DraftField> = new Set()): Ask | null {
  return nextQuestions(params, enums, asked)[0] ?? null;
}

/** Their words for a game, beside the English nicknames LifeOS knows (「原神」 is Genshin Impact). */
const JP_GAMES: [RegExp, string][] = [
  [/原神/, "Genshin Impact"],
  [/スターレイル|スタレ|崩壊/, "Honkai Star Rail"],
  [/鳴潮/, "Wuthering Waves"],
];
/** Their words for an event type (「アップデート」 is updateRelease). */
const JP_TYPES: [RegExp, string][] = [
  [/アップデート|アプデ|バージョン/, "updateRelease"],
  [/イベント/, "inGameEvents"],
  [/ガチャ|ピックアップ|バナー/, "bannerWindow"],
  [/生放送|配信|予告番組/, "livestream"],
  [/デイリー|日課/, "dailies"],
  [/ウィークリー|週ボス/, "weeklies"],
  [/事前ダウンロード/, "preInstall"],
];
const VALUE_FILLER = new Set(["the", "and", "event", "events"]);

/**
 * Their own words say this game or event type: a word of it ("genshin", "update release" for updateRelease), or a
 * nickname LifeOS knows ("wuwa", "patch"). "Gen GenImpact" doesn't say Genshin Impact: it's checked with them.
 */
function saidValue(value: string, words: readonly string[], nicknames: "games" | "types"): boolean {
  const text = words.join("\n");
  if ((nicknames === "games" ? JP_GAMES : JP_TYPES).some(([pattern, named]) => named === value && pattern.test(text))) return true;
  const tokens = text.toLowerCase().replace(/[’']/g, "").split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const own = value
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length >= 3 && !VALUE_FILLER.has(word));
  const said = new Set(tokens.flatMap((word) => [word, word.replace(/s$/, ""), `${word}s`]));
  if (own.some((word) => said.has(word))) return true;
  for (let index = 0; index < tokens.length; index += 1) {
    const phrases = [tokens[index]!, `${tokens[index]}${tokens[index + 1] ?? ""}`, `${tokens[index]}${tokens[index + 1] ?? ""}${tokens[index + 2] ?? ""}`];
    if (phrases.some((phrase) => matchEnum(phrase, [value], nicknames) === value)) return true;
  }
  return false;
}

/**
 * Everything still to ask, as one question: what LifeOS needs and isn't there, a game or type she picked that
 * their words don't say (`words`, `checks`), then (once what it needs is known) what it supports and hasn't been
 * asked (`asked`). Empty when the event is complete.
 */
function nextQuestions(
  params: AddParams,
  enums: Enums,
  asked: ReadonlySet<DraftField> = new Set(),
  opts: { words?: readonly string[]; checks?: ReadonlyMap<DraftField, { times: number }>; saidYes?: boolean } = {},
): Ask[] {
  const category = impliedCategory(params, enums);
  const cat = category ? matchEnum(category, enums.categories) : null;
  const game = cat === "game" && params.subCategory ? matchEnum(params.subCategory, enums.games, "games") : null;
  const needed: Ask[] = [];
  if (!params.title) needed.push({ field: "title", question: "What's it called?", optional: false });
  if (!cat) needed.push({ field: "category", question: "Is it an IRL plan, a game event, or something to watch or read?", optional: false });
  if (cat === "game" && !params.subCategory) needed.push({ field: "subCategory", question: `Which game: ${list(enums.games)}?`, optional: false });
  if (cat === "entertainment" && !params.subCategory) needed.push({ field: "subCategory", question: `What kind: ${list(enums.entertainment)}?`, optional: false });
  const typed = cat === "game" && game && (EVENT_TYPE_GAMES as readonly string[]).includes(game);
  if (typed && !params.eventType) needed.push({ field: "eventType", question: "What kind of event is it: an in-game event, dailies, weeklies, a banner, a livestream, an update…?", optional: false });
  if (!params.start) needed.push({ field: "start", question: "When does it start: which day, and what time (or all day)?", optional: false });
  // A value she picked that their words don't say: checked with them at most twice; a plain yes after the first ask settles it.
  const checks: Ask[] = [];
  if (opts.words) {
    const check = (field: DraftField, value: string, nick: "games" | "types", question: string) => {
      if (saidValue(value, opts.words!, nick)) return;
      const times = opts.checks?.get(field)?.times ?? 0;
      if (times >= 2 || (times >= 1 && opts.saidYes)) return;
      checks.push({ field, question, optional: false, check: true });
    };
    if (game) check("subCategory", game, "games", `Is that ${game}?`);
    const type = typed && params.eventType ? matchEnum(params.eventType, enums.gameEventTypes, "types") : null;
    if (type) check("eventType", type, "types", `Is it ${/^[aeiou]/i.test(typeWords(type)) ? "an" : "a"} ${typeWords(type)}, or another kind of event?`);
  }
  // What LifeOS supports but doesn't need (a length, a repeat, a reminder, a place, expenses, a note) is never asked:
  // the read-back says what each will be ("one-off, no reminder"), and a bare yes means exactly that (16 Dec review).
  void asked;
  return [...needed, ...checks];
}

/** Her refusal for what's still missing: one short question with all of it, nothing else. */
export function questionWords(next: Ask | readonly Ask[]): string {
  const asks = Array.isArray(next) ? (next as readonly Ask[]) : [next as Ask];
  const optional = asks.filter((ask) => ask.optional);
  const decline = optional.length
    ? ` For anything they don't want, call again with ${optional.map((ask) => `${ask.field}: ${JSON.stringify(DECLINED[ask.field])}`).join(", ")}.`
    : "";
  const checked = asks.some((ask) => ask.check) ? " When they confirm a game or type, send it as they said it." : "";
  if (asks.length === 1) {
    return `Not read back yet. Ask them only this, in a few words of your own: “${asks[0]!.question}” Don't ask anything else or read anything back in this reply. When they answer, call add_event again with their answer (the hub keeps what they said before).${decline}${checked}`;
  }
  return `Not read back yet. Ask them all of this at once, as one short question in your own words: ${asks.map((ask) => `“${ask.question}”`).join(" ")} Don't ask anything else, don't ask these one at a time, and don't read anything back in this reply. When they answer, call add_event again with every answer (the hub keeps what they said before).${decline}${checked}`;
}

/**
 * Her refusal for a second call in the same reply that would ask what the first already asked: the question
 * once, never twice (16 Dec, a real-model run: "does it repeat… and a reminder?", then the same again).
 */
export function askedAgainWords(asks: readonly Ask[]): string {
  return `Not read back yet. You already have this question from another call in this reply: ${asks.map((ask) => `“${ask.question}”`).join(" ")} Ask it once only, as one short question; don't ask it a second time, don't say what isn't added yet, and don't call add_event again in this reply. When they answer, call it with their answer.`;
}

/**
 * A question of the hub's (`nextQuestions`), by what it asks: its distinctive words in English and Japanese. Never
 * generic ones ("time", "day"): "Did you have a good time today?" asks none of them (16 Dec review).
 */
const ASK_WORDS: [RegExp, RegExp][] = [
  [/what's it called/i, /\bwhat(?:'s|\s+is)\s+it\s+called\b|\b(?:its|the)\s+(?:name|title)\b|\bcalled\s+what\b|名前|タイトル|何て(?:名前|いう)|なんて(?:名前|いう)/i],
  [/IRL plan, a game event/i, /\birl\b|\bgame\s+event\b|\bsomething\s+to\s+(?:watch|read)\b|リアル|ゲーム(?:の)?イベント|観る|読む/i],
  [/which game/i, /\bwhich\s+game\b|\bwhat\s+game\b|どのゲーム|何のゲーム|なんのゲーム/i],
  [/^what kind:/i, /\bwhat\s+kind\b|\bwhich\s+(?:show|anime|book|manga|series)\b|種類|アニメ|漫画/i],
  [/what kind of event/i, /\bwhat\s+(?:kind|sort|type)\s+of\s+event\b|\b(?:banner|livestream|dailies|weeklies|in-game\s+event)\b[^?]*\bor\b|どんなイベント|イベントの種類|何のイベント/i],
  [/when does it start/i, /\bwhen\s+(?:does|is|will|do)\b|\bwhat\s+(?:time|day|date)\b|\bwhich\s+(?:day|date)\b|\b(?:start(?:s|ing)?)\s+(?:time|date)\b|\ball\s+day\b|いつ|何日|何時|日にち|終日|始ま/i],
];

/**
 * Her asking sentences (?/？) have asked this question of the hub's: its distinctive words, or for “Is that X?” and
 * “Is it a/an X, or another kind…?” the X she picked. Pass only what she said after the round that returned it.
 */
export function voicesAsk(question: string, spoken: string): boolean {
  const asking = spoken.split(/(?<=[.!?。！？])\s*|\n+/).filter((sentence) => /[?？]\s*$/.test(sentence.trim()));
  if (!asking.length) return false;
  const picked = /^Is that (.+)\?$/i.exec(question)?.[1] ?? /^Is it an? (.+?), or another kind/i.exec(question)?.[1];
  if (picked) {
    const named = (sentence: string) => sentence.toLowerCase().includes(picked.toLowerCase()) || /合って|で(?:いい|あって)/.test(sentence);
    return asking.some(named);
  }
  const words = ASK_WORDS.find(([which]) => which.test(question))?.[1];
  if (words) return asking.some((sentence) => words.test(sentence));
  // A question the table doesn't know: two of its own longer words in one asking sentence.
  const own = (question.toLowerCase().match(/[a-z]{5,}/g) ?? []).filter((word) => !["which", "there", "their", "about", "would", "could", "should"].includes(word));
  return asking.some((sentence) => own.filter((word) => sentence.toLowerCase().includes(word)).length >= Math.min(2, own.length));
}

/** The hub's questions quoted in `askedAgainWords`, read back out of its words. */
export function askedAgainQuestions(content: string): string[] | null {
  if (!/You already have this question from another call in this reply/.test(content)) return null;
  const quoted = content.slice(content.indexOf("in this reply:"), content.indexOf(" Ask it once only")).match(/“[^”]+”/g) ?? [];
  return quoted.map((quote) => quote.slice(1, -1));
}

/** What their words already said no to, about details LifeOS asks ("it's a one-off", "no need for any reminders", 「通知はいらない」). */
const SAID_NO: [DraftField, RegExp][] = [
  ["recurrence", /\b(?:one[- ]?off|one[- ]?time|just\s+once|only\s+once|single\s+(?:event|day|time)|(?:doesn't|does\s+not|won't|will\s+not|never)\s+repeats?|no\s+(?:repeats?|repeating|recurrence)|not\s+(?:repeating|recurring)|non[- ]?recurring)\b|一回だけ|一度だけ|一回きり|一度きり|一回限り|一度限り|繰り返さない|繰り返し(?:は)?(?:なし|いらない|不要)|単発/i],
  ["notifications", /\bno\s+need\s+(?:for|of)\s+(?:a|an|any)?\s*(?:such\s+)?(?:reminders?|notifications?|alerts?|alarms?)\b|\bno\s+(?:reminders?|notifications?|alerts?|alarms?)\b|\b(?:don't|dont|do\s+not)\s+(?:need|want|set|add)\s+(?:a|an|any)?\s*(?:reminders?|notifications?|alerts?|alarms?)\b|\bwithout\s+(?:a|an|any)?\s*(?:reminders?|notifications?)\b|\b(?:reminders?|notifications?)\s+(?:aren't|isn't|not)\s+needed\b|(?:リマインダー|リマインド|通知|アラーム)(?:は|も)?(?:いらない|要らない|なし|無し|不要|なくていい|大丈夫)/i],
  ["locations", /\bno\s+(?:location|place|venue)\b|\bnowhere\s+in\s+particular\b|場所(?:は)?(?:なし|いらない|不要)/i],
  ["expenses", /\bno\s+(?:costs?|expenses?)\b|\b(?:it'?s|it\s+is)\s+free(?:\s+of\s+charge)?\b(?!\s+(?:at|on|from|in|after|before|until|till|this|that|tomorrow|today|tonight|then|now)\b)|\bfree\s+of\s+charge\b|費用(?:は)?(?:なし|いらない|不要)/i],
];
export function saidNo(words: readonly string[]): DraftField[] {
  const text = words.join("\n").replace(/[’‘]/g, "'");
  return SAID_NO.filter(([, pattern]) => pattern.test(text)).map(([field]) => field);
}

const defined = (params: Record<string, unknown>) => Object.fromEntries(Object.entries(params).filter(([key, value]) => value !== undefined && key !== "intentId" && key !== "readBack"));

export function createLifeosDrafts(now: () => number = Date.now) {
  const drafts = new Map<string, Draft>();
  const fresh = (): Draft => ({ params: {}, asked: new Set(), askedTurn: new Map(), checks: new Map(), turn: 0, words: [], last: null, at: now() });
  const keyOf = (threadId: string | null | undefined, agent: string | null | undefined) => (threadId ? `${threadId}\u0000${agent ?? ""}` : null);

  const expired = (draft: Draft) => now() - draft.at > (draft.done ? DONE_MS : DRAFT_MS);

  /** Every expired draft goes, not only the one read. */
  function sweep() {
    for (const [key, draft] of drafts) if (expired(draft)) drafts.delete(key);
  }

  function live(key: string | null): Draft | null {
    sweep();
    if (!key) return null;
    return drafts.get(key) ?? null;
  }

  return {
    /** The draft still being filled in (one read back is over: null). */
    get(threadId: string | null | undefined, agent: string | null | undefined): Draft | null {
      const draft = live(keyOf(threadId, agent));
      return draft && !draft.done ? draft : null;
    },

    /** The draft last read back (kept DONE_MS for a fix to it), or one still being filled in. */
    recent(threadId: string | null | undefined, agent: string | null | undefined): Draft | null {
      return live(keyOf(threadId, agent));
    },

    /** Their message wasn't an answer to her question: the next one isn't read as one either. */
    movedOn(threadId: string | null | undefined, agent: string | null | undefined): void {
      const draft = live(keyOf(threadId, agent));
      if (draft) draft.last = null;
    },

    /** How many drafts are kept (tests). */
    size(): number {
      sweep();
      return drafts.size;
    },

    /**
     * This call's params over what the draft kept (a new title starts a new event), with every optional field
     * asked about and still not given set to "not wanted". Returns the merged params and the draft.
     */
    merge(threadId: string | null | undefined, agent: string | null | undefined, params: Record<string, unknown>, words: readonly string[] = []): { params: Record<string, unknown>; draft: Draft | null } {
      const key = keyOf(threadId, agent);
      if (!key) return { params, draft: null };
      let draft = live(key);
      const given = defined(params);
      if (draft && typeof given.title === "string" && typeof draft.params.title === "string" && given.title.trim().toLowerCase() !== draft.params.title.trim().toLowerCase()) {
        // Another event: what was said about the last one doesn't carry over (their words do).
        // Only this message's words: the ones about the other event don't speak for this one.
        draft = { ...fresh(), words: draft.words.slice(-1), turn: draft.turn };
        drafts.set(key, draft);
      }
      if (!draft) {
        draft = fresh();
        drafts.set(key, draft);
      }
      const merged: Record<string, unknown> = { ...draft.params, ...given };
      // What their own words said no to ("it's a one-off", "no need for any reminders") is their answer.
      for (const field of saidNo([...draft.words, ...words])) if (merged[field] === undefined && field in DECLINED) merged[field] = DECLINED[field];
      draft.params = merged;
      draft.at = now();
      return { params: merged, draft };
    },

    /** They just asked to add an event: a fresh draft, with their words. */
    start(threadId: string | null | undefined, agent: string | null | undefined, text: string, before: readonly string[] = []): void {
      const key = keyOf(threadId, agent);
      // Her next message answers it, whether or not she called add_event yet (14 Dec: she asked herself, and the
      // details that came back weren't taken as answers).
      if (key) drafts.set(key, { ...fresh(), words: text.trim() ? [text] : [], last: "title", before: before.filter((line) => line.trim()).slice(-2) });
    },

    /** She is asking these next (one question). */
    asking(draft: Draft, asks: Ask | readonly Ask[]): void {
      for (const ask of Array.isArray(asks) ? (asks as readonly Ask[]) : [asks as Ask]) {
        if (ask.check) {
          const kept = draft.checks.get(ask.field);
          if (!kept) draft.checks.set(ask.field, { times: 1, turn: draft.turn });
          else if (kept.turn !== draft.turn) draft.checks.set(ask.field, { times: kept.times + 1, turn: draft.turn });
        } else if (ask.field in DECLINED) {
          draft.asked.add(ask.field);
          draft.askedTurn.set(ask.field, draft.turn);
        }
        draft.last = ask.field;
      }
      if (draft.askedNow?.turn !== draft.turn) draft.askedNow = { turn: draft.turn, questions: new Set() };
      for (const ask of Array.isArray(asks) ? (asks as readonly Ask[]) : [asks as Ask]) draft.askedNow.questions.add(ask.question);
      draft.at = now();
    },

    /**
     * Every one of these was already given to her in this owner turn (16 Dec, a real-model run: two calls in one
     * reply, and she asked the same question twice).
     */
    askedAgain(draft: Draft, asks: readonly Ask[]): boolean {
      const now = draft.askedNow?.turn === draft.turn ? draft.askedNow.questions : null;
      return Boolean(now) && asks.length > 0 && asks.every((ask) => now!.has(ask.question));
    },

    /** A new owner message reached the chat while this draft is open. */
    newTurn(draft: Draft): void {
      draft.turn += 1;
    },

    /** Everything still to ask about it, as one question (`nextQuestions`), with their words and the checks so far. */
    questions(draft: Draft, params: AddParams, enums: Enums, words: readonly string[] = []): Ask[] {
      const said = [...new Set([...draft.words, ...words])];
      const latest = words.at(-1) ?? draft.words.at(-1) ?? "";
      // Asked in this very turn: still asked (the same question, not a second one), so it stays in the question.
      const before = new Set([...draft.asked].filter((field) => (draft.askedTurn.get(field) ?? -1) < draft.turn));
      return nextQuestions(params, enums, before, { words: said, checks: draft.checks, saidYes: confirmAnswer(latest) === "yes" });
    },

    /** Read back: nothing left to ask. Kept DONE_MS for a fix after the read-back (no question asked again), granting nothing. */
    complete(draft: Draft): void {
      draft.last = null;
      draft.done = true;
      draft.at = now();
    },

    /** Their words this turn, kept with the draft (the change's checks read every answer as theirs). */
    heard(threadId: string | null | undefined, agent: string | null | undefined, text: string): string[] {
      const draft = live(keyOf(threadId, agent));
      if (!draft) return [];
      if (text.trim() && draft.words.at(-1) !== text) draft.words.push(text);
      if (draft.words.length > 12) draft.words.splice(0, draft.words.length - 12);
      return [...draft.words];
    },

    clear(threadId: string | null | undefined, agent: string | null | undefined): void {
      const key = keyOf(threadId, agent);
      if (key) drafts.delete(key);
    },
  };
}

export type LifeosDrafts = ReturnType<typeof createLifeosDrafts>;

/** One per hub: the gateway's adapter and the turn's toolbox share it. */
export const lifeosDrafts = createLifeosDrafts();

/** "I want to add an event to LifeOS", "add something to my LifeOS", "new LifeOS event", 「LifeOSに予定を追加して」. */
const EN_START = new RegExp(
  [
    // "add an event for me in Live OS" (14 Dec: speech-to-text hears LifeOS as "Live OS").
    String.raw`\b(?:add|create|make|put|log|schedule|set\s+up|enter|record)\s+(?:(?:an?|a\s+new|new|another|one|some|something|this|the)\s+)?(?:(?:event|entry|plan|thing|item|one)s?\s+)?(?:for\s+me\s+)?(?:(?:to|in|into|on|onto)\s+)(?:my\s+|the\s+)?li(?:fe|ve)\s?os\b`,
    String.raw`\b(?:new|a\s+new|another)\s+li(?:fe|ve)\s?os\s+(?:event|entry|plan)\b`,
    String.raw`\bli(?:fe|ve)\s?os\s+(?:event|entry)\b.*\b(?:add|create|make|new)\b`,
    String.raw`\b(?:add|create|make)\s+(?:an?\s+)?li(?:fe|ve)\s?os\s+(?:event|entry|plan)\b`,
    // "add a Genshin banner window called Lantern Rite tomorrow to LifeOS": the ask opens its sentence, LifeOS where it goes.
    String.raw`(?:^|[.!?]\s+)(?:(?:ok(?:ay)?|hey|hmm+|um+|so|also|and|please|pls|can\s+you|could\s+you|would\s+you)[,]?\s+)*(?:add|put|create|schedule|log|enter)\s+[^.!?]{1,160}?\b(?:to|in|into|on|onto)\s+(?:my\s+|the\s+)?li(?:fe|ve)\s?os\b`,
  ].join("|"),
  "i",
);
const BUILDS_LIFEOS =
  /\blog\s*-?\s*in(?:to)?\b|\blogin\b|\bsign\s+in\b|\bwork(?:ing)?\s+on\b|li(?:fe|ve)\s?os'(?:s)?(?=\s|$)|li(?:fe|ve)\s?os\s+(?:settings?|app|apps|page|pages|code|codebase|repo|widgets?|screens?|ui|ux|build|backend|frontend|api|database|schema|tests?)\b|(?:LifeOS|ライフOS)の(?:設定|アプリ|画面|ページ|コード|ウィジェット)/i;
const APP_WORK =
  /\b(?:dark\s+mode|light\s+mode|feature|button|bug|crash|theme|setting|option|toggle|export|import|sync|onboarding|animation|layout|tab|sidebar|menu|api|endpoint|tests?|refactor|deploy|version|icon|font|colou?r|dashboard|view|filter|search\s+bar|notification\s+sound)\b|ダークモード|機能|ボタン|バグ|テーマ|設定|アイコン/i;
const EVENT_CUE = new RegExp(
  [
    String.raw`\b(?:today|tomorrow|tonight|yesterday|weekend|week|month|morning|afternoon|evening|night|noon|midnight)\b`,
    String.raw`\b(?:mon|tues|wednes|thurs|fri|satur|sun)day\b|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d`,
    String.raw`\b\d{1,2}(?::\d{2})?\s*(?:am|pm|a\.m\.|p\.m\.)|\bat\s+\d|\b\d{1,2}:\d{2}\b|\b\d{1,2}(?:st|nd|rd|th)\b|\bin\s+\d+\s+(?:days?|weeks?)\b`,
    String.raw`\b(?:events?|entry|entries|plans?|something|thing|banner|livestream|stream|update|patch|launch|release|dinner|lunch|breakfast|meeting|appointment|birthday|party|trip|concert|movie|episode|rerun|festival|tournament|anniversary|gig|dailies|weeklies|reset|game|genshin|star\s+rail|hsr|wuthering|zzz)\b`,
    String.raw`[「『]|\d+月|\d+日|\d+時|明日|今日|今夜|明後日|あさって|来週|今週|週末|[月火水木金土日]曜|イベント|予定|バナー|ガチャ|生放送|配信|原神|スタレ|鳴潮|ゲーム`,
  ].join("|"),
  "i",
);
const JP_DESTINATION = /(?:LifeOS|ライフOS)(?:に|へ).{0,6}(?:追加|入れ|登録)/i;

/** Their message is about building LifeOS itself ("Add dark mode to LifeOS"), never an event in it. */
export function buildsLifeos(text: string): boolean {
  const flat = text.replace(/[’‘]/g, "'").trim();
  if (BUILDS_LIFEOS.test(flat)) return true;
  // "Add dark mode to LifeOS": LifeOS beside a word for app work, and nothing that says event ("add it to LifeOS" isn't).
  return /\bli(?:fe|ve)\s?os\b|ライフOS/i.test(flat) && APP_WORK.test(flat) && !EVENT_CUE.test(flat);
}

export function startsLifeosAdd(text: string): boolean {
  const flat = text.replace(/[’‘]/g, "'").trim();
  if (!flat) return false;
  // A question about an add ("did you add it to my LifeOS?", 「追加してくれた？」), or what they said before
  // (「入れておいてって言ったよね」), asks for none (16 Dec review).
  // A polite request asked as a question ("can you add something to my LifeOS?", 「追加してくれる？」) still asks.
  const polite = /^(?:(?:hey|hi|ok|okay)\b[^,]*,\s*)?(?:can|could|would|will)\s+(?:you|u)\b/i.test(flat) || /(?:くれる|くれない|もらえる|もらえない|ください)[？?]\s*$/.test(flat);
  if ((/[?？]\s*$/.test(flat) && !polite) || /^\s*(?:did|have|has|had|were|was|is|are)\s+(?:you|it|that|this)\b/i.test(flat)) return false;
  if (/くれた|してない|していない|って言った|と言った|ってば/.test(flat)) return false;
  // The owner builds LifeOS (16 Dec review): "Add dark mode to LifeOS", "Log in to LifeOS and check the widget",
  // "Put the export button on the LifeOS settings page" are work on the app, never an event.
  if (BUILDS_LIFEOS.test(flat)) return false;
  // An event cue: a day, a time, a game, or a word for an event. "Add dark mode to LifeOS" has none.
  if (!EVENT_CUE.test(flat)) return false;
  if (EN_START.test(flat)) return true;
  // LifeOS as where it goes: 「…をLifeOSに追加して」, never 「LifeOSの予定、Googleカレンダーにも追加して」.
  return JP_DESTINATION.test(flat.replace(/\s+/g, ""));
}
