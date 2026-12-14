import type { Emotion } from "./sentences.ts";
import type { StreamResult, StreamStart } from "./voice.ts";

/**
 * Renders one clip, streaming audio as the model produces it: `onStart` once
 * with the format, then `onChunk` per piece. `signal` aborts when the reply is
 * stopped; pass it to the voice request so the voice server stops too.
 */
export type RenderClip = (
  text: string,
  emotion: Emotion,
  onStart: (start: StreamStart) => void,
  onChunk: (chunk: Buffer) => void,
  signal: AbortSignal,
) => Promise<StreamResult>;

/** A clip of a reply: audio grows while it renders; readers follow along. */
export class LiveClip {
  readonly chunks: Buffer[] = [];
  format: StreamStart | null = null;
  done = false;
  error: string | null = null;
  result: StreamResult | null = null;
  private listeners = new Set<() => void>();

  constructor(
    readonly text: string,
    readonly emotion: Emotion,
  ) {}

  /** Wake every reader; they re-check state. */
  notify() {
    for (const listener of [...this.listeners]) listener();
  }

  /** Resolves on the next change (new audio, format, end, or failure). */
  changed(): Promise<void> {
    return new Promise((resolve) => {
      const once = () => {
        this.listeners.delete(once);
        resolve();
      };
      this.listeners.add(once);
    });
  }
}

/**
 * Clip sizing. With streaming, a clip's audio starts ~0.6s after its render
 * begins whatever its length, so length doesn't cause gaps; each new clip only
 * costs that startup once. The first clip is short so the voice starts fast;
 * later ones are bigger so there are fewer boundaries.
 */
const FIRST_CLIP_CHARS = 40;
const CLIP_CHARS = 160;
const MAX_CLIP_CHARS = 240;
/** Replies whose spoken clips stay for a replay (an older one is rendered again). Each holds its whole audio. */
const KEEP_SESSIONS = 16;
const WAIT_MS = 90_000;
/** A render that sends no audio for this long is given up, so one stuck clip can't hold up every reply. */
const STALL_MS = 15_000;

/**
 * Split `text` so the head is at most about `limit` characters, at a clause
 * boundary (comma, semicolon, dash). Returns null when no good split exists.
 */
export function splitAtClause(text: string, limit: number): [string, string] | null {
  if (text.length <= limit * 1.3) return null;
  const window = text.slice(0, Math.round(limit * 1.3));
  const cut = Math.max(
    window.lastIndexOf(", "),
    window.lastIndexOf("; "),
    window.lastIndexOf(" — "),
    window.lastIndexOf("、"),
  );
  if (cut < FIRST_CLIP_CHARS * 0.75) return null;
  return [text.slice(0, cut + 1).trim(), text.slice(cut + 1).trim()];
}

type Session = {
  clips: LiveClip[];
  done: boolean;
  wake: () => void;
  changed: Promise<void>;
  createdAt: number;
  /** Start order, so the reply that plays first renders first. */
  order: number;
  /** Aborts the render under way (and the voice server's work on it). */
  abort: AbortController;
  /** The chat it belongs to, so a new turn there can stop it. */
  group: string | null;
};

/**
 * Speech that renders while a reply streams. The hub pushes sentences as they
 * arrive; they are grouped into clips and rendered one at a time, in order.
 * The page reads clip 0, 1, 2… and plays audio as soon as it exists.
 */
