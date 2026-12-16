import { carriesChange, confirmAnswer, declines, defers, holdOnly, mentionsTitle, sameTitle, saysReadBack, onlyFieldAnswers, withoutFieldAnswers } from "./consent.ts";
import type { ChangeKind } from "./types.ts";

/**
 * The changes she has read back in a chat, kept past their pending entry (owner, 11 Dec: a yes, again and
 * again, and nothing was ever sent). Each held change counts the replies that asked about it, and keeps the
 * owner's yes to it:
 *
 * - A yes to it stands, in the turn that answers that yes, for the same change made again with its fields
 *   fixed (same connector, action and kind, a title near enough): that call runs, with no second read-back.
 * - She asks about the same change at most MAX_ASKS times: after that, the owner's next yes or standing
 *   request runs it (`capped`).
 * - A no, "never mind" or a change ends it; it's gone once it runs, or after HELD_MS.
 *
 * In memory: a hub restart forgets them, and the usual read-back and yes take over.
 */

/** The most times she asks about one change. The next yes or standing request runs it. */
export const MAX_ASKS = 3;
/** How long a held change is kept after she last asked about it (as long as a request stands). */
const HELD_MS = 15 * 60_000;

export type HeldChange = {
  threadId: string;
  agent: string | null;
  connector: string;
  action: string;
  kind: ChangeKind;
  /** What tells this event from another: its title (or the read-back when it has none). */
  title: string;
  /** Its latest read-back. */
  summary: string;
  /** Her replies that read it back or asked about it. */
  askedIn: Set<string>;
  /** The owner's last message was a wait: their next yes is to it only right after a reply that only held it. */
  waited?: boolean;
  /** The owner message that said yes to it: it stands for that message's turn (a later yes says it again). */
  approvedBy: string | null;
  /** The owner message whose turn ran it: a call for it again in that turn is a repeat. */
  doneBy: string | null;
  /**
   * The owner message that said a plain yes while it was held (whether or not that reply named it). A change
   * held by its exact params (`params`) is capped only on such a yes: never on small talk.
   */
  saidYes?: string | null;
  /** Its params as canonical JSON, for a change whose kind can't be read from words (an MCP tool): matched exactly. */
  params?: string;
  at: number;
};

export type HeldCall = { connector: string; action: string; kind: ChangeKind; title: string; params?: string };

/** JSON with every object's keys sorted: the same params always give the same text. */
export function canonicalJson(value: unknown): string {
  const seen = new WeakSet<object>();
  const walk = (item: unknown): unknown => {
    if (!item || typeof item !== "object") return item;
    if (seen.has(item)) return null;
    seen.add(item);
    if (Array.isArray(item)) return item.map(walk);
    return Object.fromEntries(
      Object.keys(item as Record<string, unknown>)
        .sort()
        .filter((key) => (item as Record<string, unknown>)[key] !== undefined)
        .map((key) => [key, walk((item as Record<string, unknown>)[key])]),
    );
  };
  try {
    return JSON.stringify(walk(value ?? {})) ?? "null";
  } catch {
    return String(value);
  }
}

/** A change's title: the target's, the quoted one in its read-back (“…”), the params' `title`, or the read-back. */
export function heldTitle(summary: string, params: unknown, targetTitle?: string): string {
  if (targetTitle?.trim()) return targetTitle.trim();
  const quoted = /[“"]([^”"]{1,240})[”"]/.exec(summary)?.[1];
  if (quoted?.trim()) return quoted.trim();
  const given = params && typeof params === "object" ? (params as { title?: unknown }).title : undefined;
  if (typeof given === "string" && given.trim()) return given.trim();
  return summary;
}

