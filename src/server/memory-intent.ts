import type { MemoryDirective } from "./agents.ts";
import type { MemoryKind } from "./memory-store.ts";

/**
 * The hub, not the model, decides whether a companion's memory line is saved
 * now or waits for the owner's OK. These rules are deterministic so a voice
 * session behaves the same every time.
 */

/** The owner asked for something to be kept this turn: "remember", 覚えて, 覚えといて. */
export function ownerAskedToRemember(text: string): boolean {
  return /\bremember\b/i.test(text) || /覚えて|覚えと|おぼえて|おぼえと/.test(text);
}

/** How a memory line is saved: house work and owner-asked lines now, the rest as proposals. */
export function savePlanFor(
  line: MemoryDirective,
  ownerAsked: boolean,
): { kind: MemoryKind; status: "active" | "proposed"; key: string | null } {
  const kind: MemoryKind = line.kind ?? (line.key ? "preference" : "fact");
  const key = kind === "preference" ? line.key : null;
  if (line.propose) return { kind, status: "proposed", key };
  if (kind === "task" || kind === "development") return { kind, status: "active", key };
  return { kind, status: ownerAsked ? "active" : "proposed", key };
}

/** Cast names and nicknames, so "yes please Ellie" still reads as a plain yes. */
const NAMES = new Set(["nef", "nefarith", "yuri", "capella", "ellie", "amethyst", "amy", "sonora", "sunny"]);
const JP_NAMES = /(?:ネファリス|ネフ|ユリ|カペラ|エリー|アメジスト|エイミー|ソノラ|サニー)(?:さん|ちゃん)?/g;

/** Words that may sit around a yes or a no without changing it. */
const FILLER = new Set(["oh", "um", "uh", "mm", "hmm", "well", "please", "pls", "thanks", "thank", "you"]);

const YES_WORDS = new Set(["yes", "yeah", "yep", "yup", "yea", "ya", "sure", "ok", "okay", "alright", "please", "absolutely", "definitely", "certainly"]);
const YES_PHRASES = [
  "go ahead",
  "do it",
  "go for it",
  "remember it",
  "remember that",
  "remember this",
  "save it",
  "save that",
  "keep it",
  "keep that",
  "of course",
  "sounds good",
  "all right",
];
/** Every word a short yes may contain. */
const YES_VOCAB = new Set([
  ...YES_WORDS,
  ...FILLER,
  ...YES_PHRASES.flatMap((phrase) => phrase.split(" ")),
  "that's",
  "fine",
  "good",
  "great",
  "cool",
  "thing",
]);

const NO_WORDS = new Set(["no", "nope", "nah", "don't", "dont"]);
const NO_PHRASES = ["do not", "forget it", "forget that", "never mind", "no need", "not really", "rather not", "no thanks"];
const NO_VOCAB = new Set([
  ...NO_WORDS,
  ...FILLER,
  ...NO_PHRASES.flatMap((phrase) => phrase.split(" ")),
  "remember",
  "save",
  "keep",
  "it",
  "that",
  "this",
  "i'd",
  "need",
  "to",
  "bother",
  "actually",
  "sorry",
]);

const JP_YES =
  /^(?:(?:うん|うんうん|はい|ええ|そう|いいよ|いいね|いいですよ|もちろん|ぜひ|よろしく(?:ね|お願いします)?|お願い(?:します|ね)?|おねがい(?:します)?|(?:それ|これ)?(?:覚え|おぼえ)(?:て|ておいて|といて)(?:ね|よ|ください)?|(?:それ|これ)?保存して(?:ね|ください)?|ok|okay|yes)(?:ー|〜)*)+$/;
const JP_NO =
  /^(?:(?:いやいい(?:よ|です)?|いや|いいえ|いえ|ううん|いらない|いらん|いらないよ|やめて|やめとく|大丈夫です?|結構です|(?:覚え|おぼえ)なくて(?:いい|大丈夫)(?:よ|です)?|だめ|ダメ|ごめん|no)(?:ー|〜)*)+$/;

const ASCII_ANSWER_MAX_WORDS = 8;

function words(text: string): string[] {
  return (
    text
      .toLowerCase()
      .replace(/[’‘`]/g, "'")
      // Transcribers write the murmured yes many ways.
      .replace(/\b(?:mm+-?hm+|uh-?huh|mhm+)\b/g, "yes")
      .match(/[a-z]+(?:'[a-z]+)?/g) ?? []
  ).filter((word) => !NAMES.has(word));
}

function containsPhrase(tokens: string[], phrases: string[]): boolean {
  const joined = ` ${tokens.join(" ")} `;
  return phrases.some((phrase) => joined.includes(` ${phrase} `));
}

/**
 * How the owner answered "want me to remember that?": a plain yes, a clear
 * no, or anything else (which leaves the proposal waiting). Only short
 * answers count; a yes inside a longer sentence is a new topic, not an OK.
 */
export function answerToProposal(text: string): "yes" | "no" | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u.test(trimmed)) {
    const compact = trimmed
      .toLowerCase()
      .replace(JP_NAMES, "")
      .replace(/[\s\p{P}\p{S}]/gu, "");
    if (!compact || compact.length > 24) return null;
    if (JP_NO.test(compact)) return "no";
    if (JP_YES.test(compact)) return "yes";
    return null;
  }
  const tokens = words(trimmed);
  if (!tokens.length || tokens.length > ASCII_ANSWER_MAX_WORDS) return null;
  const negative = tokens.some((word) => NO_WORDS.has(word)) || containsPhrase(tokens, NO_PHRASES);
  if (negative) return tokens.every((word) => NO_VOCAB.has(word)) ? "no" : null;
  const positive = tokens.some((word) => YES_WORDS.has(word)) || containsPhrase(tokens, YES_PHRASES);
  if (positive && tokens.every((word) => YES_VOCAB.has(word))) return "yes";
  return null;
}
