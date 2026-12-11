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
 * Only a session that may see the chat's private things may send it (app.ts `interruptFor`); the
 * stored reply is only ever cut, never replaced with the client's words.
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

/** Chars that carry no sound: tags (`<laugh>`, `[happy]`), punctuation and spaces. Matching ignores them and case. */
const TAG = /<[^>]{0,40}>|\[[^\]]{0,40}\]/g;
const SOUNDED = /[\p{L}\p{N}]/u;
/** Punctuation a heard word runs into without a sound: kept with it. */
const SILENT_AFTER = /^[.!?…。！？、，,;:'"”’)\]」』）]/u;

/** `text` with only its sounded characters, lowercased, and where each came from in `text`. */
function sounded(text: string): { chars: string[]; at: number[] } {
  const chars: string[] = [];
  const at: number[] = [];
  const tags: Array<[number, number]> = [...text.matchAll(TAG)].map((match) => [match.index!, match.index! + match[0].length]);
  let tag = 0;
  for (let index = 0; index < text.length; ) {
    while (tag < tags.length && tags[tag]![1] <= index) tag += 1;
    if (tag < tags.length && tags[tag]![0] <= index) {
      index = tags[tag]![1];
      continue;
    }
    const char = String.fromCodePoint(text.codePointAt(index)!);
    if (SOUNDED.test(char)) {
      for (const part of char.normalize("NFKC").toLowerCase()) {
        chars.push(part);
        at.push(index + char.length);
      }
    }
    index += char.length;
  }
  return { chars, at };
}

/** How far apart heard words may be from the stored ones and still count: a few characters, ~15% of a long clip. */
const slack = (heardLength: number) => Math.min(200, Math.ceil(heardLength * 0.15) + 2);

/**
 * Where `heard` ends in `full`: the end of the prefix of `full` it lines up with (banded edit distance,
 * sounded characters only), or null when it doesn't line up within `slack`. Ties go to the longer prefix.
 */
function alignPrefix(full: string[], heard: string[]): { end: number } | null {
  const m = heard.length;
  const n = full.length;
  const band = slack(m);
  const INF = 1 << 30;
  let previous = new Int32Array(n + 1).fill(INF);
  for (let j = 0; j <= Math.min(n, band); j += 1) previous[j] = j;
  for (let i = 1; i <= m; i += 1) {
    const current = new Int32Array(n + 1).fill(INF);
    const from = Math.max(0, i - band);
    const to = Math.min(n, i + band);
    if (from === 0) current[0] = i;
    for (let j = Math.max(1, from); j <= to; j += 1) {
      const same = heard[i - 1] === full[j - 1] ? 0 : 1;
      current[j] = Math.min(previous[j - 1]! + same, previous[j]! + 1, current[j - 1]! + 1);
    }
    previous = current;
  }
  let best = INF;
  let end = -1;
  for (let j = 0; j <= n; j += 1) {
    if (previous[j]! <= best) {
      best = previous[j]!;
      end = j;
    }
  }
  return end >= 0 && best <= band ? { end } : null;
}

/**
 * What they heard of `full`, cut back to the last sentence or clause boundary inside it (or the last whole
 * word), ending with CUT_MARK. `full` itself when they heard all of it; "" when nothing.
 *
 * Only ever a cut of the stored reply: `heardText` (the client's words) is matched against it ignoring
 * case, punctuation, tags and spacing, with a little slack for small differences, and never kept itself.
 * Null when it doesn't line up with the start of the reply: the caller leaves the reply as it is.
 */
export function cutAtBoundary(full: string, heardText: string): string | null {
  const heard = sounded(heardText).chars;
  if (!heard.length) return "";
  const stored = sounded(full);
  const aligned = alignPrefix(stored.chars, heard);
  if (!aligned) return null;
  // Heard through the last sounded character: all of it.
  if (aligned.end >= stored.chars.length) return full.trim();
  if (aligned.end === 0) return "";
  let end = stored.at[aligned.end - 1]!;
  while (end < full.length && SILENT_AFTER.test(full.slice(end, end + 1))) end += 1;
  const said = full.slice(0, end);
  let cut = lastMatchEnd(said, SENTENCE_END);
  if (cut <= 0) cut = lastMatchEnd(said, CLAUSE_END);
  // Heard right up to the end of a word followed by more: keep the whole words.
  if (cut <= 0 && /\s/.test(said.trim())) cut = /\s/.test(full[end] ?? " ") ? said.length : said.trimEnd().lastIndexOf(" ");
  if (cut <= 0) cut = said.length;
  const kept = said.slice(0, cut).replace(/[\s,;:、，；：—–]+$/u, "").trim();
  return kept ? `${kept}${CUT_MARK}` : "";
}

/** Her next reply's line: they cut her off, and what they heard (of her stored reply; null when that isn't known). */
export function interruptedNote(heard: string | null): string {
  if (heard === null) {
    return "[context] They cut you off while you were talking. Don't repeat what you were saying or carry on from where you stopped. Answer what they say now, and if it corrects you, take the correction plainly and go on from it.";
  }
  if (!heard) {
    return "[context] They cut you off before you'd said anything. Answer what they say now; don't repeat what you were going to say.";
  }
  const tail = heard.length > 240 ? `…${heard.slice(-240)}` : heard;
  return `[context] They cut you off while you were talking; they heard only: "${tail}". Don't repeat it or carry on from where you stopped. Answer what they say now, and if it corrects you, take the correction plainly and go on from it.`;
}

/**
 * Applies an interruption to the chat (the turn in it already called off and done). Returns what she
 * was heard saying (null: it didn't line up, so nothing was changed), or null when no reply of hers
 * in the chat's latest round was named.
 *
 * Only replies of the latest round (after the chat's last owner message) named in `speechIds` (live speech
 * ids or message ids) are touched: the first of them is cut to what was heard, the later ones (queued,
 * never heard) are removed. Heard nothing: the named ones are removed. Removing a reply removes only the
 * memory proposals still waiting on it (db.ts `deleteMessages`); kept memories stay, unlinked.
 */
export function applyInterrupt(deps: { db: Db; liveSpeech: Pick<LiveSpeech, "stop" | "forget" | "messageFor">; forgetAudio?: (messageIds: string[]) => void }, threadId: string, interrupt: Interrupt): { heard: string | null; cut: boolean } | null {
  const { db, liveSpeech } = deps;
  liveSpeech.stop(interrupt.speechIds);
  const messages = db.listMessages(threadId);
  const lastOwner = messages.findLastIndex((message) => message.role === "user");
  const round = messages.slice(lastOwner + 1).filter((message) => message.role === "assistant");
  const named: Message[] = [];
  for (const id of interrupt.speechIds) {
    const messageId = liveSpeech.messageFor(id) ?? id;
    const found = round.find((message) => message.id === messageId);
    if (found && !named.includes(found)) named.push(found);
  }
  const target = named[0];
  if (!target) return null;
  const heard = cutAtBoundary(target.content, interrupt.heardText);
  if (heard === null) return { heard: null, cut: false };
  const cut = heard !== "" && heard !== target.content.trim();
  // Named replies after the cut one, in the chat's order, were queued and never heard.
  const unheard = named.filter((message) => message !== target && messages.indexOf(message) > messages.indexOf(target));
  const gone: Message[] = heard ? unheard : named;
  if (cut) {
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