/** A reply of hers asks something: a question mark, or an offer word. */
const ASKS = /[?？]|\b(?:say\s+yes|want\s+me\s+to|should\s+i|shall\s+i|go\s+ahead)\b/i;
/** A plain refusal: ends what was held. A change ("yes but at 6") only takes the yes back. */
const REFUSES = /^\W*(?:no|nope|nah|wait|stop|hold\s+on|hang\s+on|don'?t|do\s+not|cancel)\b/i;

export function createHeldChanges(now: () => number) {
  const byThread = new Map<string, HeldChange[]>();

  function live(threadId: string | null): HeldChange[] {
    if (!threadId) return [];
    const cutoff = now() - HELD_MS;
    const kept = (byThread.get(threadId) ?? []).filter((entry) => entry.at >= cutoff);
    if (kept.length) byThread.set(threadId, kept);
    else byThread.delete(threadId);
    return kept;
  }

  // A change held by its params (an MCP tool's) is the same change only with exactly the same params: a near
  // title (write_file to todo.txt and to ~/.zshrc) never stands for it.
  const matches = (entry: HeldChange, call: HeldCall) =>
    entry.connector === call.connector &&
    entry.action === call.action &&
    entry.kind === call.kind &&
    (entry.params !== undefined || call.params !== undefined ? entry.params === call.params : sameTitle(entry.title, call.title));

  return {
    /** The held change this call makes again, if any (this companion's, in this chat). */
    find(threadId: string | null, agent: string | null, call: HeldCall): HeldChange | undefined {
      return live(threadId).find((entry) => entry.agent === agent && matches(entry, call));
    },

    /** She read this change back in this reply (it's waiting for a yes): one more ask, unless this reply already counted. */
    asked(threadId: string | null, agent: string | null, call: HeldCall, summary: string, reply: string | null): HeldChange | null {
      if (!threadId) return null;
      const list = live(threadId);
      let entry = list.find((item) => item.agent === agent && matches(item, call));
      if (!entry) {
        entry = { threadId, agent, ...call, summary, askedIn: new Set(), approvedBy: null, doneBy: null, saidYes: null, at: now() };
        list.push(entry);
        byThread.set(threadId, list);
      }
      entry.title = call.title;
      entry.summary = summary;
      entry.doneBy = null;
      entry.at = now();
      if (reply) entry.askedIn.add(reply);
      return entry;
    },

    /**
     * The owner's message, after her reply (`lastReply`, its words `replyText`). A yes to a change that reply
     * read back or named holds for it (and counts that reply as an ask); a refusal ends every held change in
     * the chat; any other no takes the yes back.
     */
    ownerSaid(threadId: string | null, message: string, text: string, lastReply: { id: string; agent: string | null } | null, replyText?: string, speaker?: string | null): void {
      const list = live(threadId);
      if (!list.length) return;
      // "Not yet", "hold on", 「まだ」: a wait, never a no. What's held stays, but its yes and its asks start again
      // (16 Dec review: a wait mustn't count toward the cap that runs it with no read-back), and the next yes is to
      // it only right after a reply that did nothing but hold it.
      if (defers(text)) {
        for (const entry of list) {
          entry.approvedBy = null;
          entry.askedIn.clear();
          entry.waited = true;
        }
        return;
      }
      // "No reminder", "No, no reminders" answer a detail; they don't refuse the change, unless that detail is what's held
      // ("Add “Reminder: call mom”" → "don't add a reminder").
      const about = list.map((entry) => `add ${entry.title} ${entry.summary}`);
      if (!onlyFieldAnswers(text, about) && (declines(text, about) || REFUSES.test(withoutFieldAnswers(text, about)))) {
        if (threadId) byThread.delete(threadId);
        return;
      }
      for (const entry of list) {
        const waited = entry.waited === true;
        entry.waited = false;
        const answer = confirmAnswer(text, [entry.kind]);
        if (answer !== "yes") {
          // A change ("yes but at 6") makes it another change: its yes and its asks start again. A pause ("hmm")
          // doesn't.
          if (answer === "no" && carriesChange(text)) {
            entry.approvedBy = null;
            entry.askedIn.clear();
          }
          continue;
        }
        // Only the companion who read it back carries it out, right after her own reply.
        if (speaker !== undefined && speaker !== entry.agent) continue;
        // After a wait, a yes to a reply that did more than hold it (an offer, a question) is to that, not to this.
        if (waited && !holdOnly(replyText)) continue;
        entry.saidYes = message;
        if (!lastReply || lastReply.agent !== entry.agent) continue;
        const named = entry.askedIn.has(lastReply.id) || Boolean(replyText && (saysReadBack(replyText, entry.summary) || mentionsTitle(entry.title, replyText)));
        if (!named) continue;
        if (replyText && ASKS.test(replyText)) entry.askedIn.add(lastReply.id);
        entry.approvedBy = message;
        entry.at = now();
      }
    },

    /** The kinds of change held for this companion in this chat (not yet run): a yes to her asks for these. */
    kinds(threadId: string | null, agent: string | null): ChangeKind[] {
      return [...new Set(live(threadId).filter((entry) => entry.agent === agent && !entry.doneBy).map((entry) => entry.kind))];
    },

    /** It ran (or may have) on this owner message: gone, but a call for it again in this turn is a repeat. */
    done(entry: HeldChange, message: string | null): void {
      entry.approvedBy = null;
      entry.askedIn.clear();
      entry.saidYes = null;
      entry.doneBy = message ?? "done";
      entry.at = now();
    },

    /** It was said yes to on this owner message (the hub's run of it was turned down): a fixed call runs. */
    approve(entry: HeldChange, message: string): void {
      entry.approvedBy = message;
      entry.at = now();
    },
  };
}
