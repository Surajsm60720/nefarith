/**
 * One owner turn per thread at a time. A second message (typed or spoken)
 * while a thread is still answering gets a clean 409 instead of two turns
 * interleaving in the same conversation.
 */
export function createTurnLock() {
  const busy = new Set<string>();
  return {
    /** Is the thread answering right now? */
    isBusy(threadId: string): boolean {
      return busy.has(threadId);
    },
    /** Take the thread, or null when it's mid-turn. Call the result to let go. */
    acquire(threadId: string): (() => void) | null {
      if (busy.has(threadId)) return null;
      busy.add(threadId);
      let held = true;
      return () => {
        if (!held) return;
        held = false;
        busy.delete(threadId);
      };
    },
  };
}

export type TurnLock = ReturnType<typeof createTurnLock>;

export const THREAD_BUSY = { error: "Still answering in this chat. Wait for the reply.", reason: "busy", busy: true } as const;

/** A chat can't be deleted while it is answering. */
export const DELETE_BUSY = {
  error: "That chat is still answering. Delete it once the reply is done.",
  reason: "busy",
} as const;