export function createLiveSpeech(opts: { stallMs?: number; waitMs?: number } = {}) {
  const stallMs = opts.stallMs ?? STALL_MS;
  const waitMs = opts.waitMs ?? WAIT_MS;
  const sessions = new Map<string, Session>();
  const aliases = new Map<string, string>();
  /** Sessions stopped or whose chat was deleted: nothing more renders for them. */
  const cancelled = new WeakSet<Session>();
  /**
   * One render at a time across every reply, earliest reply first. With two
   * companions answering, the second reply's clips would otherwise render
   * alongside the first's and the voice server would split its time, so the
   * reply playing now waits for audio it needs sooner.
   */
  const queue: { session: Session; run: () => Promise<void> }[] = [];
  let busy = false;
  let started = 0;

  function enqueue(session: Session, run: () => Promise<void>) {
    queue.push({ session, run });
    pump();
  }

  function pump() {
    if (busy || queue.length === 0) return;
    // Stable: clips of one reply keep their order; an earlier reply goes first.
    let next = 0;
    for (let i = 1; i < queue.length; i += 1) if (queue[i].session.order < queue[next].session.order) next = i;
    const [job] = queue.splice(next, 1);
    busy = true;
    void job.run().finally(() => {
      busy = false;
      pump();
    });
  }

  function newSession(group: string | null): Session {
    let wake = () => {};
    const changed = new Promise<void>((resolve) => {
      wake = resolve;
    });
    return { clips: [], done: false, wake, changed, createdAt: Date.now(), order: started++, abort: new AbortController(), group };
  }

  /** Still has audio to render (the reply is streaming, or a clip is unfinished). */
  const rendering = (session: Session) => !session.done || session.clips.some((clip) => !clip.done);

  /** Stop a session for good: the render under way aborts, the rest never start, readers get a 404. */
  function drop(target: string) {
    const session = sessions.get(target);
    if (session) {
      cancelled.add(session);
      session.abort.abort();
      session.done = true;
      notify(session);
    }
    sessions.delete(target);
    for (const [alias, sessionId] of aliases) if (sessionId === target) aliases.delete(alias);
  }

  function notify(session: Session) {
    const wake = session.wake;
    session.changed = new Promise<void>((resolve) => {
      session.wake = resolve;
    });
    wake();
  }

  function evict() {
    if (sessions.size <= KEEP_SESSIONS) return;
    const oldest = [...sessions.entries()].sort((a, b) => a[1].order - b[1].order);
    // Dropped for good: anything still queued for them never renders.
    for (const [id] of oldest.slice(0, sessions.size - KEEP_SESSIONS)) drop(id);
  }

  return {
    /** Start a session. `render` streams one clip of text as audio. `group` is its chat. */
    start(id: string, render: RenderClip, onClip?: (clip: LiveClip) => void, group: string | null = null) {
      const session = newSession(group);
      sessions.set(id, session);
      evict();
      let pending = "";
      let pendingEmotion: Emotion = "default";

      const flush = () => {
        const text = pending.trim();
        const emotion = pendingEmotion;
        pending = "";
        if (!text) return;
        const clip = new LiveClip(text, emotion);
        session.clips.push(clip);
        notify(session);
        // Render in order, one at a time: the voice server does one clip at a time anyway.
        enqueue(session, async () => {
          try {
            if (cancelled.has(session)) throw new Error("This reply was stopped");
            // Given up after `stallMs` with no audio: the next clip (and the next reply) goes on.
            const stall = new AbortController();
            let timer: ReturnType<typeof setTimeout> | undefined;
            let fail: (error: Error) => void = () => {};
            const stalled = new Promise<never>((_, reject) => {
              fail = reject;
            });
            stalled.catch(() => undefined);
            const armStall = () => {
              clearTimeout(timer);
              timer = setTimeout(() => {
                const error = new Error(`No audio for ${Math.round(stallMs / 1000)} s`);
                stall.abort(error);
                fail(error);
              }, stallMs);
            };
            armStall();
            try {
              clip.result = await Promise.race([
                render(
                  text,
                  emotion,
                  (start) => {
                    armStall();
                    clip.format = start;
                    clip.notify();
                  },
                  (chunk) => {
                    // A render already under way when the chat was deleted, or given up, keeps nothing.
                    if (cancelled.has(session) || stall.signal.aborted) return;
                    armStall();
                    clip.chunks.push(chunk);
                    clip.notify();
                  },
                  AbortSignal.any([session.abort.signal, stall.signal]),
                ),
                stalled,
              ]);
            } catch (error) {
              // The voice request fails with its own abort error: say why it was given up.
              throw stall.signal.aborted ? stall.signal.reason : error;
            } finally {
              clearTimeout(timer);
            }
            // Logged even when cancelled: the render was paid for.
            onClip?.(clip);
          } catch (error) {
            clip.error = error instanceof Error ? error.message : String(error);
          } finally {
            clip.done = true;
            clip.notify();
          }
        });
      };

      return {
        push(sentence: { text: string; emotion: Emotion }) {
          if (!pending) pendingEmotion = sentence.emotion;
          pending = pending ? `${pending} ${sentence.text}` : sentence.text;
          const limit = session.clips.length === 0 ? FIRST_CLIP_CHARS : CLIP_CHARS;
          // A very long sentence is cut at a clause so a clip stays bounded.
          const split = splitAtClause(pending, Math.min(limit * 1.5, MAX_CLIP_CHARS));
          if (split) {
            pending = split[0];
            flush();
            pending = split[1];
            pendingEmotion = sentence.emotion;
            return;
          }
          if (pending.length >= limit) flush();
        },
        finish() {
          flush();
          session.done = true;
          notify(session);
        },
      };
    },

    /** Let a stored message id find its live clips (for replay). */
    alias(messageId: string, id: string) {
      aliases.set(messageId, id);
    },

    has(id: string): boolean {
      return sessions.has(aliases.get(id) ?? id);
    },

    /** The stored message a live speech id was kept as (`alias`), if it was. */
    messageFor(speechId: string): string | undefined {
      for (const [messageId, id] of aliases) if (id === speechId) return messageId;
      return undefined;
    },

    /**
     * Drop the live clips of these stored messages (their chat was deleted):
     * clips not yet rendered never are, a render under way keeps no more
     * audio, and readers get a 404.
     */
    forget(messageIds: Iterable<string>) {
      for (const messageId of messageIds) {
        const target = aliases.get(messageId) ?? messageId;
        aliases.delete(messageId);
        drop(target);
      }
    },

    /**
     * The owner interrupted: stop these replies (live speech ids or message
     * ids) if they are still rendering, so the voice server is free for the
     * next one. A reply already fully rendered keeps its clips for replay; a
     * stopped one is forgotten, so a replay renders it whole. Returns how many
     * were stopped.
     */
    stop(ids: Iterable<string>): number {
      let stopped = 0;
      for (const id of ids) {
        const target = aliases.get(id) ?? id;
        const session = sessions.get(target);
        if (session && rendering(session)) {
          drop(target);
          stopped += 1;
        }
      }
      return stopped;
    },

    /** A new turn in this chat: stop its earlier replies that are still rendering. */
    stopGroup(group: string): number {
      const ids = [...sessions.entries()].filter(([, session]) => session.group === group).map(([id]) => id);
      return this.stop(ids);
    },

    /**
     * Where a reply's speech stands: `done` once no more clips can come (its text is complete, or it
     * was stopped), and how many clips it has. Undefined for a reply the hub doesn't know (or forgot).
     */
    status(id: string): { done: boolean; count: number } | undefined {
      const session = sessions.get(aliases.get(id) ?? id);
      return session ? { done: session.done, count: session.clips.length } : undefined;
    },

    /**
     * Clip `index`, waiting for it to be queued; null once the reply has no more, after a long wait
     * with the reply still going, or when the asker gives up (`signal`). `afterWait` tells which.
     */
    async get(
      id: string,
      index: number,
      opts: { waitMs?: number; signal?: AbortSignal } = {},
    ): Promise<LiveClip | null | undefined> {
      const session = sessions.get(aliases.get(id) ?? id);
      if (!session) return undefined;
      const deadline = Date.now() + Math.min(opts.waitMs ?? waitMs, waitMs);
      const { signal } = opts;
      while (index >= session.clips.length) {
        if (session.done || signal?.aborted) return null;
        const left = deadline - Date.now();
        if (left <= 0) return null;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let onAbort: (() => void) | undefined;
        try {
          await Promise.race([
            session.changed,
            new Promise((resolve) => {
              timer = setTimeout(resolve, left);
              onAbort = () => resolve(undefined);
              signal?.addEventListener("abort", onAbort, { once: true });
            }),
          ]);
        } finally {
          clearTimeout(timer);
          if (onAbort) signal?.removeEventListener("abort", onAbort);
        }
      }
      return session.clips[index] ?? null;
    },

    /**
     * After `get` gave no clip `index`: "end" only once the reply is done and has fewer clips,
     * else "pending" (still being written, or the last clip arrived just after the wait ended).
     * Undefined for a reply the hub doesn't know.
     */
    afterWait(id: string, index: number): "end" | "pending" | undefined {
      const status = this.status(id);
      return status ? speechAfterWait(status, index) : undefined;
    },
  };
}

/** Whether a clip that wasn't there yet is the end of the reply's speech or still to come. */
export function speechAfterWait(status: { done: boolean; count: number }, index: number): "end" | "pending" {
  return status.done && index >= status.count ? "end" : "pending";
}

export type LiveSpeech = ReturnType<typeof createLiveSpeech>;

/** Wait until the clip's format is known (first audio) or it ends. */
export async function clipReady(clip: LiveClip): Promise<void> {
  while (!clip.format && !clip.done) await clip.changed();
}

/**
 * Follow a clip from its first piece to its end, yielding audio as it
 * arrives. Throws if the clip fails before producing any audio.
 */
export async function* followClip(clip: LiveClip): AsyncGenerator<Buffer> {
  let sent = 0;
  for (;;) {
    while (sent < clip.chunks.length) yield clip.chunks[sent++]!;
    if (clip.done) {
      if (clip.error && sent === 0) throw new Error(clip.error);
      return;
    }
    await clip.changed();
  }
}
