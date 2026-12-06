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

/** Text as compared for a read-back: letters and digits only, any case. */
const plain = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/** Her reply has the hub's read-back in it, word for word (punctuation and case aside). */
export function saysReadBack(reply: string, summary: string): boolean {
  const want = plain(summary);
  return want.length > 0 && plain(reply).includes(want);
}
