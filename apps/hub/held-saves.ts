import { randomUUID } from "node:crypto";
import { answerToProposal } from "./memory-intent.ts";

/**
 * Notes and reminders asked for in a turn that read text anyone could have written (a file Files read,
 * the screen, the camera: the gateway's `outsideTextIn`). They aren't kept on her word in such a turn:
 * she says what she'd keep and asks, and the hub keeps it on the owner's plain yes to that reply (a no
 * drops it; anything else leaves it to expire). Memories do the same with their own proposals
 * (memory-tools.ts `outsideData`). Held in memory only: a hub restart drops them, which loses a save,
 * never makes one.
 */

/** How long a held save waits for the owner's answer. */
export const HELD_KEEP_MS = 30 * 60_000;

export type HeldSave = {
  id: string;
  threadId: string;
  /** Her reply that offered it: only the owner's next message answers it. */
  reply: string;
  /** What it keeps, in a few plain words ("the note “buy stamps”"). */
  summary: string;
  at: number;
  /** Keeps it; returns what was kept, for the next speaker ("wrote the note “…”"). */
  apply: () => string | null;
};

export function createHeldSaves(now: () => number = Date.now) {
  let held: HeldSave[] = [];
  const prune = () => {
    const cutoff = now() - HELD_KEEP_MS;
    held = held.filter((entry) => entry.at >= cutoff);
  };
  return {
    hold(entry: Omit<HeldSave, "id" | "at">): HeldSave {
      prune();
      const kept = { ...entry, id: randomUUID(), at: now() };
      held.push(kept);
      return kept;
    },
    /** What her reply holds for a yes. */
    from(threadId: string, reply: string): HeldSave[] {
      prune();
      return held.filter((entry) => entry.threadId === threadId && entry.reply === reply);
    },
    /**
     * The owner's message right after the reply that held them: a plain yes keeps each (in order), a
     * clear no drops them, anything else leaves them. Whatever was answered is gone after.
     */
    answer(threadId: string, reply: string | null | undefined, text: string): { kept: string[]; dropped: number } {
      prune();
      if (!reply) return { kept: [], dropped: 0 };
      const mine = held.filter((entry) => entry.threadId === threadId && entry.reply === reply);
      if (!mine.length) return { kept: [], dropped: 0 };
      const answer = answerToProposal(text);
      if (!answer) return { kept: [], dropped: 0 };
      held = held.filter((entry) => !mine.includes(entry));
      if (answer === "no") return { kept: [], dropped: mine.length };
      const kept: string[] = [];
      for (const entry of mine) {
        try {
          const done = entry.apply();
          if (done) kept.push(done);
        } catch {
          // One that can't be kept now (the note was deleted meanwhile) doesn't stop the rest.
        }
      }
      return { kept, dropped: 0 };
    },
  };
}
export type HeldSaves = ReturnType<typeof createHeldSaves>;
