import type { ChangeKind } from "./types.ts";

/**
 * The owner's say-so for connector changes, read from their own words (the
 * same kind of check the Mac actions use, app-actions.ts `asksToOpen`).
 *
 * Asking: a sentence of their latest message tells her to make that kind of
 * change ("draft a reply to Sam", "add lunch tomorrow at 1", 「予定を入れて」),
 * or is a short yes to her offer of it ("Want me to add it?"). A question
 * ("anything new in my inbox?", "did my mom reply?", 「今日の予定は？」) never
 * asks for anything, and neither does a word that only names a change
 * ("the reply", "my schedule").
 * Standing: a request made a few messages back still counts while they add details, correct them
 * or say "try again" (`changesStanding`), until it's done, declined or replaced.
 * Yes: their message after she read the change back is a clear yes, and
 * nothing else. "Yes, but at 11" is a change, not a yes; so is anything
 * longer than a short answer.
 */

/** Words that may open a request before its verb: fillers, a polite "can you", her name. */
const EN_LEAD = String.raw`(?:(?:ok(?:ay)?|hey|hi|so|now|also|and|then|please|pls|plz|just|oh|um+|uh+|right|alright|yeah|yes|yep|sure|actually|quickly|kindly|maybe|go ahead and|can you|could you|would you|will you|can u|could u|you can|you could|i want you to|i'd like you to|i would like you to|i need you to|help me|let'?s|let us)[\s,]+)*`;

/** Not to the owner: "reply to me with…", "write back to me" are her answering them, not a draft. */
const NOT_ME = String.raw`(?!\s+(?:to\s+)?(?:me|us)\b)`;

/** Each kind's verbs, right where a request puts them (after the lead). */
const EN_VERBS: Record<ChangeKind, RegExp> = {
  draft: new RegExp(
    String.raw`^${EN_LEAD}(?:draft|compose|write\s+(?:up\s+)?(?:(?:a|an|the|my)\s+)?(?:(?:quick|short|polite|nice)\s+)?(?:reply|response|email|e-mail|mail|message|answer|note\s+back)|write\s+(?:back\s+)?to${NOT_ME}|write\s+back${NOT_ME}|reply\s+(?:back\s+)?to${NOT_ME}|reply\s+back${NOT_ME}|respond\s+to${NOT_ME}|answer\s+(?!(?:me|us)\b)\S+(?:\s+\S+){0,3}\s+(?:saying|with)|(?:prepare|start)\s+(?:a|an)\s+(?:reply|draft|email|response))\b`,
    "i",
  ),
  add: new RegExp(
    String.raw`^${EN_LEAD}(?:(?:add|schedule|book|pencil\s+in|block\s+(?:off|out))\b|(?:put|create|make|set\s+up|stick|plan)\b(?=.*\b(?:calendar|diary|schedule|event|meeting|appointment)\b))`,
    "i",
  ),
  edit: new RegExp(
    String.raw`^${EN_LEAD}(?:(?:move|reschedule|change|rename|retitle|edit|update|shift|push|bump|postpone|delay|extend|shorten)\b|make\s+(?:it|that|the\s+\S+)\s+(?:earlier|later|longer|shorter|all[- ]day)\b)`,
    "i",
  ),
  delete: new RegExp(
    String.raw`^${EN_LEAD}(?:(?:delete|remove|cancel|clear|scrap|erase|trash)\b|get\s+rid\s+of\b|take\s+.{1,60}\s+off\s+(?:my|the)\s+(?:calendar|schedule|diary)\b)`,
    "i",
  ),
};

/**
 * An add, edit or delete is about the calendar only when the clause names an event or a time:
 * "add lunch with Sam at 1", "cancel my 3pm", "move the standup to 10". "Book recommendations
 * please", "Change the subject", "Clear your head" and "Remove the onion from the recipe" don't.
 */
