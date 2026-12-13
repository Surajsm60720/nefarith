import { EVENT_TYPE_GAMES, matchEnum, type Enums } from "./lifeos-snapshot.ts";
import type { AddParams } from "./lifeos-intents.ts";

/**
 * A new LifeOS event, filled in one short question at a time before it's read back (13 Dec plan, item 3), so
 * one complete entry goes to LifeOS at once instead of an add and then edits.
 *
 * She calls `add_event` with what she has (even nothing, on "I want to add an event to LifeOS"); the hub keeps
 * what's been said in this chat (a draft per chat and companion) and answers with the one question to ask next:
 *
 * 1. What LifeOS needs: a title, IRL / game / entertainment, the game or kind, the event type (for the games that
 *    have them), when it starts. Asked until given.
 * 2. What LifeOS supports for that kind of event, each asked once: how long it lasts (unless it's all day),
 *    whether it repeats, a reminder (IRL and the games LifeOS reminds for), and for IRL a place and, when it
 *    doesn't repeat, expenses. Asked once: a second call without it means they didn't want it (never asked
 *    twice). She may also send it as declined (null, or [] for lists).
 *
 * In memory, 30 minutes from the last call: a hub restart or a long pause starts over.
 */

export const DRAFT_MS = 30 * 60_000;
/** A draft read back (complete) is kept this long only for a fix to it ("make it 7"), and grants nothing. */
export const DONE_MS = 5 * 60_000;

/** The fields asked about, in order. */
export type DraftField = "title" | "category" | "subCategory" | "eventType" | "start" | "durationSeconds" | "recurrence" | "notifications" | "locations" | "expenses";

/** What a field is set to when they don't want it. */
const DECLINED: Partial<Record<DraftField, unknown>> = { durationSeconds: null, recurrence: null, notifications: [], locations: [], expenses: null };

