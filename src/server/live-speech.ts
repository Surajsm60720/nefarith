import type { Emotion } from "./sentences.ts";
import type { SpeechResult } from "./voice.ts";

export type Clip = SpeechResult & { emotion: Emotion; text: string };

/** A clip that failed to render; the page skips it and keeps going. */
export type FailedClip = { failed: true; error: string };

export type RenderClip = (text: string, emotion: Emotion) => Promise<SpeechResult>;

/** First clip is short so the voice starts fast; later ones are longer so it flows. */
const FIRST_CLIP_CHARS = 12;
const CLIP_CHARS = 90;
const KEEP_SESSIONS = 40;
const WAIT_MS = 90_000;

type Session = {
  clips: Promise<Clip | FailedClip>[];
  done: boolean;
  wake: () => void;
  changed: Promise<void>;
  createdAt: number;
};

/**
 * Speech that renders while a reply streams. The hub pushes sentences as they
 * arrive; they are grouped into clips and rendered one at a time, in order.
 * The page fetches clip 0, 1, 2… and plays each as soon as it is ready.
 */
export function createLiveSpeech() {
  const sessions = new Map<string, Session>();
  const aliases = new Map<string, string>();

  function newSession(): Session {
    let wake = () => {};
    const changed = new Promise<void>((resolve) => {
      wake = resolve;
    });
    return { clips: [], done: false, wake, changed, createdAt: Date.now() };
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
    /** Start a session. `render` turns one clip of text into audio. */
    start(id: string, render: RenderClip, onClip?: (clip: Clip) => void) {
      const session = newSession();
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
        // Render strictly in order: the voice server does one clip at a time anyway.
        const clip = chain.then(async () => {
          try {
            const result = await render(text, emotion);
            const done: Clip = { ...result, emotion, text };
            onClip?.(done);
            return done;
          } catch (error) {
            return { failed: true as const, error: error instanceof Error ? error.message : String(error) };
          }
        });
        chain = clip;
        session.clips.push(clip);
        notify(session);
      };

      return {
        push(sentence: { text: string; emotion: Emotion }) {
          if (!pending) pendingEmotion = sentence.emotion;
          pending = pending ? `${pending} ${sentence.text}` : sentence.text;
          const limit = session.clips.length === 0 ? FIRST_CLIP_CHARS : CLIP_CHARS;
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

    /** Clip `index`, waiting for it to be queued; null once the reply has no more. */
    async get(id: string, index: number): Promise<Clip | FailedClip | null | undefined> {
      const session = sessions.get(aliases.get(id) ?? id);
      if (!session) return undefined;
      const deadline = Date.now() + WAIT_MS;
      while (index >= session.clips.length) {
        if (session.done) return null;
        const left = deadline - Date.now();
        if (left <= 0) return null;
        await Promise.race([session.changed, new Promise((resolve) => setTimeout(resolve, left))]);
      }
      return session.clips[index];
    },
  };
}

export type LiveSpeech = ReturnType<typeof createLiveSpeech>;
