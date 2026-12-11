import { z } from "zod";
import type { Db, Message } from "./db.ts";
import { parseReply } from "./emotion.ts";
import type { LiveSpeech } from "./live-speech.ts";

/**
 * The owner talked over her (docs/apps/ARCHITECTURE.md, "Knowing your voice, the lock, and interrupting").
 *
 * The client stops playing at once and sends, with the owner's next message, which replies it was
 * playing (`speechIds`, the one cut off first) and the words it had played of it (`heardText`). The hub
 * stops those renders, calls off the turn still running in the chat, keeps only what they heard of
 * her reply (cut at a sentence or clause boundary, ended with a dash and marked `cut_off`), drops
 * later replies of the same round nobody heard, and tells her next reply to follow what they say now.
 *
 * On POST /api/threads/:id/messages: `interrupted` in the JSON body. On POST /api/threads/:id/listen
 * (a WAV body): the `x-nef-interrupted` header, holding encodeURIComponent(JSON.stringify(payload)).
 */

export const interruptSchema = z
  .object({
    speechIds: z.array(z.string().min(1).max(100)).max(50),
    heardText: z.string().max(20_000),
  })
  .strict();
export type Interrupt = z.infer<typeof interruptSchema>;

/** The `x-nef-interrupted` header: null when absent, "bad" when it can't be read. */
export function interruptFromHeader(value: unknown): Interrupt | "bad" | null {
  if (value === undefined) return null;
  if (typeof value !== "string" || !value.trim()) return "bad";
  try {
    const parsed = interruptSchema.safeParse(JSON.parse(decodeURIComponent(value)));
    return parsed.success ? parsed.data : "bad";
  } catch {
    return "bad";
  }
}

/** The mark a cut-off reply ends with, in the chat and in her history. */
export const CUT_MARK = "—";

const SENTENCE_END = /[.!?…](?=["'”’)\]]*(?:\s|$))|[。！？](?:[」』）])?/g;
const CLAUSE_END = /[,;:、，；：—–](?=\s|$)|[、，；：]/g;

function lastMatchEnd(text: string, pattern: RegExp): number {
  let end = -1;
  for (const match of text.matchAll(pattern)) end = match.index! + match[0].length;
  return end;
}

/**
 * What they heard of `full`, cut back to the last sentence or clause boundary inside it (or the last
 * whole word), ending with CUT_MARK. `full` itself when they heard all of it; "" when nothing.
 */
export function cutAtBoundary(full: string, heardText: string): string {
  const flat = (text: string) => text.replace(/\s+/g, " ").trim();
  const whole = flat(full);
  const heard = flat(heardText);
  if (!heard) return "";
  let base = whole;
  let end: number;
  if (whole.startsWith(heard)) end = heard.length;
  else if (whole.includes(heard)) end = whole.indexOf(heard) + heard.length;
  else {
    // The client's words don't line up with the stored reply (the hub's own lead, a filter): go by what it heard.
    base = heard;
    end = heard.length;
  }
  if (base === whole && end >= whole.length) return full.trim();
  const said = base.slice(0, end);
  let cut = lastMatchEnd(said, SENTENCE_END);
  if (cut <= 0) cut = lastMatchEnd(said, CLAUSE_END);
  // Heard right up to the end of a word followed by more: keep the whole words.
  if (cut <= 0 && /\s/.test(said)) cut = /\s/.test(base[end] ?? " ") ? said.length : said.lastIndexOf(" ");
  if (cut <= 0) cut = said.length;
  const kept = said.slice(0, cut).replace(/[\s,;:、，；：—–]+$/u, "");
  return kept ? `${kept}${CUT_MARK}` : "";
}

/** Her next reply's line: they cut her off, and what they heard. */
export function interruptedNote(heard: string): string {
  if (!heard) {
    return "[context] They cut you off before you'd said anything. Answer what they say now; don't repeat what you were going to say.";
  }
  const tail = heard.length > 240 ? `…${heard.slice(-240)}` : heard;
  return `[context] They cut you off while you were talking; they heard only: "${tail}". Don't repeat it or carry on from where you stopped. Answer what they say now, and if it corrects you, take the correction plainly and go on from it.`;
}

/**
 * Applies an interruption to the chat (the turn in it already called off and done). Returns what she
 * was heard saying, or null when there was no reply of hers to cut.
 */
export function applyInterrupt(deps: { db: Db; liveSpeech: Pick<LiveSpeech, "stop" | "forget" | "messageFor">; forgetAudio?: (messageIds: string[]) => void }, threadId: string, interrupt: Interrupt): { heard: string; cut: boolean } | null {
  const { db, liveSpeech } = deps;
  liveSpeech.stop(interrupt.speechIds);
  const messages = db.listMessages(threadId);
  let at = -1;
  for (const id of interrupt.speechIds) {
    const messageId = liveSpeech.messageFor(id) ?? id;
    at = messages.findIndex((message) => message.id === messageId && message.role === "assistant");
    if (at >= 0) break;
  }
  if (at < 0) {
    // No id matched: her latest reply, if it's the newest thing in the chat's latest round.
    const lastOwner = messages.findLastIndex((message) => message.role === "user");
    at = messages.findIndex((message, index) => index > lastOwner && message.role === "assistant");
  }
  if (at < 0) return null;
  const target = messages[at]!;
  // Replies after hers in the same round (a roundtable, a summon) were never heard.
  const nextOwner = messages.findIndex((message, index) => index > at && message.role === "user");
  const unheard = messages.slice(at + 1, nextOwner < 0 ? messages.length : nextOwner).filter((message) => message.role === "assistant");
  const heard = cutAtBoundary(target.content, interrupt.heardText);
  const cut = heard !== target.content.trim();
  const gone: Message[] = [...unheard];
  if (!heard) gone.unshift(target);
  else if (cut) {
    const sentences = parseReply(heard).sentences.map((sentence) => ({ ...sentence, emotion: (target.emotion ?? sentence.emotion) as typeof sentence.emotion }));
    db.cutMessage(target.id, heard, JSON.stringify(sentences));
  }
  db.deleteMessages(gone.map((message) => message.id));
  // Its audio was of the whole reply: a replay renders what's kept.
  const changed = [...(cut ? [target.id] : []), ...gone.map((message) => message.id)];
  liveSpeech.forget(changed);
  deps.forgetAudio?.(changed);
  return { heard, cut };
}