export type Draft = {
  params: Record<string, unknown>;
  /** Optional fields asked about already: never asked again. */
  asked: Set<DraftField>;
  /** The owner's own words over the questions, oldest first (what the change's checks read as theirs). */
  words: string[];
  /** The field asked last, for her context line. */
  last: DraftField | null;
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
export function remindable(category: string | undefined, game: string | null | undefined, enums: Enums): boolean {
  if (category === "irl") return true;
  if (category !== "game" || !game) return false;
  const named = matchEnum(game, enums.games, "games");
  return !!named && (EVENT_TYPE_GAMES as readonly string[]).includes(named);
}

/** The one question to ask next, or null when the event is complete. `asked` holds the optional ones asked before. */
export function nextQuestion(params: AddParams, enums: Enums, asked: ReadonlySet<DraftField> = new Set()): { field: DraftField; question: string; optional: boolean } | null {
  const category = impliedCategory(params, enums);
  const cat = category ? matchEnum(category, enums.categories) : null;
  const game = cat === "game" && params.subCategory ? matchEnum(params.subCategory, enums.games, "games") : null;
  if (!params.title) return { field: "title", question: "What's it called?", optional: false };
  if (!cat) return { field: "category", question: "Is it an IRL plan, a game event, or something to watch or read?", optional: false };
  if (cat === "game" && !params.subCategory) return { field: "subCategory", question: `Which game: ${list(enums.games)}?`, optional: false };
  if (cat === "entertainment" && !params.subCategory) return { field: "subCategory", question: `What kind: ${list(enums.entertainment)}?`, optional: false };
  if (cat === "game" && game && (EVENT_TYPE_GAMES as readonly string[]).includes(game) && !params.eventType) {
    return { field: "eventType", question: "What kind of event is it: an in-game event, dailies, weeklies, a banner, a livestream, an update…?", optional: false };
  }
  if (!params.start) return { field: "start", question: "When does it start: which day, and what time (or all day)?", optional: false };
  const optional = (field: DraftField, question: string) => (asked.has(field) || params[field as keyof AddParams] !== undefined ? null : { field, question, optional: true });
  const timed = params.isAllDay !== true && !/^\d{4}-\d{2}-\d{2}$/.test(params.start);
  return (
    (timed && params.end === undefined ? optional("durationSeconds", "How long does it last?") : null) ??
    optional("recurrence", "Does it repeat (every day, every week, every month…), or is it a one-off?") ??
    (remindable(cat, params.subCategory, enums) ? optional("notifications", "Want a reminder for it? Like 30 minutes before, or at 9 pm that day.") : null) ??
    (cat === "irl" ? optional("locations", "Where is it? (Or nowhere in particular.)") : null) ??
    (cat === "irl" && !params.recurrence ? optional("expenses", "Any costs to track for it?") : null)
  );
}

/** Her refusal for the next question: one question, a few words, nothing else. */
export function questionWords(next: { field: DraftField; question: string; optional: boolean }): string {
  const decline = next.optional ? ` If they don't want it, call again with ${next.field}: ${JSON.stringify(DECLINED[next.field])}.` : "";
  return `Not read back yet. Ask them only this, in a few words of your own: “${next.question}” Don't ask anything else or read anything back in this reply. When they answer, call add_event again with their answer (the hub keeps what they said before).${decline}`;
}

const defined = (params: Record<string, unknown>) => Object.fromEntries(Object.entries(params).filter(([key, value]) => value !== undefined && key !== "intentId" && key !== "readBack"));

export function createLifeosDrafts(now: () => number = Date.now) {
  const drafts = new Map<string, Draft>();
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
    merge(threadId: string | null | undefined, agent: string | null | undefined, params: Record<string, unknown>): { params: Record<string, unknown>; draft: Draft | null } {
      const key = keyOf(threadId, agent);
      if (!key) return { params, draft: null };
      let draft = live(key);
      const given = defined(params);
      if (draft && typeof given.title === "string" && typeof draft.params.title === "string" && given.title.trim().toLowerCase() !== draft.params.title.trim().toLowerCase()) {
        // Another event: what was said about the last one doesn't carry over (their words do).
        // Only this message's words: the ones about the other event don't speak for this one.
        draft = { params: {}, asked: new Set(), words: draft.words.slice(-1), last: null, at: now() };
        drafts.set(key, draft);
      }
      if (!draft) {
        draft = { params: {}, asked: new Set(), words: [], last: null, at: now() };
        drafts.set(key, draft);
      }
      const merged: Record<string, unknown> = { ...draft.params, ...given };
      for (const field of draft.asked) if (merged[field] === undefined && field in DECLINED) merged[field] = DECLINED[field];
      draft.params = merged;
      draft.at = now();
      return { params: merged, draft };
    },

    /** They just asked to add an event: a fresh draft, with their words. */
    start(threadId: string | null | undefined, agent: string | null | undefined, text: string): void {
      const key = keyOf(threadId, agent);
      if (key) drafts.set(key, { params: {}, asked: new Set(), words: text.trim() ? [text] : [], last: null, at: now() });
    },

    /** She is asking this next. */
    asking(draft: Draft, field: DraftField): void {
      if (field in DECLINED) draft.asked.add(field);
      draft.last = field;
      draft.at = now();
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
    String.raw`\b(?:add|create|make|put|log|schedule|set\s+up|enter|record)\s+(?:(?:an?|a\s+new|new|another|one|some|something|this|the)\s+)?(?:(?:event|entry|plan|thing|item|one)s?\s+)?(?:(?:to|in|into|on|onto)\s+)(?:my\s+|the\s+)?life\s?os\b`,
    String.raw`\b(?:new|a\s+new|another)\s+life\s?os\s+(?:event|entry|plan)\b`,
    String.raw`\blife\s?os\s+(?:event|entry)\b.*\b(?:add|create|make|new)\b`,
    String.raw`\b(?:add|create|make)\s+(?:an?\s+)?life\s?os\s+(?:event|entry|plan)\b`,
  ].join("|"),
  "i",
);
const JP_START = /LifeOS|ライフOS/i;
const JP_ADD = /(?:追加|入れ|登録|作)/;

export function startsLifeosAdd(text: string): boolean {
  const flat = text.replace(/[’‘]/g, "'").trim();
  if (!flat) return false;
  if (EN_START.test(flat)) return true;
  return JP_START.test(flat) && JP_ADD.test(flat) && /予定|イベント|エントリ/.test(flat);
}