const EN_EVENTISH = new RegExp(
  [
    String.raw`\b(?:calendar|diary|schedule|agenda|events?|meetings?|appointments?|appt|calls?|lunch|dinner|breakfast|brunch|coffee|drinks|standup|stand-up|sync|1:1|one-on-one|session|class|lesson|reservation|party|dentist|doctor|checkup|check-up|interview|flight|trip|gym|workout|birthday|anniversary|deadline|demo|catch-?up|haircut|practice|concert|webinar|presentation|holiday|vacation|shift|booking|invite)\b`,
    String.raw`\b(?:today|tonight|tomorrow|noon|midnight|morning|afternoon|evening|weekend|next\s+(?:week|month)|(?:mon|tues|wednes|thurs|fri|satur|sun)day|mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun|jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b`,
    String.raw`\b\d{1,2}(?::\d{2})?\s*(?:am|pm|a\.m\.|p\.m\.)|\b\d{1,2}:\d{2}\b|\b(?:at|to|from|until|till|by)\s+\d{1,2}\b|\b\d{1,2}(?:st|nd|rd|th)\b|o'clock`,
    String.raw`[“"][^”"]{1,200}[”"]`,
  ].join("|"),
  "i",
);
const JP_EVENTISH = /予定|カレンダー|会議|ミーティング|イベント|約束|アポ|打ち合わせ|面談|面接|歯医者|病院|ランチ|ディナー|飲み会|誕生日|締め切り|締切|\d+時|明日|今日|明後日|あさって|来週|今週|曜日|午前|午後|\d+日|\d+:\d+|「[^」]+」/;
/** "add nothing", "don't change anything": nothing to do. */
const NOTHING = /\b(?:nothing|anything)\b/i;

