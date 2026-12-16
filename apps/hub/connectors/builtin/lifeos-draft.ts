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
  if (needed.length) return [...needed, ...checks];
  return [...checks, ...optionalQuestions(params, enums, asked, cat)];
}

function optionalQuestions(params: AddParams, enums: Enums, asked: ReadonlySet<DraftField>, cat: string | null): Ask[] {
  if (!params.start) return [];
  const optional = (field: DraftField, question: string): Ask | null => (asked.has(field) || params[field as keyof AddParams] !== undefined ? null : { field, question, optional: true });
  const timed = params.isAllDay !== true && !/^\d{4}-\d{2}-\d{2}$/.test(params.start);
  return [
    timed && params.end === undefined ? optional("durationSeconds", "How long does it last?") : null,
    optional("recurrence", "Does it repeat (every day, every week, every month…), or is it a one-off?"),
    remindable(cat ?? undefined, params.subCategory, enums) ? optional("notifications", "Want a reminder for it? Like 30 minutes before, or at 9 pm that day.") : null,
    cat === "irl" ? optional("locations", "Where is it? (Or nowhere in particular.)") : null,
    cat === "irl" && !params.recurrence ? optional("expenses", "Any costs to track for it?") : null,
  ].filter((ask): ask is Ask => ask !== null);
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
      // Asked in an earlier turn and still not given: they didn't want it. Asked in this turn: not answered yet.
      for (const field of draft.asked) if (merged[field] === undefined && field in DECLINED && (draft.askedTurn.get(field) ?? -1) < draft.turn) merged[field] = DECLINED[field];
      // What their own words said no to ("it's a one-off", "no need for any reminders") is their answer.
      for (const field of saidNo([...draft.words, ...words])) if (merged[field] === undefined && field in DECLINED) merged[field] = DECLINED[field];
      draft.params = merged;
      draft.at = now();
      return { params: merged, draft };
    },

    /** They just asked to add an event: a fresh draft, with their words. */
    start(threadId: string | null | undefined, agent: string | null | undefined, text: string): void {
      const key = keyOf(threadId, agent);
      // Her next message answers it, whether or not she called add_event yet (14 Dec: she asked herself, and the
      // details that came back weren't taken as answers).
      if (key) drafts.set(key, { ...fresh(), words: text.trim() ? [text] : [], last: "title" });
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
  ].join("|"),
  "i",
);
const JP_START = /LifeOS|ライフOS/i;
const JP_ADD = /(?:追加|入れ|登録|作)/;
const JP_ADD_ASK = /(?:追加|登録)(?:して|しといて|しておいて|お願い|を?頼む|しよう)|入れて(?:おいて|ほしい|くれ|ね|。|$)|入れといて/;

export function startsLifeosAdd(text: string): boolean {
  const flat = text.replace(/[’‘]/g, "'").trim();
  if (!flat) return false;
  if (EN_START.test(flat)) return true;
  if (!JP_START.test(flat)) return false;
  // 「…をLifeOSに追加して」 asks for an add whatever it's called (16 Dec: 「鳴潮の生放送「3.0予告」をLifeOSに追加して」
  // wasn't one, so she read it back with no call); 「LifeOSに入れた生放送」 only talks about one.
  if (JP_ADD_ASK.test(flat)) return true;
  return JP_ADD.test(flat) && /予定|イベント|エントリ/.test(flat);
}
