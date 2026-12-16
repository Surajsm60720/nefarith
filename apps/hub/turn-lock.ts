/**
 * One owner turn per thread at a time. A second message (typed or spoken)
 * while a thread is still answering gets a clean 409 instead of two turns
 * interleaving in the same conversation, unless it interrupts (interrupt.ts):
 * then the running turn is called off and the new one waits for it to let go.
 */
export type Release = (() => void) & {
  /** Aborted when an interruption calls this turn off. */
  signal: AbortSignal;
};

export function createTurnLock() {
  const busy = new Map<string, { controller: AbortController; freed: Promise<void>; free: () => void }>();
  const take = (threadId: string): Release => {
    const controller = new AbortController();
    let free!: () => void;
    const freed = new Promise<void>((done) => (free = done));
    busy.set(threadId, { controller, freed, free });
    let held = true;
    const release = () => {
      if (!held) return;
      held = false;
      busy.delete(threadId);
      free();
    };
    return Object.assign(release, { signal: controller.signal });
  };
  return {
    /** Is any thread answering right now? (Background voice work waits for this.) */
    anyBusy(): boolean {
      return busy.size > 0;
    },
    /** How many threads are answering right now (turn-limit.ts). */
    running(): number {
      return busy.size;
    },
    /** Is the thread answering right now? */
    isBusy(threadId: string): boolean {
      return busy.has(threadId);
    },
    /** Take the thread, or null when it's mid-turn. Call the result to let go. */
    acquire(threadId: string): Release | null {
      if (busy.has(threadId)) return null;
      return take(threadId);
    },
    /**
     * Take the thread, calling off the turn running in it first (an interruption). Waits up to
     * `waitMs` for that turn to let go; null if it doesn't (or another took it first).
     */
    async takeOver(threadId: string, waitMs = 5_000): Promise<Release | null> {
      const deadline = Date.now() + waitMs;
      for (;;) {
        const running = busy.get(threadId);
        if (!running) return take(threadId);
        running.controller.abort();
        const left = deadline - Date.now();
        if (left <= 0) return null;
        let timer: NodeJS.Timeout | undefined;
        await Promise.race([running.freed, new Promise((done) => (timer = setTimeout(done, left)))]);
        clearTimeout(timer);
      }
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
