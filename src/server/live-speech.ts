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
const KEEP_SESSIONS = 40;
const WAIT_MS = 90_000;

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
export function createLiveSpeech() {
  const sessions = new Map<string, Session>();
  const aliases = new Map<string, string>();
  /** Sessions stopped or whose chat was deleted: nothing more renders for them. */
  const cancelled = new WeakSet<Session>();

  function newSession(group: string | null): Session {
    let wake = () => {};
    const changed = new Promise<void>((resolve) => {
      wake = resolve;
    });
    return { clips: [], done: false, wake, changed, createdAt: Date.now(), abort: new AbortController(), group };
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
    const oldest = [...sessions.entries()].sort((a, b) => a[1].createdAt - b[1].createdAt);
    for (const [id] of oldest.slice(0, sessions.size - KEEP_SESSIONS)) {
      sessions.delete(id);
      for (const [alias, target] of aliases) if (target === id) aliases.delete(alias);
    }
  }

  return {
    /** Start a session. `render` streams one clip of text as audio. `group` is its chat. */
    start(id: string, render: RenderClip, onClip?: (clip: LiveClip) => void, group: string | null = null) {
      const session = newSession(group);
      sessions.set(id, session);
      evict();
      let pending = "";
      let pendingEmotion: Emotion = "default";
      let chain: Promise<unknown> = Promise.resolve();

      const flush = () => {
        const text = pending.trim();
        const emotion = pendingEmotion;
        pending = "";
        if (!text) return;
        const clip = new LiveClip(text, emotion);
        session.clips.push(clip);
        notify(session);
        // Render strictly in order: the voice server does one clip at a time anyway.
        chain = chain.then(async () => {
          try {
            if (cancelled.has(session)) throw new Error("This reply was stopped");
            clip.result = await render(
              text,
              emotion,
              (start) => {
                clip.format = start;
                clip.notify();
              },
              (chunk) => {
                // A render already under way when the chat was deleted keeps nothing.
                if (cancelled.has(session)) return;
                clip.chunks.push(chunk);
                clip.notify();
              },
              session.abort.signal,
            );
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

    /** Clip `index`, waiting for it to be queued; null once the reply has no more. */
    async get(id: string, index: number): Promise<LiveClip | null | undefined> {
      const session = sessions.get(aliases.get(id) ?? id);
      if (!session) return undefined;
      const deadline = Date.now() + WAIT_MS;
      while (index >= session.clips.length) {
        if (session.done) return null;
        const left = deadline - Date.now();
        if (left <= 0) return null;
        await Promise.race([session.changed, new Promise((resolve) => setTimeout(resolve, left))]);
      }
      return session.clips[index] ?? null;
    },
  };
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
