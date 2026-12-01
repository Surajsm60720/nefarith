import type { MemoryDirective } from "./agents.ts";
import type { MemoryKind } from "./memory-store.ts";

/**
 * The hub, not the model, decides whether a companion's memory line is saved
 * now or waits for the owner's OK. These rules are deterministic so a voice
 * session behaves the same every time.
 */

/** "can you remember …?", "I want you to remember …": a request even as a question. */
const POLITE_ASK = /\b(?:can|could|would|will) you (?:please |pls )?remember\b|\b(?:want|need) you to remember\b/;
/** Who's doing the remembering right before the word: "I remember", "do you remember". */
const REMEMBERING_SUBJECT = /\b(?:i|we|you|they|he|she|do|did|does|you'd|i'd|i'll|we'll)\s+(?:still\s+|even\s+|really\s+|also\s+)?$/;
const NEGATED = /\b(?:don't|dont|do not|didn't|never|not|can't|cannot|won't|wouldn't|no need to)\s+(?:\w+\s+)?$/;
/** "remember to …" is a reminder request, "remember when …" is reminiscing, "remember me?" is a question. */
const NOT_A_FACT_AFTER = /^\s+(?:to|when|how|where|what|who|why|if|whether|me)\b/;
const JP_ASK = /(?:覚え|おぼえ)(?:とい|ておい)て|(?:覚え|おぼえ)て(?=ね|よ|ください|ほしい|欲しい|くれ|[。！!、\s]|$)/;

/**
 * The owner asked for something to be kept this turn: "remember I like
 * jazz", "can you remember that?", 覚えて, 覚えといて. Not questions or
 * negations ("do you remember Kyoto?", "I don't remember", 覚えてる？,
 * 覚えてない), and not "remember to …", which asks for a reminder, not a memory.
 */
export function ownerAskedToRemember(text: string): boolean {
  const lower = text.toLowerCase().replace(/[’‘]/g, "'").trim();
  if (JP_ASK.test(lower)) return true;
  const polite = POLITE_ASK.test(lower);
  if (/[?？]\s*$/.test(lower) && !polite) return false;
  for (const match of lower.matchAll(/\bremember\b/g)) {
    const before = lower.slice(0, match.index);
    const after = lower.slice(match.index + match[0].length);
    if (NEGATED.test(before)) continue;
    if (REMEMBERING_SUBJECT.test(before) && !/\b(?:can|could|would|will) you (?:please |pls )?$|\bto $/.test(before)) continue;
    if (NOT_A_FACT_AFTER.test(after)) continue;
    return true;
  }
  return false;
}

/** The owner says something is finished, so a `done <id>` line may close a task. */
export function ownerSaysDone(text: string): boolean {
  const lower = text.toLowerCase().replace(/[’‘]/g, "'").trim();
  if (/[?？]\s*$/.test(lower)) return false;
  if (/\b(?:not|isn't|aren't|wasn't|haven't|hasn't|didn't|never)\b[^.!]*\b(?:done|finished|complete|completed|sorted)\b|まだ|終わってない|できてない|済んでない/.test(lower)) {
    return false;
  }
  return /\b(?:done|finished|finally finished|complete|completed|did it|sorted|wrapped up|taken care of|handled|crossed off)\b|終わった|終わりました|終わったよ|できた|できました|済んだ|済みました|完了|片付いた/.test(lower);
}

/** Words that turn a correction around: "that's not wrong", "don't change that". */
const CORRECTION_NEGATED = /\b(?:not|never|don't|dont|do not|didn't|didnt|no need to|wouldn't|wouldnt|won't|wont|nothing's|nothing is|isn't|isnt|wasn't|wasnt)\s+(?:\w+\s+){0,1}$/;
/** Reported speech: "he said that's wrong" is someone else's verdict, not a correction for her. */
const REPORTED = /\b(?:said|says|say|thinks|think|thought|told me|tells me|reckons)\s+$/;
const EN_CORRECTIONS: RegExp[] = [
  // "that's wrong", "that is not right", "it's incorrect", "that's not true any more"
  /\b(?:that's|thats|that is|it's|its|it is|this is|that was|that one's)\s+(?:all\s+|just\s+|totally\s+|completely\s+|a\s+bit\s+|kind of\s+)?(?:wrong|incorrect|not right|not true|not correct|out of date|mistaken)\b/,
  // "you got it wrong", "you've got that wrong", "you remembered it wrong", "you misremembered"
  /\byou(?:'ve|\s+have)?\s+(?:got|gotten|remembered|heard|saved|written|wrote|noted)\s+(?:it|that|this|me|my\s+[\w']+(?:\s+[\w']+)?)\s+wrong\b/,
  /\byou\s+(?:misremembered|misheard|mixed (?:it|that|them) up)\b/,
  /\byou(?:'re|\s+are)\s+wrong\s+about\b/,
  // "not March, it's April", "No, not Tuesday — Thursday"
  /(?:^|[.!;]\s*)(?:no[,.!]?\s+)?(?:it's\s+|its\s+|it\s+is\s+|it\s+was\s+)?not\s+(?!sure\b|really\b|now\b|yet\b|today\b|bad\b|much\b|so\b|too\b|very\b|that\s+bad\b|quite\s+yet\b|\w+ing\b)[^,.;!?—–-]{1,30}[,;—–-]+\s*(?:it's|its|it\s+is|it\s+was|i'm|i\s+am|my|she's|he's|they're)\b/,
  // "No, it's April", "No — my sister is Meera"
  /^(?:no|nope|nah)[\s,.!—–-]+(?:it's|its|it\s+is|it\s+was|my|i'm|i\s+am|i\s+said)\s+(?!fine\b|ok\b|okay\b|alright\b|all\s+right\b|all\s+good\b|good\b|cool\b|nothing\b|not\s+a\s+big\b|no\s+big\b|no\s+problem\b|done\b|late\b)/,
  // "I said Thursday, not Tuesday", "I meant Meera, not Mira"
  /\bi\s+(?:said|meant|told\s+you)\s+[^.?!]{1,40}?,?\s+not\s+\w/,
  /\b(?:that's|thats|that\s+is)\s+not\s+what\s+i\s+(?:said|meant|told\s+you)\b/,
  /\bi\s+never\s+said\s+that\b/,
  // "change that", "correct that", "update it to …", "fix that please"
  /\b(?:change|correct|update|fix)\s+(?:that|it|this)(?=\s*(?:$|[.!,;:—–-]|please\b|to\b|for\s+me\b|in\s+your\s+memory\b))/,
  // A one-word verdict: "Wrong.", "Nope, wrong!"
  /^(?:(?:no|nope|nah)[,.!\s]+)?wrong[.!]*$/,
];
const EN_CORRECTION_QUESTION_OK = /\b(?:can|could|would|will)\s+you\s+(?:please\s+)?(?:change|correct|update|fix)\s+(?:that|it|this)\b/;
const JP_CORRECTIONS: RegExp[] = [
  // 違う, 違います, いや違うよ: as a verdict, not 違う店 ("a different shop").
  /(?:^|[、。！!\s]|いや|いえ|ううん)(?:ちが|違)(?:う|います|うよ|うね|うって|うわ|いますよ)(?=$|[、。！!…〜ー\s])/,
  // 間違ってる, 間違っています, 間違えてる: not 間違ってない, not 間違いない ("no doubt").
  /間違(?:って|え(?:て|てる|ている|ています))(?!ない|ません|なかった|なく)/,
  /間違い(?:だ|です|だよ|ですよ)/,
  /そうじゃない(?:よ|です|って)?(?=$|[、。！!\s])/,
  /訂正(?:して|しといて|しておいて|お願い)/,
];
const JP_CORRECTION_NEGATED = /間違ってない|間違っていない|間違ってません|違わない|間違いない|間違いなく/;

/**
 * The owner says something the house remembers is wrong ("that's wrong",
 * "not March, it's April", "you got it wrong", 違う, 間違ってる), so a
 * `fix #<id>` line may correct it. False alarms matter more than misses: a
 * missed correction can be said again, a wrong one silently rewrites memory.
 */
export function ownerCorrects(text: string): boolean {
  const lower = text.toLowerCase().replace(/[’‘]/g, "'").trim();
  if (!lower) return false;
  // Each sentence on its own: a question ("is that wrong?") asks, it doesn't correct.
  const sentences = lower.match(/[^.!?。！？\n]+[.!?。！？]*/g) ?? [lower];
  for (const raw of sentences) {
    const sentence = raw.trim();
    const asks = /[?？]$/.test(sentence);
    if (/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u.test(sentence)) {
      // 違うの？ / 違うか: asking, even without a question mark.
      if (asks || /(?:違う|違います)(?:の|か)$/.test(sentence)) continue;
      if (JP_CORRECTION_NEGATED.test(sentence)) continue;
      if (JP_CORRECTIONS.some((pattern) => pattern.test(sentence))) return true;
      continue;
    }
    if (asks) {
      if (EN_CORRECTION_QUESTION_OK.test(sentence) && !CORRECTION_NEGATED.test(sentence.slice(0, sentence.search(EN_CORRECTION_QUESTION_OK)))) return true;
      continue;
    }
    for (const pattern of EN_CORRECTIONS) {
      const match = pattern.exec(sentence);
      if (!match) continue;
      const before = sentence.slice(0, match.index + (match[0].length - match[0].trimStart().length));
      if (CORRECTION_NEGATED.test(before) || REPORTED.test(before)) continue;
      return true;
    }
  }
  return false;
}

/**
 * The reply ends by asking whether to keep something ("Want me to remember
 * that?"): the last question in it is about remembering, keeping or saving.
 */
export function asksToRemember(reply: string): boolean {
  const text = reply.replace(/\[emotion:[a-z]+\]/gi, "");
  const questions = text.match(/[^.!?。！？\n]*[?？]/g);
  const last = questions?.at(-1);
  if (!last) return false;
  return /\b(?:remember|keep|save|note|write (?:it|that|this) down|hold on to)\b|覚え|おぼえ|メモ|保存/i.test(last);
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
const FILLER = new Set(["um", "uh", "mm", "hmm", "well", "please", "pls", "thanks", "thank", "you"]);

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
];
/** A keep-it phrase turns a leading "no" into "no, don't drop it": "no, keep it", "no no, remember it". */
const KEEP_PHRASES = ["keep it", "keep that", "keep this", "remember it", "remember that", "remember this", "save it", "save that", "save this"];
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
  "oh",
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
  /^(?:(?:うん|うんうん|はい|ええ|いいよ|いいね|いいですよ|もちろん|ぜひ|よろしく(?:ね|お願いします)?|お願い(?:します|ね)?|おねがい(?:します)?|(?:それ|これ)?(?:覚え|おぼえ)(?:て|ておいて|といて)(?:ね|よ|ください)?|(?:それ|これ)?保存して(?:ね|ください)?|ok|okay|yes)(?:ー|〜)*)+$/;
/** Dismissive or doubtful, not an OK: はいはい, そう. */
const JP_NOT_YES = /^(?:はい){2,}|^そう/;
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
      .replace(/\ball right\b/g, "alright")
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
  // "Yes?" and はい？ are asking back, not answering.
  if (/[?？]\s*$/.test(trimmed)) return null;
  if (/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u.test(trimmed)) {
    const compact = trimmed
      .toLowerCase()
      .replace(JP_NAMES, "")
      .replace(/[\s\p{P}\p{S}]/gu, "");
    if (!compact || compact.length > 24) return null;
    if (JP_NO.test(compact)) return "no";
    if (JP_NOT_YES.test(compact)) return null;
    if (JP_YES.test(compact)) return "yes";
    return null;
  }
  const tokens = words(trimmed);
  if (!tokens.length || tokens.length > ASCII_ANSWER_MAX_WORDS) return null;
  const joined = ` ${tokens.join(" ")} `;
  // Sarcasm reads as yes word by word.
  if (/ (?:yeah|yes|sure) right | oh sure | sure sure /.test(joined)) return null;
  const dontForget = /(?:don't|dont|do not|never) forget /.test(joined);
  const keepIt = KEEP_PHRASES.some((phrase) => new RegExp(`(?<!(?:don't|dont|not|never) )${phrase} `).test(joined));
  if (dontForget || keepIt) {
    const allowed = (word: string) => YES_VOCAB.has(word) || ["no", "nah", "nope", "don't", "dont", "do", "not", "never", "forget"].includes(word);
    return tokens.every(allowed) ? "yes" : null;
  }
  const negative = tokens.some((word) => NO_WORDS.has(word)) || containsPhrase(tokens, NO_PHRASES);
  if (negative) return tokens.every((word) => NO_VOCAB.has(word)) ? "no" : null;
  const positive = tokens.some((word) => YES_WORDS.has(word)) || containsPhrase(tokens, YES_PHRASES);
  if (positive && tokens.every((word) => YES_VOCAB.has(word))) return "yes";
  return null;
}