/** Opens a question: "what…", "did…", "any…", "is there…". A polite "can you …" is a request, read on. */
const EN_QUESTION = /^(?:what|what's|whats|when|where|who|whom|whose|why|how|which|did|didn't|do|does|doesn't|don't|is|isn't|are|aren't|was|wasn't|were|has|hasn't|have|haven't|had|any|anything|anyone|should|shall|may|might|must|am)\b/i;
const EN_POLITE = /^(?:(?:ok(?:ay)?|hey|so|and|also|please|pls|oh|actually)[\s,]+)*(?:can|could|would|will)\s+(?:you|u)\b/i;

/** Japanese: each kind's request forms (て-form or お願い); a word alone, like 返信 or 予定, isn't one. */
const JP_VERBS: Record<ChangeKind, RegExp> = {
  draft: /下書き(?:して|しといて|しておいて|を(?:作|つく|書|か)(?:って|いて)|お願い|を?頼む)|(?:返信|返事|メール)を?(?:書いて|かいて|作って|つくって|して|お願い)/,
  add: /(?:入れて|いれて|入れといて|入れておいて|追加して|追加しといて|追加お願い|登録して|登録お願い)/,
  edit: /(?:変更して|変更お願い|変えて|かえて|移動して|ずらして|動かして|直して|リスケして)/,
  delete: /(?:消して|けして|消しといて|消しておいて|削除して|削除お願い|キャンセルして|取り消して)/,
};
const JP_NOT = /ないで|なくて|ほしくない|欲しくない|しないで|いらない|やめて/;
const JP_QUESTION_WORD = /何|なに|なん|いつ|どこ|誰|だれ|どう|なぜ|どれ|どの|ある[？?]?$/;
/** 「追加してくれる？」「入れてもらえますか」: a request, though it ends like a question. */
const JP_POLITE = /[てで](?:くれ|くださ|もらえ|ほし|欲し)/;

const hasJapanese = (text: string) => /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u.test(text);

/** The message's sentences; each is judged alone, so "What's on today? Add lunch at 1." asks for the add. */
function sentences(text: string): string[] {
  return text
    .replace(/[’‘]/g, "'")
    .split(/(?<=[.!?])\s+|(?<=[。！？])\s*|\n+|;\s*/)
    .map((part) => part.trim())
    .filter(Boolean);
}

/** A sentence's clauses: "Thanks, and add lunch at 1" → "Thanks", "add lunch at 1". */
const clauses = (sentence: string) =>
  sentence
    .split(/\s*,\s*|\s+(?=(?:and|then|also|but)\s)/i)
    .map((part) => part.replace(/^(?:and|then|also|but)\s+/i, "").trim())
    .filter(Boolean);

function enKinds(sentence: string): ChangeKind[] {
  const polite = EN_POLITE.test(sentence);
  // A question asks for information, never a change; "can you add…?" is still a request.
  if (!polite && (/\?\s*$/.test(sentence) || EN_QUESTION.test(sentence))) return [];
  // Her name in front: "Nef, add lunch at 1."
  const body = sentence.replace(/^[A-Z][\p{L}'-]{1,20},\s+/u, "").replace(/[.!?]+\s*$/, "");
  const found = new Set<ChangeKind>();
  for (const clause of clauses(body)) {
    if (NOTHING.test(clause)) continue;
    for (const kind of Object.keys(EN_VERBS) as ChangeKind[]) {
      if (EN_VERBS[kind].test(clause) && (kind === "draft" || EN_EVENTISH.test(clause))) found.add(kind);
    }
  }
  return [...found];
}

function jpKinds(sentence: string): ChangeKind[] {
  const compact = sentence.replace(/\s+/g, "");
  if (JP_NOT.test(compact)) return [];
  const polite = JP_POLITE.test(compact);
  if (!polite && (/[?？]$/.test(compact) || /(?:か|かな|の)[。]?$/.test(compact) || JP_QUESTION_WORD.test(compact))) return [];
  const eventish = JP_EVENTISH.test(compact);
  return (Object.keys(JP_VERBS) as ChangeKind[]).filter((kind) => JP_VERBS[kind].test(compact) && (kind === "draft" || eventish));
}

/** The kinds of change a message tells her to make, in English or Japanese. */
export function requestedKinds(text: string): ChangeKind[] {
  const found = new Set<ChangeKind>();
  for (const sentence of sentences(text)) {
    for (const kind of hasJapanese(sentence) ? jpKinds(sentence) : enKinds(sentence)) found.add(kind);
  }
  return [...found];
}

/** Her reply offered to do something ("Want me to draft a reply?", "Shall I add it?", 「追加しようか？」). */
const EN_OFFER = /\b(?:want me to|should i|shall i|do you want me to|would you like me to|i can|i could)\s+(.+)$/i;
const JP_OFFER = /しようか|しましょうか|しておこうか|しとこうか|する[？?]|します[か？?]/;
const JP_OFFER_KINDS: Record<ChangeKind, RegExp> = {
  draft: /下書き|返信|返事/,
  add: /追加|入れ|登録/,
  edit: /変更|変え|移動|ずら|直/,
  delete: /削除|消|キャンセル|取り消/,
};

/** The kinds of change her reply offered. */
export function offeredKinds(reply: string): ChangeKind[] {
  const found = new Set<ChangeKind>();
  for (const sentence of sentences(reply)) {
    if (hasJapanese(sentence)) {
      if (JP_OFFER.test(sentence)) for (const kind of Object.keys(JP_OFFER_KINDS) as ChangeKind[]) if (JP_OFFER_KINDS[kind].test(sentence)) found.add(kind);
      continue;
    }
    const offer = EN_OFFER.exec(sentence);
    if (!offer) continue;
    const rest = offer[1]!.replace(/[?.!]+\s*$/, "");
    for (const clause of clauses(rest)) {
      for (const kind of Object.keys(EN_VERBS) as ChangeKind[]) if (EN_VERBS[kind].test(clause)) found.add(kind);
    }
  }
  return [...found];
}

/** A short, plain yes, with nothing changed or added. */
const EN_YES_WORDS = new Set([
  "yes", "yeah", "yep", "yup", "yea", "ya", "sure", "ok", "okay", "alright", "absolutely", "definitely", "certainly", "please", "pls",
  "do", "it", "go", "ahead", "for", "that's", "thats", "fine", "good", "great", "perfect", "correct", "right", "sounds", "confirm", "confirmed",
  "thanks", "thank", "you", "yes,", "now", "just", "send", "add", "make", "that", "one", "looks", "all", "set", "proceed", "thing", "save",
]);
/** At least one of these must be there: "that one" alone isn't a yes. */
const EN_YES_CORE = new Set(["yes", "yeah", "yep", "yup", "yea", "ya", "sure", "ok", "okay", "alright", "absolutely", "definitely", "certainly", "confirm", "confirmed", "proceed", "perfect", "correct"]);
const EN_YES_PHRASES = ["go ahead", "do it", "go for it", "sounds good", "looks good", "that's right", "thats right", "send it", "add it", "save it", "sure thing"];
/** Soft words that are a yes alone ("ok", "sure") but, with thanks, close the subject ("ok thanks", "sure, thanks"). */
const EN_SOFT_YES = new Set(["ok", "okay", "sure", "alright"]);
const EN_NO = /\b(?:no|nope|nah|not|don't|dont|do not|never|stop|cancel|wait|hold on|hang on|but|instead|change|actually|rather|except|only if|unless|later|maybe|hmm+|wrong)\b/i;

// Bare いいです can mean "no, thanks"; いいですよ is a yes.
const JP_YES =
  /^(?:(?:うん|うんうん|はい|ええ|いいよ|いいね|いいですよ|お願い(?:します|ね)?|おねがい(?:します)?|よろしく(?:ね|お願いします)?|どうぞ|やって|やっていいよ|進めて|すすめて|それで(?:いい|お願い)(?:よ|です|します)?|オッケー|おっけー|ok|okay|yes)(?:ー|〜)*)+$/;
const JP_NO = /いや|いいえ|ううん|やめ|だめ|ダメ|待って|まって|違う|ちがう|じゃなくて|でも|けど|変えて|やっぱり|キャンセル|取り消|いらない/;

const words = (text: string) =>
  text
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/[^\p{L}\p{N}'\s]/gu, " ")
    .split(/\s+/)
    .filter(Boolean);

/**
 * "yes" only for a clear, unchanged yes ("yes", "do it", "go ahead", 「はい」, 「お願い」).
 * "no" for a refusal, a wait or a change; null for anything else (unclear, a question, a new topic).
 * Both "no" and null cancel a pending change.
 */
export function confirmAnswer(text: string): "yes" | "no" | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  // "Yes?" asks back.
  if (/[?？]\s*$/.test(trimmed)) return null;
  if (hasJapanese(trimmed)) {
    const compact = trimmed.toLowerCase().replace(/[\s\p{P}\p{S}]/gu, "");
    if (JP_NO.test(compact)) return "no";
    // はいはい is brushing off, not agreeing.
    if (/^(?:はい){2,}/.test(compact)) return null;
    if (compact.length <= 16 && JP_YES.test(compact)) return "yes";
    return null;
  }
  if (EN_NO.test(trimmed.replace(/[’]/g, "'"))) return "no";
  const tokens = words(trimmed);
  if (!tokens.length || tokens.length > 8) return null;
  const joined = ` ${tokens.join(" ")} `;
  // "Yeah right" is sarcasm; "you sure" asks back, even without its question mark.
  if (/ (?:yeah|yes|sure) right | oh sure | you sure /.test(joined)) return null;
  const phrase = EN_YES_PHRASES.some((item) => joined.includes(` ${item} `));
  const strong = tokens.some((word) => EN_YES_CORE.has(word) && !EN_SOFT_YES.has(word));
  const core = tokens.some((word) => EN_YES_CORE.has(word)) || phrase;
  if (!strong && !phrase && tokens.some((word) => word === "thanks" || word === "thank")) return null;
  return core && tokens.every((word) => EN_YES_WORDS.has(word)) ? "yes" : null;
}

/**
 * The kinds of change the owner's latest message asks for: what it tells her to do, or, when it's a
 * clear yes to her last reply, what that reply offered.
 */
export function changesAsked(ownerText: string, previousReply?: string): ChangeKind[] {
  const asked = new Set(requestedKinds(ownerText));
  if (previousReply && confirmAnswer(ownerText) === "yes") for (const kind of offeredKinds(previousReply)) asked.add(kind);
  return [...asked];
}

/** The owner's latest message asks for a change of that kind (any kind, when none is named). */
export function asksForChange(ownerText: string, previousReply?: string, kind?: ChangeKind): boolean {
  const asked = changesAsked(ownerText, previousReply);
  return kind ? asked.includes(kind) : asked.length > 0;
}

/**
 * A request stands across the owner's follow-ups (6 Dec: "add a coffee tomorrow at 11" → the
 * friend's name → a correction → "try again" got "their latest message didn't ask you to add
 * anything"). Their latest message may add details, correct them, say "try again" or "go ahead",
 * or go to another companion: the kind they asked for a few messages back still counts until it's
 * done, declined ("no", "never mind", "cancel that"), or a newer request replaces it. Only the
 * owner's own messages count, never a tool result or a reply. The read-back and their very next
 * yes stay exactly as strict.
 */
/** How many of the owner's messages before the latest one a request may stand across. */
export const STANDING_MESSAGES = 6;
/** How long a request stands, from when they made it to their latest message. */
export const STANDING_MS = 15 * 60_000;

/** An owner timestamp more than this far ahead of the clock it's compared with is not believed. */
export const CLOCK_SKEW_MS = 60_000;

/**
 * One of the owner's earlier messages: its words, when (ms), the reply just before it (a yes may
 * answer its offer), and the companions who answered it, in order (a summon brings the next one on).
 */
export type OwnerLine = { text: string; at: number; replyBefore?: string; answeredBy?: readonly string[] };

/** Ends what they asked for, anywhere in the message. "Cancel that meeting" is a delete, not this. */
const EN_DECLINE = new RegExp(
  [
    String.raw`\bnever\s*mind\b`,
    String.raw`\bnvm\b`,
    String.raw`\bforget\s+(?:it|that|about\s+(?:it|that))\b`,
    String.raw`\bscratch\s+that\b`,
    String.raw`\bchanged\s+my\s+mind\b`,
    String.raw`\b(?:don't|dont|do\s+not)\s+worry(?:\s+about\s+(?:it|that))?\b`,
    String.raw`\bnot\s+needed\b`,
    String.raw`\bi'?ll\s+(?:do\s+it\s+myself|handle\s+it|do\s+it|sort\s+it(?:\s+out)?)\b`,
    String.raw`\b(?:cancel|drop|skip|leave)\s+(?:it|that|this)(?:\s+(?:then|please|for\s+now))?\s*(?:[.!,]|$)`,
    String.raw`\b(?:don't|dont|do\s+not)\s+(?:bother|do\s+(?:it|that)|add|schedule|book|change|move|edit|delete|remove|cancel|draft|send|make)\b`,
    String.raw`\b(?:i\s+)?(?:don't|dont|do\s+not)\s+(?:want|need)\s+(?:it|that|to)\b`,
    String.raw`\bno\s+need\b`,
    String.raw`\bnot\s+any\s*more\b`,
    String.raw`\blet's\s+not\b`,
    String.raw`\bhold\s+off\b`,
    // The whole message: "I'm good", "no, I'm good thanks", "cancel", "skip".
    String.raw`^(?:(?:no|nah|nope|oh|actually)[\s,]+)?i'?m\s+good(?:[\s,]+thanks?(?:\s+you)?)?$`,
    String.raw`^(?:just\s+)?(?:cancel|skip)(?:\s+(?:it|that|please))?$`,
  ].join("|"),
  "i",
);
/** A refusal that is the whole message: "no", "nope, thanks", "not now", "stop", "nah". */
const EN_DECLINE_WORDS = new Set(["no", "nope", "nah", "not", "now", "thanks", "thank", "you", "stop", "please", "it", "that", "ok", "okay", "oh", "um", "actually", "dont", "don't"]);
const EN_DECLINE_CORE = new Set(["no", "nope", "nah", "stop"]);
const JP_DECLINE = /やっぱり(?:いい|いらない|やめ)|やっぱなし|やめて|やめとく|やめよう|やめた|いらない|しなくていい|しないで|なしで|キャンセルで|取り消しで|もういい|^いいえ|^いや(?:$|[、,]|だ|です)|結構|大丈夫|^なし$/;

/** Trailing punctuation off, so "Cancel." and 「なし。」 meet the anchored forms. */
const bare = (text: string) => text.trim().replace(/[\s。．.!！?？…~〜ー]+$/u, "").trim();

/** The message ends what they asked for: a no, "never mind", "cancel that", 「やっぱりいい」. */
export function declines(text: string): boolean {
  const trimmed = bare(text.replace(/[’‘]/g, "'"));
  if (!trimmed) return false;
  if (hasJapanese(trimmed)) return JP_DECLINE.test(trimmed.replace(/\s+/g, ""));
  if (EN_DECLINE.test(trimmed)) return true;
  const tokens = words(trimmed);
  return tokens.length > 0 && tokens.length <= 5 && tokens.some((word) => EN_DECLINE_CORE.has(word)) && tokens.every((word) => EN_DECLINE_WORDS.has(word));
}

/** Opens a plain question without its question mark (spoken): "what's on Friday", "anything else". Not "do it". */
const EN_ASK = /^(?:what|what's|whats|when|where|who|whom|whose|why|how|which|any|anything|anyone|is\s+there|are\s+there)\b/i;
/** Leading words before a polite "can you…": "now", "okay", "so"… */
const LEAD_FILLER = /^(?:(?:ok(?:ay)?|hey|hi|so|now|then|well|and|also|please|pls|oh|um+|uh+|actually|alright|right|but)[\s,]+)+/i;
const POLITE_ASK = /^(?:can|could|would|will)\s+(?:you|u)\b/i;

/**
 * The message is a plain question ("anything else in my inbox?", 「明日の予定は？」): its last sentence
 * asks something and none of it is a polite request ("can you try again?", "could you add it now?").
 */
export function isPlainQuestion(text: string): boolean {
  const parts = sentences(text);
  if (!parts.length) return false;
  for (const part of parts) {
    if (hasJapanese(part)) {
      if (JP_POLITE.test(part.replace(/\s+/g, ""))) return false;
    } else if (POLITE_ASK.test(part.replace(LEAD_FILLER, "").replace(/^[A-Z][\p{L}'-]{1,20},\s+/u, ""))) return false;
  }
  const last = parts.at(-1)!;
  if (hasJapanese(last)) {
    const compact = last.replace(/\s+/g, "");
    return /[?？]$/.test(compact) || /(?:か|かな|の)[。]?$/.test(compact) || JP_QUESTION_WORD.test(compact);
  }
  const body = last.replace(LEAD_FILLER, "");
  // "How about 12?" and "what about Friday?" change the details; they don't ask about anything.
  if (/^(?:how|what)\s+about\b/i.test(body)) return false;
  return /\?\s*$/.test(body) || EN_ASK.test(body);
}

/** Drafts run with no read-back, so only the latest message can ask for one: never a standing request. */
const STANDS: readonly ChangeKind[] = ["add", "edit", "delete"];

/**
 * Who a request was made to, and who it was handed to: the companions who answered it, then any who
 * came on right after one of those in a later round (a summon). `speaker` must be one of them, or
 * have been brought on this round by one (`arrivedFrom`).
 */
function handledBy(lines: readonly OwnerLine[], speaker: string, arrivedFrom: string | null): boolean {
  const allowed = new Set(lines[0]?.answeredBy ?? []);
  for (const line of lines.slice(1)) {
    const order = line.answeredBy ?? [];
    for (let index = 1; index < order.length; index += 1) if (allowed.has(order[index - 1]!)) allowed.add(order[index]!);
  }
  return allowed.has(speaker) || (arrivedFrom !== null && allowed.has(arrivedFrom));
}

/**
 * The kinds of change still standing from the owner's earlier messages (oldest first, the latest
 * left out): the newest request among the last few, made at most 15 minutes before `nowMs`, with no
 * no or "never mind" after it, and not made before a change last ran in this chat (`settledAt`).
 * With `speaker`, only for the companion it was made or handed to. Never a draft.
 */
export function standingKinds(
  earlier: readonly OwnerLine[],
  nowMs: number,
  settledAt: number | null = null,
  who?: { speaker: string; arrivedFrom?: string | null },
): ChangeKind[] {
  if (!Number.isFinite(nowMs)) return [];
  const recent = earlier.slice(-STANDING_MESSAGES);
  for (let index = recent.length - 1; index >= 0; index -= 1) {
    const line = recent[index]!;
    if (!Number.isFinite(line.at) || line.at > nowMs + CLOCK_SKEW_MS || nowMs - line.at > STANDING_MS) return [];
    if (settledAt !== null && line.at <= settledAt) return [];
    const all = changesAsked(line.text, line.replyBefore);
    const asked = all.filter((kind) => STANDS.includes(kind));
    if (asked.length) return !who || handledBy(recent.slice(index), who.speaker, who.arrivedFrom ?? null) ? asked : [];
    // A draft asked for then is a newer request: what came before it doesn't stand past it.
    if (all.length || declines(line.text)) return [];
  }
  return [];
}

/**
 * What the owner has asked her to change, as of their latest message: what it asks for itself, or,
 * when it asks for nothing, doesn't decline and isn't a plain question, a request still standing from
 * just before it (never a draft; only for the companion it was made or handed to).
 */
export function changesStanding(args: {
  ownerText: string;
  previousReply?: string;
  earlier?: readonly OwnerLine[];
  nowMs?: number;
  settledAt?: number | null;
  speaker?: string;
  arrivedFrom?: string | null;
}): ChangeKind[] {
  const own = changesAsked(args.ownerText, args.previousReply);
  if (own.length || declines(args.ownerText) || isPlainQuestion(args.ownerText) || !args.earlier?.length) return own;
  const who = args.speaker ? { speaker: args.speaker, arrivedFrom: args.arrivedFrom ?? null } : undefined;
  return standingKinds(args.earlier, args.nowMs ?? Date.now(), args.settledAt ?? null, who);
}

/** A read-back as a pattern: its words in order, anything but letters and digits between, and nothing more of the sentence after it. */
function readBackPattern(summary: string): RegExp | null {
  const runs = summary.match(/[\p{L}\p{N}]+/gu);
  if (!runs?.length) return null;
  const escaped = runs.map((run) => run.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  // Before: not inside a word. After: only closing marks, then a sentence end or the end of the reply.
  return new RegExp(String.raw`(?<![\p{L}\p{N}])${escaped.join(String.raw`[^\p{L}\p{N}]*`)}(?=[\s"'”’」)\]]*(?:[.!?。！？…]|$))`, "giu");
}

/** How many times her reply says this read-back whole (punctuation and case aside; a longer sentence it starts doesn't count). */
export function readBackCount(reply: string, summary: string): number {
  const pattern = readBackPattern(summary);
  return pattern ? [...reply.matchAll(pattern)].length : 0;
}

/** Her reply has the hub's read-back in it, word for word and whole. */
export function saysReadBack(reply: string, summary: string): boolean {
  return readBackCount(reply, summary) > 0;
}
