import { customShortNames, DEFAULT_SHORT_NAMES, FULL_NAMES } from "../cast-names.ts";
import type { ChangeKind, ChangeTarget, WriteKind } from "./types.ts";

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
const EN_LEAD = String.raw`(?:(?:ok(?:ay)?|hey|hi|so|now|also|and|then|please|pls|plz|just|oh|um+|uh+|right|alright|yeah|yes|yep|sure|actually|quickly|kindly|maybe|go ahead and|go ahead|can you|could you|would you|will you|can u|could u|you can|you could|i want you to|i'd like you to|i would like you to|i need you to|help me|let'?s|let us)[\s,]+)*`;

/** Not to the owner: "reply to me with…", "write back to me" are her answering them, not a draft. */
const NOT_ME = String.raw`(?!\s+(?:to\s+)?(?:me|us)\b)`;

/**
 * A file (Files, docs/connectors/files.md): "a file", "the folder", "a document", or a name like "notes.md".
 * It stands in for the event word: "add milk to shopping.md", "make a file called ideas.txt".
 */
const FILE_WORDS = String.raw`\b(?:files?|folders?|documents?|docs)\b|[\p{L}\p{N}_-]+\.(?:md|markdown|txt|csv|tsv|json|ya?ml|org|rst)\b`;
const EN_FILEISH = new RegExp(FILE_WORDS, "iu");
const JP_FILEISH = /ファイル|フォルダ|\.(?:md|txt|csv|json)\b/;

/** Their words name a file or a folder ("make a file…", "add milk to shopping.md", 「メモ.mdに追記して」). */
export function mentionsFiles(words: readonly string[]): boolean {
  return words.some((text) => EN_FILEISH.test(text) || JP_FILEISH.test(text));
}

/**
 * What "create", "put" or "make" adds to: "create two events for today" (11 Dec: the plural wasn't heard,
 * so the first clear request was refused), "put it in LifeOS".
 */
const PLACE_WORDS = String.raw`calendars?|diary|schedule|events?|meetings?|appointments?|life\s?os|(?:live\s?)?streams?`;

/** Each kind's verbs, right where a request puts them (after the lead). */
const EN_VERBS: Record<ChangeKind, RegExp> = {
  draft: new RegExp(
    String.raw`^${EN_LEAD}(?:draft|compose|write\s+(?:up\s+)?(?:(?:a|an|the|my)\s+)?(?:(?:quick|short|polite|nice)\s+)?(?:reply|response|email|e-mail|mail|message|answer|note\s+back)|write\s+(?:back\s+)?to${NOT_ME}|write\s+back${NOT_ME}|reply\s+(?:back\s+)?to${NOT_ME}|reply\s+back${NOT_ME}|respond\s+to${NOT_ME}|answer\s+(?!(?:me|us)\b)\S+(?:\s+\S+){0,3}\s+(?:saying|with)|(?:prepare|start)\s+(?:a|an)\s+(?:reply|draft|email|response))\b`,
    "i",
  ),
  add: new RegExp(
    String.raw`^${EN_LEAD}(?:(?:add|schedule|book|pencil\s+in|block\s+(?:off|out))\b|(?:put|create|make|set\s+up|stick|plan)\b(?=.*\b(?:${PLACE_WORDS})\b)|(?:append|put|create|make|start|write|save|jot(?:\s+down)?)\b(?=.*(?:${FILE_WORDS})))`,
    "iu",
  ),
  edit: new RegExp(
    String.raw`^${EN_LEAD}(?:(?:move|reschedule|change|rename|retitle|edit|update|shift|push|bump|postpone|delay|extend|shorten)\b|make\s+(?:it|that|the\s+\S+)\s+(?:earlier|later|longer|shorter|all[- ]day)\b)`,
    "i",
  ),
  delete: new RegExp(
    String.raw`^${EN_LEAD}(?:(?:delete|remove|cancel|clear|scrap|erase|trash)\b|get\s+rid\s+of\b|take\s+.{1,60}\s+off\s+(?:my|the)\s+(?:calendar|schedule|diary)\b)`,
    "i",
  ),
  // The whole clause: "undo", "undo that", "revert it", "put it back", "put them all back", "undo the last
  // change". "Undo the gym" or "revert to the old title" names something else: not this (6 Dec review).
  undo: new RegExp(
    String.raw`^${EN_LEAD}(?:undo|revert|reverse|put\s+(?:it|them|that|those|everything|(?:it|them)\s+all|all\s+of\s+(?:it|them))\s+back|change\s+(?:it|that|them)\s+back|bring\s+(?:it|them|that)\s+back)(?:\s+(?:that|it|this|those|them|everything|all|(?:the\s+)?last\s+(?:one|change|changes)|the\s+changes?|(?:what\s+)?you\s+just\s+did))?(?:\s+(?:please|pls|now|for\s+me|again))*\s*$`,
    "i",
  ),
};

/** The add verbs without the file ones: what an add asks of anything but Files. */
const EN_ADD_NO_FILES = new RegExp(
  String.raw`^${EN_LEAD}(?:(?:add|schedule|book|pencil\s+in|block\s+(?:off|out))\b|(?:put|create|make|set\s+up|stick|plan)\b(?=.*\b(?:${PLACE_WORDS})\b))`,
  "iu",
);

/**
 * An add, edit or delete is about the calendar only when the clause names an event or a time:
 * "add lunch with Sam at 1", "cancel my 3pm", "move the standup to 10". "Book recommendations
 * please", "Change the subject", "Clear your head" and "Remove the onion from the recipe" don't.
 */
const EN_EVENTISH = new RegExp(
  [
    String.raw`\b(?:calendar|diary|schedule|agenda|events?|meetings?|appointments?|appt|calls?|lunch|dinner|breakfast|brunch|coffee|drinks|standup|stand-up|sync|1:1|one-on-one|session|class|lesson|reservation|party|dentist|doctor|checkup|check-up|meetup|meet-up|hangout|interview|flight|trip|gym|workout|birthday|anniversary|deadline|demo|catch-?up|haircut|practice|concert|webinar|presentation|holiday|vacation|shift|booking|invite|life\s?os|(?:live\s?)?stream)(?:e?s)?\b`,
    String.raw`\b(?:today|tonight|tomorrow|noon|midnight|morning|afternoon|evening|weekend|next\s+(?:week|month)|(?:mon|tues|wednes|thurs|fri|satur|sun)day|mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun|jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b`,
    String.raw`\b\d{1,2}(?::\d{2})?\s*(?:am|pm|a\.m\.|p\.m\.)|\b\d{1,2}:\d{2}\b|\b(?:at|to|from|until|till|by)\s+\d{1,2}\b|\b\d{1,2}(?:st|nd|rd|th)\b|o'clock`,
    String.raw`[“"][^”"]{1,200}[”"]`,
  ].join("|"),
  "i",
);
const JP_EVENTISH = /ファイル|フォルダ|\.(?:md|txt|csv|json)\b|予定|カレンダー|会議|ミーティング|イベント|約束|アポ|打ち合わせ|面談|面接|歯医者|病院|ランチ|ディナー|飲み会|誕生日|締め切り|締切|\d+時|明日|今日|明後日|あさって|来週|今週|曜日|午前|午後|\d+日|\d+:\d+|「[^」]+」/;
/** "add nothing", "don't change anything": nothing to do. */
const NOTHING = /\b(?:nothing|anything)\b/i;

/** Opens a question: "what…", "did…", "any…", "is there…". A polite "can you …" is a request, read on. */
const EN_QUESTION = /^(?:what|what's|whats|when|where|who|whom|whose|why|how|which|did|didn't|do|does|doesn't|don't|is|isn't|are|aren't|was|wasn't|were|has|hasn't|have|haven't|had|any|anything|anyone|should|shall|may|might|must|am)\b/i;
const EN_POLITE = /^(?:(?:ok(?:ay)?|hey|so|and|also|please|pls|oh|actually)[\s,]+)*(?:can|could|would|will)\s+(?:you|u)\b/i;

/** Japanese: each kind's request forms (て-form or お願い); a word alone, like 返信 or 予定, isn't one. */
const JP_VERBS: Record<ChangeKind, RegExp> = {
  draft: /下書き(?:して|しといて|しておいて|を(?:作|つく|書|か)(?:って|いて)|お願い|を?頼む)|(?:返信|返事|メール)を?(?:書いて|かいて|作って|つくって|して|お願い)/,
  add: /(?:入れて|いれて|入れといて|入れておいて|追加して|追加しといて|追加お願い|登録して|登録お願い|追記して|追記お願い|保存して|書き込んで)/,
  edit: /(?:変更して|変更お願い|変えて|かえて|移動して|ずらして|動かして|直して|リスケして)/,
  delete: /(?:消して|けして|消しといて|消しておいて|削除して|削除お願い|キャンセルして|取り消して)/,
  undo: /^(?:(?:それ|これ|今の|さっきの|全部)(?:の変更)?(?:を|も)?)?(?:元に戻して|もとに戻して|元通りにして|もとどおりにして|元に戻しといて)(?:ください|くれる|くれ|ね|よ|お願い(?:します)?)?[。.!！]*$/,
};
/** 「ヨガをキャンセルして」「ピアノを削除して」: these verbs are about plans, so no event word is needed. */
const JP_BARE = /.+を(?:キャンセルして|削除して|削除お願い|リスケして)/;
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

/**
 * "cancel yoga", "move piano to 5pm": a plain delete or move verb with a short named object counts
 * without an event word. Not "cancel that", "move on", or "remove the onion from the recipe".
 */
const BARE_CHANGE = new RegExp(
  String.raw`^${EN_LEAD}(?:delete|remove|cancel|scrap|erase|trash|move|reschedule|postpone|rename)\s+(?:(?:my|the|both|all|those|these)\s+)?((?:[\p{L}\d'’-]+\s*){1,4})(?:\s+(?:to|at|until)\s+.*)?$`,
  "iu",
);
const NOT_A_NAME = /^(?:that|it|this|them|those|these|everything|anything|all|on|off|over|along|ahead|forward|back|out|up|me|you|us)$/i;
function namesSomething(clause: string): boolean {
  const object = BARE_CHANGE.exec(clause)?.[1]?.trim();
  if (!object) return false;
  if (/\b(?:from|of|in|into|out|on)\b/i.test(object)) return false;
  return !object.split(/\s+/).every((word) => NOT_A_NAME.test(word));
}

function enKinds(sentence: string, files = true): ChangeKind[] {
  const polite = EN_POLITE.test(sentence);
  // A question asks for information, never a change; "can you add…?" is still a request. "Lunch with Sam
  // tomorrow at 1, can you put it in my calendar?": only a clause that is itself a polite ask counts, so "Did
  // Sam add lunch, could you look?" asks for nothing.
  const asking = !polite && (/\?\s*$/.test(sentence) || EN_QUESTION.test(sentence));
  if (asking && !clauses(sentence).some((clause) => EN_POLITE.test(clause))) return [];
  // Her name in front: "Nef, add lunch at 1."
  const body = sentence.replace(/^[A-Z][\p{L}'-]{1,20},\s+/u, "").replace(/[.!?]+\s*$/, "");
  const found = new Set<ChangeKind>();
  // "delete yoga and piano tomorrow": the day sits in another clause of the same sentence.
  const fileish = (text: string) => files && EN_FILEISH.test(text);
  const sentenceEventish = EN_EVENTISH.test(body) || fileish(body);
  for (const clause of clauses(body)) {
    if (NOTHING.test(clause)) continue;
    if (asking && !EN_POLITE.test(clause)) continue;
    for (const kind of Object.keys(EN_VERBS) as ChangeKind[]) {
      if (!(kind === "add" && !files ? EN_ADD_NO_FILES : EN_VERBS[kind]).test(clause)) continue;
      // A draft or an undo names no event: "undo that", "draft a reply to Sam". An edit or delete
      // ("cancel yoga") can only reach an event whose title is in their words, so it needs no event
      // word; an add would make one up, so it needs one somewhere in the sentence.
      if (kind === "draft" || kind === "undo" || EN_EVENTISH.test(clause) || fileish(clause) || (kind === "add" ? sentenceEventish : sentenceEventish || namesSomething(clause))) found.add(kind);
    }
  }
  return [...found];
}

function jpKinds(sentence: string, files = true): ChangeKind[] {
  const compact = sentence.replace(/\s+/g, "");
  if (JP_NOT.test(compact)) return [];
  const polite = JP_POLITE.test(compact);
  if (!polite && (/[?？]$/.test(compact) || /(?:か|かな|の)[。]?$/.test(compact) || JP_QUESTION_WORD.test(compact))) return [];
  const eventish = files ? JP_EVENTISH.test(compact) : JP_EVENTISH.test(compact.replace(new RegExp(JP_FILEISH.source, "g"), ""));
  return (Object.keys(JP_VERBS) as ChangeKind[]).filter((kind) => JP_VERBS[kind].test(compact) && (kind === "draft" || kind === "undo" || eventish || JP_BARE.test(compact)));
}

/**
 * The kinds of change a message tells her to make, in English or Japanese. `files: false` leaves out what
 * only words about a file ask for ("make a file…", "append … to notes.md"): an add for anything but Files.
 */
export function requestedKinds(text: string, opts: { files?: boolean } = {}): ChangeKind[] {
  const files = opts.files ?? true;
  const found = new Set<ChangeKind>();
  for (const sentence of sentences(text)) {
    for (const kind of hasJapanese(sentence) ? jpKinds(sentence, files) : enKinds(sentence, files)) found.add(kind);
  }
  return [...found];
}

/** Her reply offered to do something ("Want me to draft a reply?", "Shall I add it?", 「追加しようか？」). */
/** Not "I can"/"I could": "I can see Board review at 3pm" offers nothing (6 Dec review). */
const EN_OFFER = /\b(?:want me to|should i|shall i|do you want me to|would you like me to)\s+(.+)$/i;
const JP_OFFER = /しようか|しましょうか|しておこうか|しとこうか|する[？?]|します[か？?]/;
const JP_OFFER_KINDS: Record<ChangeKind, RegExp> = {
  draft: /下書き|返信|返事/,
  add: /追加|入れ|登録/,
  edit: /変更|変え|移動|ずら|直/,
  delete: /削除|消|キャンセル|取り消/,
  undo: /元に戻|もとに戻/,
};

/** Kinds an offer of hers can stand for. Never an undo: only the owner's own words ask for one (6 Dec review). */
const OFFERABLE: readonly ChangeKind[] = ["draft", "add", "edit", "delete"];

/**
 * The clauses of her reply that offered a change, each with its kind: "Want me to delete the dentist?" →
 * "delete the dentist". Only the clause whose verb gave the kind, never the rest of her sentence or
 * reply ("I can see Board review at 3pm…" names nothing they asked for).
 */
function offerClauses(reply: string): { text: string; kind: ChangeKind }[] {
  const found: { text: string; kind: ChangeKind }[] = [];
  for (const sentence of sentences(reply)) {
    if (hasJapanese(sentence)) {
      if (!JP_OFFER.test(sentence)) continue;
      for (const part of sentence.split(/[、,]\s*/)) {
        const kind = OFFERABLE.find((item) => JP_OFFER_KINDS[item].test(part));
        if (kind) found.push({ text: part.trim(), kind });
      }
      continue;
    }
    const offer = EN_OFFER.exec(sentence) ?? EN_SAY_YES.exec(sentence);
    if (!offer) continue;
    const rest = offer[1]!.replace(/[?.!]+\s*$/, "");
    let named = false;
    for (const clause of clauses(rest)) {
      const kind = OFFERABLE.find((item) => EN_VERBS[item].test(clause));
      if (kind) {
        found.push({ text: clause, kind });
        named = true;
      }
    }
    // "Should I go ahead with both?" after the hub's own read-back ("Add “X”, Fri 11 Dec 16:30…"): the
    // read-back says which kind (11 Dec: nine yeses to that question asked for nothing).
    if (!named) for (const readBack of readBackOffers(reply)) found.push(readBack);
  }
  return found;
}

/** Her reply ends on "Say yes and I'll send them" (11 Dec): an offer of what follows. */
const EN_SAY_YES = /\b(?:say|tell\s+me)\s+(?:["“]?yes[^.!?]{0,40}?["”]?)\s+and\s+i['’]?ll\s+(.+)$/i;
/** The hub's read-back shape, "Add “X”, …" / "Delete “X” …" / "Change “X” …", and the kind it reads back. */
const READ_BACK_KIND: [RegExp, ChangeKind][] = [
  [/^\s*(?:[-•*]\s*)?(?:\d+\s+changes:\s*)?Add\s+["“][^"”\n]{1,240}["”]/, "add"],
  [/^\s*(?:[-•*]\s*)?(?:\d+\s+changes:\s*)?Delete\s+(?:every\s+repeat\s+of\s+)?["“][^"”\n]{1,240}["”]/, "delete"],
  [/^\s*(?:[-•*]\s*)?(?:\d+\s+changes:\s*)?Change\s+["“][^"”\n]{1,240}["”]/, "edit"],
];
function readBackOffers(reply: string): { text: string; kind: ChangeKind }[] {
  const found: { text: string; kind: ChangeKind }[] = [];
  for (const sentence of reply.split(/\n+|(?<=[.!?])\s+(?=[A-Z])/)) {
    const hit = READ_BACK_KIND.find(([pattern]) => pattern.test(sentence));
    if (hit) found.push({ text: sentence.trim(), kind: hit[1] });
  }
  return found;
}

/** The kinds of change her reply offered (never an undo). */
export function offeredKinds(reply: string): ChangeKind[] {
  return [...new Set(offerClauses(reply).map((offer) => offer.kind))];
}

/** A short, plain yes, with nothing changed or added. */
const EN_YES_WORDS = new Set([
  "yes", "yeah", "yep", "yup", "yea", "ya", "sure", "ok", "okay", "alright", "absolutely", "definitely", "certainly", "please", "pls",
  "do", "it", "go", "ahead", "for", "that's", "thats", "fine", "good", "great", "perfect", "correct", "right", "sounds", "confirm", "confirmed",
  "thanks", "thank", "you", "yes,", "now", "just", "send", "add", "make", "that", "one", "looks", "all", "set", "proceed", "thing", "save",
  "on", "of", "course", "let's", "lets",
  // 13 Dec (owner: "more lenient"): everyday yeses.
  "k", "kk", "fine", "by", "me", "works", "cool", "lgtm", "mhm", "mm", "uh", "huh", "exactly", "approved", "got", "then",
  "looks", "right", "everything's", "everything", "it's", "its", "totally", "yess", "yesss", "yeh", "yah", "yas", "aye", "affirmative", "roger",
]);
/** At least one of these must be there: "that one" alone isn't a yes. */
const EN_YES_CORE = new Set([
  "yes", "yeah", "yep", "yup", "yea", "ya", "sure", "ok", "okay", "alright", "absolutely", "definitely", "certainly", "confirm", "confirmed", "proceed", "perfect", "correct",
  "k", "kk", "fine", "lgtm", "mhm", "exactly", "approved", "go", "please", "right", "yess", "yesss", "yeh", "yah", "yas", "aye", "affirmative", "roger", "totally",
]);
const EN_YES_PHRASES = [
  "go ahead", "do it", "go for it", "sounds good", "looks good", "that's right", "thats right", "send it", "add it", "save it", "sure thing",
  "please do", "yes please", "go on", "do that", "let's do it", "lets do it", "of course",
  "that works", "works for me", "fine by me", "sounds right", "looks right", "looks good to me",
  "you got it", "why not", "that's it", "thats it", "all correct", "all right", "uh huh", "that's all correct", "everything's right", "everything is right",
  "it's right", "its right", "it's correct", "is right", "is correct", "good to me", "fine to me", "right to me",
];
/**
 * Opens a question even without its "?": "is that right", "why go", "should I". A yes never starts this way;
 * "do it" is an order, so "do" counts only before a person ("do you", "do we").
 */
const EN_ASKS = /^(?:is|isn't|are|aren't|was|wasn't|were|why|what|what's|whats|how|when|where|who|which|should|shall|can|could|would|will|won't|does|doesn't|did|didn't|am|has|have|may|might|do\s+(?:you|i|we|they|she|he|it\s+need))\b/i;
/** Soft words that are a yes alone ("ok", "sure") but, with thanks, close the subject ("ok thanks", "sure, thanks"). */
const EN_SOFT_YES = new Set(["ok", "okay", "sure", "alright", "k", "kk", "fine", "please", "mhm", "right"]);
/** A thumbs-up or a tick is a yes; a thumbs-down or a cross is a no. */
const EMOJI_YES = /^(?:\s*(?:👍(?:[\u{1F3FB}-\u{1F3FF}])?|👌(?:[\u{1F3FB}-\u{1F3FF}])?|✅|✔️?|🙆(?:\u200d?[♀♂]️?)?|💯))+\s*$/u;
const EMOJI_NO = /^(?:\s*(?:👎(?:[\u{1F3FB}-\u{1F3FF}])?|❌|✖️?|🙅(?:\u200d?[♀♂]️?)?|🚫))+\s*$/u;
/** "Sure, why not" agrees: its "not" isn't a no. */
const WHY_NOT = /\bwhy\s+not\b/gi;
const EN_NO = /\b(?:no|nope|nah|not|don't|dont|do not|never|stop|cancel|wait|hold on|hang on|but|instead|change|actually|rather|except|only if|unless|later|maybe|hmm+|wrong)\b/i;

// Bare いいです can mean "no, thanks"; いいですよ is a yes.
const JP_YES =
  /^(?:(?:うん|うんうん|はい|ええ|いいよ|いいね|いいですよ|お願い(?:します|ね)?|おねがい(?:します)?|よろしく(?:ね|お願いします)?|どうぞ|やって|やっていいよ|進めて|すすめて|それで(?:いい|お願い)(?:よ|です|します)?|オッケー|おっけー|ok|okay|yes|了解(?:です)?|りょうかい|そうして|そうしよう|頼む|たのむ|頼んだ|ぜひ|是非|もちろん|それで|うんうん|はーい|いいですね|そう(?:です|だよ|だね)?)(?:ー|〜|よ|ね)*)+$/;
const JP_HESITANT = /^(?:(?:そう|それで)(?:ね|な|ー)*|そう(?:です|だ)(?:ね|な|ー)+|そうだ)$/;
const JP_NO = /いや|いいえ|ううん|やめ|だめ|ダメ|待って|まって|違う|ちがう|じゃなくて|でも|けど|変えて|やっぱり|キャンセル|取り消|いらない/;

const words = (text: string) =>
  text
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/[^\p{L}\p{N}'\s]/gu, " ")
    .split(/\s+/)
    .filter(Boolean);

/**
 * The change itself said again with the yes: "yes delete them", "yes, go ahead and remove it", "yes add
 * it", 「はい、消して」 (6 Dec: "yes delete them" cancelled both deletes as "no clear yes"). Only the verbs
 * of the kinds waiting, and only with a pronoun ("it", "them", "both", "all of them", "the two"), never
 * a title or a time, which would be a different change. "cancel", "clear" and "change" need the pronoun.
 */
const EN_REPEAT_VERBS: Record<ChangeKind, string> = {
  draft: String.raw`draft|write|send`,
  add: String.raw`add|put|book|schedule|create|send`,
  edit: String.raw`move|reschedule|update|rename|edit|shift|change|send`,
  delete: String.raw`delete|remove|cancel|clear|erase|scrap|trash`,
  undo: String.raw`undo|revert|put\s+(?:it|them)\s+back`,
};
const EN_NEEDS_OBJECT = /^(?:cancel|clear|change)$/i;
const EN_OBJECT = String.raw`(?:it|them|that|those|these|both(?:\s+of\s+them)?|all(?:\s+of\s+them|\s+(?:two|three|four|five))?|them\s+all|them\s+both|(?:these|those)\s+(?:two|three|four|five)|(?:both|all)\s+(?:events?|changes?)|the\s+(?:two|three|four|five|\d)(?:\s+(?:of\s+them|events?|changes?|ones|deletes|adds|moves))?|the\s+(?:event|events|change|changes|deletes?|adds?))`;

/**
 * Words that only say where a yes goes or how many it covers, never what changes (11 Dec: "YES GO AHEAD
 * WITH BOTH NEF!!!", "please go ahead with both of them", "Yes, add both to LifeOS" were all cancelled as no
 * clear yes): "with both of them", "for the same", "to LifeOS", "on my calendar", "in the app".
 */
const EN_COUNT = String.raw`(?:both|all|each)(?:\s+of\s+(?:them|these|those|the\s+(?:events?|changes?)))?|them(?:\s+(?:both|all))?|(?:these|those)\s+(?:two|three|four|five)|those|these|the\s+same|the\s+(?:two|three|four|five)(?:\s+of\s+them)?|(?:two|three|four|five)\s+of\s+them`;
const EN_PLACE = String.raw`(?:(?:my|the|your|both|our)\s+)?(?:life\s?os|google\s+calendars?|apple\s+calendars?|calendars?|gmail|github|anilist|my\s?anime\s?list|files?|drafts?|inbox|app)`;
const EN_TARGETS = new RegExp(String.raw`\b(?:with|for|to|in|into|on|onto)\s+(?:${EN_COUNT}|${EN_PLACE})\b(?:\s+(?:too|as\s+well))?`, "gi");
/** Her names, said to her: "yes go ahead Nef". */
function castNames(): string[] {
  const names = new Set<string>([...Object.values(FULL_NAMES), ...Object.values(DEFAULT_SHORT_NAMES)]);
  for (const entry of customShortNames()) if (entry.name.trim().length >= 2) names.add(entry.name.trim());
  return [...names];
}
function withoutNames(text: string): string {
  const names = castNames().map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (!names.length) return text;
  return text.replace(new RegExp(String.raw`(?<![\p{L}\p{N}])(?:${names.join("|")})(?![\p{L}\p{N}])`, "giu"), " ");
}
/** The text without her name and the words that only name the count or the place ("with both", "to LifeOS"). */
function withoutAddress(text: string): string {
  return withoutNames(text).replace(EN_TARGETS, " ").replace(/\s+([,.!])/g, "$1").replace(/\s+/g, " ").trim();
}
const JP_REPEAT_VERBS: Record<ChangeKind, string> = {
  draft: "下書きして|送って",
  add: "入れて|いれて|追加して|登録して|入れといて",
  edit: "変更して|移動して|ずらして|動かして|変えて",
  delete: "消して|けして|削除して|消しといて|キャンセルして|取り消して",
  undo: "元に戻して|もとに戻して|戻して",
};
const JP_OBJECT = "(?:それ|これ|両方|ふたつ|二つ|全部|どっちも)?(?:とも)?(?:を|も)?";

/** The text with the change it repeats taken out ("yes delete them" → "yes"), for the kinds waiting. */
function withoutRepeat(text: string, kinds: readonly ChangeKind[]): string {
  if (!kinds.length) return text;
  if (hasJapanese(text)) {
    const verbs = kinds.map((kind) => JP_REPEAT_VERBS[kind]).join("|");
    return text.replace(new RegExp(`${JP_OBJECT}(?:${verbs})(?:ください|くれ|ね|よ)?`, "g"), "");
  }
  let out = text;
  for (const kind of kinds) {
    // The verb with what it's about ("add them"), or alone at the end of its clause ("yes, add"); never a
    // verb with something else after it ("…want me to add dinner too").
    const pattern = new RegExp(String.raw`(?:\band\s+)?\b(${EN_REPEAT_VERBS[kind]})\b(?:(\s+${EN_OBJECT}\b)|(?=\s*(?:$|[,.!;]|please\b|now\b)))(?:\s+(?:now|too|as\s+well))?`, "gi");
    out = out.replace(pattern, (match, verb: string, object: string | undefined) => (EN_NEEDS_OBJECT.test(verb) && !object ? match : " "));
  }
  return out.replace(/\s+/g, " ").trim();
}

/**
 * "yes" for any affirmative answer that neither changes nor refuses the change waiting (owner, 11 Dec): "yes",
 * "go ahead", "please do", 「はい」, 「お願い」, the waiting change said again ("add them", "yes delete
 * them", when `kinds` has it), with her name, the count or the place ("YES GO AHEAD WITH BOTH NEF!!!", "Yes,
 * add both to LifeOS"), or a yes with something beside it that changes nothing ("Yes, and give me the
 * confirmation…"). "no" for a refusal, a wait or a change ("yes but at 6"); null for anything else (unclear,
 * a question, a new topic). Both "no" and null cancel a pending change.
 */
export function confirmAnswer(text: string, kinds: readonly ChangeKind[] = []): "yes" | "no" | null {
  const given = text.trim();
  if (!given) return null;
  // "Yes?" asks back.
  if (/[?？]\s*$/.test(given)) return null;
  if (hasJapanese(given)) {
    const trimmed = withoutRepeat(withoutNames(given), kinds);
    const compact = trimmed.toLowerCase().replace(/[\s\p{P}\p{S}]/gu, "");
    if (JP_NO.test(compact)) return "no";
    // The change said again on its own (「追加して」 to her 「追加しようか？」) agrees to it.
    if (!compact) return trimmed !== given ? "yes" : null;
    // はいはい is brushing off, not agreeing.
    if (/^(?:はい){2,}/.test(compact)) return null;
    // 「そうですね…」「そうねー」「そう」「それで」: thinking aloud, or "and then?", not a yes.
    if (JP_HESITANT.test(compact)) return null;
    if (compact.length <= 16 && JP_YES.test(compact)) return "yes";
    return null;
  }
  if (EMOJI_YES.test(given)) return "yes";
  if (EMOJI_NO.test(given)) return "no";
  // "Never mind", "forget it", "leave it", "hold off": a clear no, said any way.
  if (declines(given)) return "no";
  // Emoji beside words don't change them ("yes 👍", "do it!! 🙏").
  const addressed = withoutAddress(given.replace(/\p{Extended_Pictographic}|\u{FE0F}|[\u{1F3FB}-\u{1F3FF}]/gu, " ").replace(/\s+/g, " ").trim());
  const trimmed = withoutRepeat(addressed, kinds).replace(WHY_NOT, "sure");
  // The change said again on its own ("add them", "delete both") agrees to it.
  if (!/[\p{L}\p{N}]/u.test(trimmed)) return trimmed !== addressed ? "yes" : null;
  if (EN_NO.test(trimmed.replace(/[’]/g, "'"))) return "no";
  // A question without its "?" ("is that right", "why go") is not a yes.
  if (EN_ASKS.test(trimmed.replace(/[’]/g, "'").replace(/^[^\p{L}]+/u, ""))) return null;
  const plain = enYes(trimmed);
  if (plain !== null) return plain;
  // "Yep, go ahead and let me know if you need anything else. I'm happy to give it." (8 Dec: cancelled as
  // "no clear yes"): a strong yes first, then only an offer of more details or thanks.
  const head = withoutPleasantries(trimmed);
  if (head !== null && strongYes(head) && enYes(head) === "yes") return "yes";
  return yesWithAside(trimmed);
}

/**
 * A yes that opens the message, then words that change nothing about it: "Yes, and give me the confirmation
 * for the same, so I can look in the app" (11 Dec). Null when anything after it could carry a change or a
 * condition: a time, a day, a number, a name, a quote, a verb of change, a detail of an event, an "if".
 */
const ASIDE_MAX_WORDS = 40;
const ASIDE_CHANGE = new RegExp(
  [
    // A verb of change, in any form: another change, or this one changed.
    String.raw`\b(?:add|put|book|schedule|create|make|set|move|reschedule|change|rename|retitle|edit|update|shift|push|bump|postpone|delay|extend|shorten|delete|remove|cancel|clear|scrap|erase|trash|draft|write|send|undo|revert|swap|replace|call|name|switch|drop)(?:s|es|ed|d|ing)?\b`,
    // A detail of an event, or something other than what was read back.
    String.raw`\b(?:title|titled|named|called|time|date|day|place|location|venue|address|notes?|description|guests?|invites?|attendees?|category|type|duration|minutes?|mins?|hours?|hrs?|instead|rather|different|another|other|new|earlier|later|longer|shorter|first|only|unless|until|till|before|after|ask|tell|check|wait|hold|except|without)\b`,
    // A condition: "if it's free" (not "see if the notification pops up").
    String.raw`(?<!\b(?:see|know|check|tell\s+me)\s)\bif\b`,
    // A number, a time or a day.
    String.raw`\d|\b(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|noon|midnight|morning|afternoon|evening|tonight|today|tomorrow|weekend|week|month|o'?clock|am|pm|a\.m|p\.m)\b`,
    String.raw`\b(?:mon|tues|wednes|thurs|fri|satur|sun)day\b|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\b`,
    // A quote, or an address.
    String.raw`["“”'‘’]\S|@|https?:`,
  ].join("|"),
  "iu",
);
/** The words carry a detail of a change: a time, a day, a number, a name in quotes, a verb of change ("make it 11"). */
export function carriesChange(text: string): boolean {
  return ASIDE_CHANGE.test(text);
}
function yesWithAside(text: string): "yes" | null {
  if (/[?？]/.test(text)) return null;
  const parts = sentences(text).flatMap((sentence) => clauses(sentence.replace(/[.!…]+$/u, "")));
  if (parts.length < 2) return null;
  const head = parts[0]!;
  if (!strongYes(head) || enYes(head) !== "yes") return null;
  const rest = parts.slice(1).join(" ");
  if (words(rest).length > ASIDE_MAX_WORDS) return null;
  if (/ (?:yeah|yes|sure) right | oh sure | you sure /.test(` ${words(text).join(" ")} `)) return null;
  if (ASIDE_CHANGE.test(rest)) return null;
  // A name or a place said with a capital ("yes, with Sam"), unless the whole message is in capitals.
  const shouted = text === text.toUpperCase();
  if (!shouted && /(?<!^|[.!?]\s)(?<![\p{L}'])(?!I\b|I')\p{Lu}/u.test(rest.trim())) return null;
  return "yes";
}

/*
 * What may follow a yes without changing it: an offer of more details ("let me know if you need anything
 * else", "I'm happy to give more") or thanks. Each is a whole clause, and every word after its opening is
 * from a short list with no times, days, names or verbs of change, so nothing in it can carry a change or a
 * condition ("let me know if you need it moved" isn't one; "yes, if it's free" isn't one).
 */
/*
 * Only "let me know" may stand alone: "yes, ask me" may mean "ask me first", "yes, tell me" may ask for
 * something else. "If you want" alone leaves the choice to her ("yes, if you want it"), so an "if" clause
 * must name more details ("if you need anything else") or end by asking for the question ("…just ask").
 */
const OFFER_FORMS = [
  /^(?:just\s+)?let\s+me\s+know$/,
  /^(?:just\s+)?(?:let\s+me\s+know|tell\s+me|ask(?:\s+me)?|ping\s+me|shout)\s+if\s+(?:you\s+)?(?:need|want|there'?s|there\s+is|anything)\b(.*)$/,
  /^if\s+(?:you\s+)?(?:need|want)\b(.*?)(\s+(?:just\s+)?(?:let\s+me\s+know|tell\s+me|ask(?:\s+me)?))?$/,
  /^(?:i'?m|i\s+am|i'?d\s+be|i\s+would\s+be)\s+(?:(?:more\s+than|very|really|always|so)\s+)?(?:happy|glad)\s+to\s+(?:give|share|provide|help|fill\s+in|send|answer|tell)\b(.*)$/,
];
/** What an "if" clause must name when it doesn't end by asking for the question. */
const OFFER_MORE = new Set(["any", "anything", "more", "else", "further", "extra", "additional", "field", "fields", "detail", "details", "info", "information", "missing", "question", "questions", "something", "stuff", "things"]);
const OFFER_WORDS = new Set([
  "any", "anything", "more", "other", "else", "further", "extra", "additional", "field", "fields", "detail", "details", "info", "information",
  "as", "well", "too", "also", "the", "same", "them", "those", "it", "that", "some", "something", "few", "bit", "of", "a", "you", "me", "from",
  "needed", "missing", "question", "questions", "stuff", "things", "with",
]);
const THANKS_WORDS = new Set(["thanks", "thank", "you", "so", "much", "a", "lot", "cheers", "ty", "appreciate", "it", "really", "great", "awesome", "nice", "cool", "lovely"]);
const THANKS_CORE = new Set(["thanks", "thank", "cheers", "ty", "appreciate"]);
/** The most words the pleasantries after a yes may have in all. */
const PLEASANTRY_MAX_WORDS = 30;

function isPleasantry(clause: string): boolean {
  const text = clause.toLowerCase().replace(/[’‘]/g, "'").replace(/[.!…~]+$/u, "").replace(/\s+/g, " ").trim();
  // A question isn't a pleasantry ("yes. let me know if you need it?").
  if (!text || /[?？]/.test(text)) return false;
  for (const form of OFFER_FORMS) {
    const match = form.exec(text);
    if (!match) continue;
    const tail = words(match[1] ?? "");
    if (!tail.every((word) => OFFER_WORDS.has(word))) return false;
    return form !== OFFER_FORMS[2] || Boolean(match[2]) || tail.some((word) => OFFER_MORE.has(word));
  }
  const tokens = words(text);
  return tokens.some((word) => THANKS_CORE.has(word)) && tokens.every((word) => THANKS_WORDS.has(word));
}

/** The message without the offers and thanks that close it ("Yep, go ahead. Let me know…" → "Yep, go ahead"), or null when none do. */
function withoutPleasantries(text: string): string | null {
  const parts = sentences(text).flatMap((sentence) => clauses(sentence.replace(/[.!…]+$/u, "")));
  let end = parts.length;
  while (end > 1 && isPleasantry(parts[end - 1]!)) end -= 1;
  if (end === parts.length || words(parts.slice(end).join(" ")).length > PLEASANTRY_MAX_WORDS) return null;
  return parts.slice(0, end).join(", ");
}

/** A yes word that isn't a soft one ("yes", "yep", "go ahead"; not "ok" or "sure" alone). */
function strongYes(text: string): boolean {
  const tokens = words(text);
  const joined = ` ${tokens.join(" ")} `;
  return tokens.some((word) => EN_YES_CORE.has(word) && !EN_SOFT_YES.has(word)) || EN_YES_PHRASES.some((item) => joined.includes(` ${item} `));
}

/** The English yes check on words already cleared of a no: "yes", or null when it isn't a short, plain one. */
function enYes(trimmed: string): "yes" | null {
  const tokens = words(trimmed);
  if (!tokens.length || tokens.length > 8) return null;
  const joined = ` ${tokens.join(" ")} `;
  // "Yeah right" is sarcasm; "you sure" asks back, even without its question mark.
  if (/ (?:yeah|yes|sure) right | oh sure | you sure /.test(joined)) return null;
  const phrase = EN_YES_PHRASES.some((item) => joined.includes(` ${item} `));
  const strong = tokens.some((word) => EN_YES_CORE.has(word) && !EN_SOFT_YES.has(word));
  const core = tokens.some((word) => EN_YES_CORE.has(word)) || phrase;
  if (!strong && !phrase && tokens.some((word) => word === "thanks" || word === "thank")) return null;
  // "That's fine", "it's fine", "all good" alone often mean "no need": not a yes without a yes word beside them.
  if (!strong && !phrase && /^(?:that'?s|thats|it'?s|its|all)\s+(?:fine|good)$/.test(tokens.join(" "))) return null;
  // Words a yes phrase used up don't have to be yes words on their own ("sounds good to me").
  const used = new Set<number>();
  for (const item of EN_YES_PHRASES) {
    const span = item.split(" ");
    for (let at = 0; at + span.length <= tokens.length; at += 1) {
      if (span.every((word, i) => tokens[at + i] === word)) for (let i = 0; i < span.length; i += 1) used.add(at + i);
    }
  }
  return core && tokens.every((word, at) => used.has(at) || EN_YES_WORDS.has(word)) ? "yes" : null;
}

/**
 * The kinds of change the owner's latest message asks for: what it tells her to do, or, when it's a
 * clear yes to her last reply, what that reply offered.
 */
export function changesAsked(ownerText: string, previousReply?: string): ChangeKind[] {
  const asked = new Set(requestedKinds(ownerText));
  if (previousReply) {
    const offered = offeredKinds(previousReply);
    if (confirmAnswer(ownerText, offered) === "yes") for (const kind of offered) asked.add(kind);
  }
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
const STANDING_MESSAGES = 6;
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
    String.raw`\b(?:scratch|scrap)\s+that\b`,
    String.raw`\bchanged\s+my\s+mind\b`,
    String.raw`\b(?:don't|dont|do\s+not)\s+worry(?:\s+about\s+(?:it|that))?\b`,
    String.raw`\bnot\s+needed\b`,
    String.raw`\bi'?ll\s+(?:do\s+it\s+myself|handle\s+it|do\s+it|sort\s+it(?:\s+out)?)\b`,
    String.raw`\b(?:cancel|drop|skip|leave)\s+(?:it|that|this)(?:\s+(?:then|please|for\s+now))?\s*(?:[.!,]|$)`,
    String.raw`\b(?:don't|dont|do\s+not)\s+(?:bother|do\s+(?:it|that)|add|schedule|book|change|move|edit|delete|remove|cancel|draft|send|make)\b`,
    // Not "I don't want it to be on Google Calendar, I want it in LifeOS" (11 Dec): that moves it, it doesn't end it.
    String.raw`\b(?:i\s+)?(?:don't|dont|do\s+not)\s+(?:want|need)\s+(?:it|that|to)\b(?!\s+(?:to\s+be\s+)?(?:on|in|at|into|onto|under|as|for)\b)`,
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
const JP_DECLINE = /^(?:今|いま)はいい|^まだいい|やっぱり(?:いい|いらない|やめ)|やっぱなし|やめて|やめとく|やめよう|やめた|いらない|しなくていい|しないで|なしで|キャンセル(?!し|お願い|する)|ストップ|保留|取り消しで|もういい|^いいえ|^いや(?:$|[、,]|だ|です)|結構|(?<![てで])大丈夫|^なし$/;

/** Trailing punctuation off, so "Cancel." and 「なし。」 meet the anchored forms. */
const bare = (text: string) => text.trim().replace(/[\s。．.!！?？…~〜ー]+$/u, "").trim();

/**
 * A no about one detail of an event, not about the event: "there is no need for any reminders", "no reminder",
 * "don't need a reminder", "it doesn't repeat", "no time for it", 「リマインダーはいらない」 (14 Dec: "no need for
 * any reminders" ended the whole LifeOS add, and every detail was asked again).
 */
const FIELD_NOUNS = String.raw`(?:reminders?|notifications?|alerts?|alarms?|notes?|descriptions?|locations?|places?|venues?|costs?|expenses?|repeats?|recurrences?|end\s+times?|durations?|guests?|invites?|invitations?)`;
const EN_FIELD_NO = new RegExp(
  [
    String.raw`\b(?:there\s+is\s+|there's\s+|there\s+are\s+)?no\s+need\s+(?:for|of)\s+(?:a|an|any|the)?\s*(?:such\s+)?(?:(?:more|extra|other)\s+)?${FIELD_NOUNS}\b`,
    String.raw`\bno\s+(?:(?:any|the|a|an|more|extra)\s+)?${FIELD_NOUNS}\b(?:\s+(?:needed|necessary|required|please))?`,
    String.raw`\b(?:i\s+)?(?:don't|dont|do\s+not)\s+(?:need|want|add|set|put)\s+(?:a|an|any|the)?\s*(?:(?:more|extra|other)\s+)?${FIELD_NOUNS}\b`,
    String.raw`\bwithout\s+(?:a|an|any)?\s*${FIELD_NOUNS}\b`,
    String.raw`\b${FIELD_NOUNS}\s+(?:aren't|isn't|are\s+not|is\s+not|not)\s+(?:needed|necessary|required)\b`,
    String.raw`\b(?:it\s+)?(?:doesn't|does\s+not|won't|will\s+not|never)\s+repeats?\b`,
    String.raw`\bno\s+(?:specific\s+|particular\s+|set\s+)?time\b`,
  ].join("|"),
  "giu",
);
const JP_FIELD_NO = /(?:リマインダー|リマインド|通知|アラーム|繰り返し|場所|メモ|費用|時間)(?:は|も)?(?:いらない|要らない|なし|無し|不要|なくていい|大丈夫|ない)/g;
/**
 * What's being added, when it's one of those detail words itself: "add a reminder to call mom", "set an alarm",
 * "remind me", "make a note", 「リマインダーを追加して」. Then "don't add a reminder" is a no to it, not a detail.
 */
const EN_SUBJECT = /\b(?:add|set|create|make|put|schedule|book|save|write|jot)\s+(?:me\s+)?(?:up\s+)?(?:a|an|the|my|one|another|new)?\s*(?:[\p{L}-]+\s+)?["“]?(reminder|alarm|note|notification|alert)s?\b|\b(remind)\s+(?:me|us)\b/giu;
const JP_SUBJECT: [RegExp, string][] = [
  [/(?:リマインダー|リマインド)(?:を|の)?(?:追加|設定|登録|入れ|作)|リマインドして/, "reminder"],
  [/アラーム(?:を|の)?(?:追加|設定|セット|入れ|作)/, "alarm"],
  [/メモ(?:を|の)?(?:追加|作|書|取)/, "note"],
];
function subjectNouns(about: readonly string[]): Set<string> {
  const found = new Set<string>();
  for (const text of about) {
    for (const match of text.replace(/[’‘]/g, "'").matchAll(EN_SUBJECT)) found.add((match[1] ?? "reminder").toLowerCase().replace(/^remind$/, "reminder"));
    for (const [pattern, noun] of JP_SUBJECT) if (pattern.test(text)) found.add(noun);
  }
  return found;
}
const JP_NOUN: Record<string, RegExp> = { reminder: /リマインダー|リマインド|通知/, alarm: /アラーム/, note: /メモ/, notification: /通知/, alert: /通知/ };

/**
 * The text without its answers about one detail ("no reminder", 「通知はいらない」): what's left may still say no to the
 * event. `about`: the owner's words behind the request; a detail word that names the thing being added ("add a
 * reminder to call mom" → "don't add a reminder") is never stripped.
 */
export function withoutFieldAnswers(text: string, about: readonly string[] = []): string {
  const subject = subjectNouns(about);
  const keep = (match: string) => [...subject].some((noun) => new RegExp(String.raw`\b${noun}`, "i").test(match) || JP_NOUN[noun]?.test(match));
  return text
    .replace(/[’‘]/g, "'")
    .replace(EN_FIELD_NO, (match) => (keep(match) ? match : " "))
    .replace(JP_FIELD_NO, (match) => (keep(match) ? match : " "))
    .replace(/\s+/g, " ")
    .trim();
}

/** The message says no only to details ("No reminder.", "No, no reminders", 「通知はいらない」), and nothing else. */
export function onlyFieldAnswers(text: string, about: readonly string[] = []): boolean {
  const said = text.replace(/[’‘]/g, "'").replace(/\s+/g, " ").trim();
  const answered = withoutFieldAnswers(said, about);
  return answered !== said && words(answered).every((word) => FIELD_ANSWER_FILLER.has(word));
}

/**
 * The message ends what they asked for: a no, "never mind", "cancel that", 「やっぱりいい」. A no about one detail
 * ("no reminder") doesn't, unless that detail is what they asked to add (`about`, the words behind the request).
 */
export function declines(given: string, about: readonly string[] = []): boolean {
  // "No need to read it back", "don't ask me again": about her asking, never a no to the change.
  const text = given.replace(/[’‘]/g, "'").replace(EN_KEEP_FIRST, " ");
  if (!/[\p{L}\p{N}]/u.test(text)) return false;
  if (onlyFieldAnswers(text, about)) return false;
  // A no to the very thing being added ("add a reminder to call mom" → "I don't need the reminder").
  const said = text.replace(/[’‘]/g, "'");
  if (about.length && withoutFieldAnswers(said, about) !== withoutFieldAnswers(said)) return true;
  return declinesAll(withoutFieldAnswers(text, about));
}
/** What may stand beside a no about a detail and still leave only that answer: "No, no reminders, thanks". */
const FIELD_ANSWER_FILLER = new Set(["no", "nope", "nah", "and", "so", "ok", "okay", "yeah", "yes", "thanks", "thank", "you", "please", "uh", "um", "ah", "oh", "as", "such", "also", "too", "then", "it's", "its", "that's", "thats", "fine"]);

function declinesAll(text: string): boolean {
  const trimmed = bare(text);
  if (!trimmed) return false;
  if (hasJapanese(trimmed)) return JP_DECLINE.test(trimmed.replace(/\s+/g, ""));
  if (EN_DECLINE.test(trimmed)) return true;
  const tokens = words(trimmed);
  return tokens.length > 0 && tokens.length <= 5 && tokens.some((word) => EN_DECLINE_CORE.has(word)) && tokens.every((word) => EN_DECLINE_WORDS.has(word));
}

/**
 * Not now, but not a no (16 Dec, owner: "not yet" should hold a change read back, so a later yes sends it): "not
 * yet", "wait", "hold on", "one sec", "later", 「まだ」「ちょっと待って」「保留で」. The whole message is the wait;
 * "no wait", "cancel", 「キャンセル」 and "never mind" are no's.
 */
const EN_DEFER =
  /^(?:(?:um+|uh+|hmm+|oh|ah|ok(?:ay)?|wait)[,.!]?\s+)?(?:not\s+(?:yet|now|just\s+yet|right\s+now)|wait(?:\s+(?:a\s+(?:sec(?:ond)?|bit|minute|moment)|for\s+now|up))?|hold\s+(?:on|up)|hang\s+on|one\s+(?:sec(?:ond)?|moment|minute)|just\s+a\s+(?:sec(?:ond)?|moment|minute)|give\s+me\s+a\s+(?:sec(?:ond)?|moment|minute)|(?:maybe\s+)?later|let\s+me\s+think(?:\s+about\s+it)?)(?:[,.!…\s]+(?:please|thanks|for\s+now|first|ok(?:ay)?))*[.!…\s]*$/i;
// 「今はいい」「まだいい」 are a soft no, never a wait (16 Dec review): they drop the change (JP_DECLINE).
const JP_DEFER = /^(?:まだ(?:だよ|です|待って|かな|ちょっと)?|ちょっと待って(?:ね|て)?|待って(?:ね|て)?|あとで|後で|保留(?:で|にして|して)?(?:ね|お願い)?|今じゃない|考えさせて|ちょっと考え(?:る|させて))[。！!…\s]*$/;
/** The hub's own words for holding a change on a wait: her reply says this and nothing else (16 Dec review). */
export const HOLD_LINE = { en: "Okay, I'll hold it.", ja: "わかった、保留にしておくね。" } as const;

/** Words a reply that only holds the change may use: an okay, holding it, and waiting for their word. Never an offer. */
const HOLD_WORDS = new Set(
  "okay ok sure alright all right got it i'll i will i'm am hold holding keep keeping it that this them for now then wait waiting until till when whenever you you're say so go ahead the word no problem rush nothing sent added yet ready just let me know".split(" "),
);
const JP_HOLD_PIECES = /わかった|わかりました|了解|うん|はい|オッケー|あら|そう|じゃあ|では|まだ|なの|のね|保留|待って|待つ|そのまま|置いて|おく|とく|おきます|しておく|しとく|して|にして|に|いる|ます|わ|ね|よ|急がなくていい|大丈夫|決まったら|言って|ちょうだい|ください|[、。！!…\s]/g;

/**
 * Her reply after a wait only holds the change (16 Dec review: "I can pull up your pity meanwhile if you like",
 * then "yes", sent it): the hub's hold line, or one short sentence of an okay and holding it, with no question and
 * no offer. Only then is their next yes to the change.
 */
export function holdOnly(reply: string | null | undefined): boolean {
  const text = (reply ?? "").replace(/[’‘]/g, "'").trim();
  if (!text) return false;
  if (text === HOLD_LINE.en || text === HOLD_LINE.ja) return true;
  if (/[?？]/.test(text) || sentences(text).length > 1) return false;
  if (hasJapanese(text)) return text.length <= 30 && !text.replace(JP_HOLD_PIECES, "");
  const tokens = text.toLowerCase().match(/[a-z']+/g) ?? [];
  return tokens.length > 0 && tokens.length <= 12 && tokens.every((word) => HOLD_WORDS.has(word));
}

export function defers(text: string): boolean {
  const given = text.replace(/[’‘]/g, "'").trim();
  if (!given || /[?？]\s*$/.test(given)) return false;
  return hasJapanese(given) ? JP_DEFER.test(given.replace(/\s+/g, "")) : EN_DEFER.test(given);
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
  return standingFrom(earlier, nowMs, settledAt, who).kinds;
}

/** `standingKinds`, with the owner's words from the request on (and the offer a yes in it agreed to), and those messages. */
function standingFrom(
  earlier: readonly OwnerLine[],
  nowMs: number,
  settledAt: number | null,
  who?: { speaker: string; arrivedFrom?: string | null },
): { kinds: ChangeKind[]; words: string[]; lines: OwnerLine[] } {
  const none = { kinds: [], words: [], lines: [] };
  if (!Number.isFinite(nowMs)) return none;
  const recent = earlier.slice(-STANDING_MESSAGES);
  for (let index = recent.length - 1; index >= 0; index -= 1) {
    const line = recent[index]!;
    if (!Number.isFinite(line.at) || line.at > nowMs + CLOCK_SKEW_MS || nowMs - line.at > STANDING_MS) return none;
    if (settledAt !== null && line.at <= settledAt) return none;
    const all = changesAsked(line.text, line.replyBefore);
    const asked = all.filter((kind) => STANDS.includes(kind));
    if (asked.length) {
      // The same kind asked again ("so just go ahead put the event", a yes to her "want me to add it?") carries on
      // the request before it: its details were in the messages between (14 Dec).
      let from = index;
      for (let older = index - 1; older >= 0; older -= 1) {
        const earlierLine = recent[older]!;
        if (!Number.isFinite(earlierLine.at) || nowMs - earlierLine.at > STANDING_MS || (settledAt !== null && earlierLine.at <= settledAt)) break;
        const kinds = changesAsked(earlierLine.text, earlierLine.replyBefore);
        if (kinds.some((kind) => !STANDS.includes(kind)) || declines(earlierLine.text)) break;
        if (kinds.some((kind) => asked.includes(kind))) from = older;
        else if (kinds.length) break;
      }
      if (who && !handledBy(recent.slice(from), who.speaker, who.arrivedFrom ?? null)) return none;
      const lines = recent.slice(from);
      return { kinds: asked, words: lines.flatMap((kept) => ownWords(kept.text, kept.replyBefore)), lines };
    }
    // A draft or an undo asked for then is a newer request: what came before it doesn't stand past it.
    if (all.length || declines(line.text, recent.slice(0, index).map((kept) => kept.text))) return none;
  }
  return none;
}

/** The owner's words behind what one message asks: the message, and her offer when it's a yes to one. */
function ownWords(ownerText: string, previousReply?: string): string[] {
  if (!previousReply) return [ownerText];
  const offered = offeredKinds(previousReply);
  return offered.length && confirmAnswer(ownerText, offered) === "yes" ? [ownerText, ...offerClauses(previousReply).map((offer) => offer.text)] : [ownerText];
}

/**
 * "Go ahead" said outright (14 Dec, owner: "put maximum effort into sending on the first clear yes"): "so, go
 * ahead and put that", "just go ahead put the event", "go for it", "just do it", "proceed", 「そのまま入れて」「進めて」.
 * The phrase only makes the message a candidate: the rest of it must be built from words known to be safe
 * (`goAheadLeft`). A wrong "no" here only costs one read-back, so anything unknown means no (review, 14 Dec).
 */
const EN_GO_AHEAD = /\b(?:go\s+ahead|go\s+for\s+it|(?:just\s+)?do\s+it|proceed|(?:just\s+)?send\s+it|just\s+(?:add|put|save|book|schedule|send|make)\s+(?:it|that|this|them|the\s+(?:event|entry|change|changes))|(?:add|put|save|book|send)\s+(?:it|that|them)\s+(?:in\s+)?now)\b/iu;
const JP_GO_AHEAD = /進めて|すすめて|そのまま(?:入れ|いれ|追加|登録|進め|お願い)|(?:入れ|いれ|追加し|登録し)ちゃって|それで(?:お願い|いい(?:よ|です)?|大丈夫)/;

/**
 * The allowlist (review, 14 Dec: "invert the rule so the safe outcome is the default"). A go-ahead message, with
 * its event details taken out, may hold only these; a later message keeps the go-ahead only when it's wholly a
 * detail answer made of them. Anything else (a word not here, a question, a no) means one read-back.
 *
 * First, whole phrases: the ones that keep it ("don't ask me again", "no need to read it back"), taken out before
 * the check for the ones that make it a no ("No need to go ahead", "don't go ahead").
 */
const EN_KEEP_FIRST = /\b(?:and\s+)?(?:please\s+)?(?:(?:don'?t|do\s+not)\s+(?:ask|check\s+with)\s+me\s+(?:again|twice)|no\s+need\s+to\s+(?:ask\s+me\s+again|read\s+(?:it|that|this|them)\s+back)|(?:don'?t|do\s+not)\s+(?:bother\s+)?read(?:ing)?\s+(?:it|that|this|them)\s+back)\b/giu;
/** Their go-ahead turned down outright, or asked about: "No need to go ahead", "don't go ahead", "is it ok to go ahead". */
const EN_NO_GO =
  /\b(?:no\s+need\s+(?:for\s+you\s+)?to|not|don'?t|dont|never|didn'?t|won'?t|wouldn'?t|shouldn'?t|can'?t|without)\s+(?:[\p{L}'’]+\s+){0,3}?(?:go(?:ing)?\s+ahead|proceed(?:ing)?|do(?:ing)?\s+it)\b|\b(?:ok(?:ay)?|alright|fine|safe|good|right)\s+to\s+(?:go\s+ahead|proceed|do\s+it)\b/iu;
/** A wait said with a length: "go ahead in a bit", "in an hour", "one sec", "a minute". */
const EN_DELAY = /\b(?:in|after)\s+(?:a|an|one|two|few|couple|\d+)\b(?:\s+[\p{L}]+){0,2}?\s+(?:bit|while|sec(?:ond)?s?|min(?:ute)?s?|moments?|hours?|hrs?)\b|\b(?:a|one|1)\s+(?:bit|sec(?:ond)?|min(?:ute)?|moment)\b|\bin\s+a\s+(?:bit|while|sec|moment)\b/iu;
/** Phrases that say go ahead, or nothing at all. */
const EN_SAFE_PHRASES = /\b(?:just\s+)?go\s+ahead\b|\bgo\s+for\s+it\b|\b(?:just\s+)?do\s+it\b|\bproceed\b|\b(?:just\s+)?send\s+it\b|\bsure,?\s+why\s+not\b|\bsounds?\s+(?:good|great|fine)\b|\bthat'?s\s+(?:all|it)\b|\bi\s+think\b|\bi\s+trust\s+you\b|\breal\s+quick\b|\b(?:one[- ]off|one[- ]time)\b|\bit'?s\s+not\s+(?:a\s+)?(?:repeating|recurring)(?:\s+(?:one|event|thing))?\b|\bnot\s+(?:repeating|recurring)\b/giu;
/** Words that say nothing that could hold a go-ahead back, in any message. */
const SAFE_WORDS = new Set([
  // Go-ahead and yes words.
  "yes", "yeah", "yep", "yup", "ya", "sure", "ok", "okay", "alright", "please", "pls", "thanks", "thank", "cheers", "you", "cool", "great", "perfect",
  // Fillers.
  "um", "umm", "uh", "uhh", "uhm", "erm", "er", "ah", "oh", "hey", "hi", "so", "and", "just", "quickly", "quick", "obviously", "now", "then", "well", "also", "too", "as", "such",
  // Small words.
  "the", "a", "an", "it", "it's", "its", "that", "that's", "this", "there", "there's", "is", "be", "going", "to", "i", "me", "my", "for", "of", "with", "in", "on", "at", "can", "see",
  // Where it goes.
  "lifeos", "life", "os", "app", "application", "calendar", "event", "events", "entry",
]);
/** Request verbs: only in the go-ahead message itself ("add lunch… go ahead"). Later, "make it the 17th" is a change. */
const REQUEST_WORDS = new Set(["add", "put", "schedule", "book", "create", "make", "set", "save", "enter", "log", "pencil", "block"]);
/** Only in a later detail answer: "If that is one of the subcategories present" (14 Dec), its "if that is" taken out first (`LATER_IF`). */
const LATER_WORDS = new Set(["present", "available", "valid", "one", "options", "option", "list", "listed"]);
/** The one "if" a detail answer may hold: about the answer being on her list, never a condition on the change. */
const LATER_IF = /\bif\s+(?:that|it|this)(?:\s+is|'s|\s+was)\s+(?:one\s+of|available|valid|present|listed|an?\s+option)\b/giu;
/**
 * "after", "before", "from", "until" only as a time: "after work", "after 6pm", "until June", "30 minutes before".
 * Bare, they're a condition ("go ahead after Sam"), so they're never safe (`NEVER_WORDS`).
 */
const TIME_NEXT = String.raw`(?:\d|noon\b|midnight\b|work\b|school\b|class\b|today\b|tonight\b|tomorrow\b|morning\b|afternoon\b|evening\b|the\s+\d|(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*\b)`;
const EN_TIMED = new RegExp(
  [
    String.raw`\b(?:after|before|from)\s+(?=${TIME_NEXT})`,
    String.raw`\b(?:until|till)\s+(?=(?:the\s+)?\d|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b|next\b|end\b)`,
    String.raw`\b(?:\d+|a|an|one|two|three|four|five|ten|fifteen|twenty|thirty|forty[- ]?five|half\s+an?)\s+(?:sec(?:ond)?s?|min(?:ute)?s?|hours?|hrs?|days?|weeks?)\s+(?:before|ahead|early|earlier|prior)\b`,
  ].join("|"),
  "giu",
);
/** Event details: days, dates, times, lengths, repeats, reminders, which calendar, a LifeOS category. */
const DETAIL_WORDS = new Set([
  "today", "tonight", "tomorrow", "tmrw", "tmr", "morning", "afternoon", "evening", "night", "noon", "midnight", "next", "coming",
  "week", "weeks", "weekend", "weekends", "weekday", "weekdays", "day", "days", "month", "months", "year", "years",
  "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday", "mon", "tue", "tues", "wed", "thu", "thur", "thurs", "fri", "sat", "sun",
  "mondays", "tuesdays", "wednesdays", "thursdays", "fridays", "saturdays", "sundays",
  "january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december",
  "jan", "feb", "mar", "apr", "jun", "jul", "aug", "sep", "sept", "oct", "nov", "dec",
  "am", "pm", "a.m", "p.m", "o'clock", "oclock", "half", "quarter", "past", "point",
  "zero", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen",
  "seventeen", "eighteen", "nineteen", "twenty", "thirty", "forty", "fifty", "sixty", "ninety", "hundred",
  "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth", "eleventh", "twelfth", "thirteenth", "fourteenth", "fifteenth",
  "sixteenth", "seventeenth", "eighteenth", "nineteenth", "twentieth", "thirtieth",
  "from", "all", "whole", "time", "long", "lasts", "duration", "hour", "hours", "hr", "hrs", "minute", "minutes", "min", "mins",
  "repeat", "repeats", "repeating", "recurring", "recurrence", "weekly", "daily", "monthly", "yearly", "annually", "fortnightly", "every", "each", "other", "single",
  "remind", "reminder", "reminders", "notification", "notifications", "notify", "alert", "alerts", "alarm", "alarms",
  "home", "work", "personal", "family",
  "category", "categories", "subcategory", "subcategories", "type", "kind", "game", "games", "irl", "entertainment",
]);
/** Never excused, not even as a word of the event's own title: "go ahead stop" with an event called "Stop". */
const NEVER_WORDS = new Set([
  "no", "not", "don't", "dont", "never", "wait", "stop", "hold", "hang", "sec", "secs", "minute", "moment", "moments", "pause", "abort", "cancel", "later", "yet",
  "if", "unless", "once", "after", "before", "until", "till", "maybe", "but", "or", "first", "check", "confirm", "ask", "read", "back",
]);
/** Marks where the go-ahead phrase starts: the words after it may be only safe ones and details, never the event's. */
const GO_MARK = "\u2063";

/** Japanese: phrases that say go ahead or yes, request verbs (the go-ahead message only), and event details. */
const JP_SAFE_PHRASES = /そのまま(?:入れ|いれ|追加し|登録し|進め)て(?:ください|くれ|ちょうだい|おいて)?|(?:進め|すすめ)て(?:ください|くれ)?|お願い(?:します|ね|ー)?|おねがい(?:します)?|よろしく(?:ね|お願いします)?|いいよ|いいです|大丈夫(?:です|だよ)?|うん|はい|ええ|それで|ください/g;
const JP_REQUEST = /(?:入れ|いれ|追加し|登録し|入れとい|追加しとい)て|(?:追加|登録)お願い/g;
const JP_DETAILS =
  /\d{1,4}年|\d{1,2}月\d{1,2}日|\d{1,2}日|明後日|あさって|明日|あした|今日|今夜|今晩|今週|来週|再来週|毎(?:日|週|月|年)|[月火水木金土日]曜日?|(?:午前|午後)?\d{1,2}時(?:半|\d{1,2}分)?|\d{1,2}:\d{2}|\d+分前|\d+時間|\d+分|終日|一日中|繰り返し(?:なし|無し)?|単発|一回(?:だけ|きり)?|通知|リマインダー|リマインド|予定|イベント|カレンダー|まで|から|前/g;
/** What may stand alone between the details once they're out: particles and the like. */
const JP_PARTICLES = new Set(["に", "を", "の", "で", "が", "は", "と", "へ", "も", "ね", "よ", "には", "では", "とは", "にも", "の日", "で、", "って"]);
/** A no or a wait in Japanese that nothing excuses: 「そのまま入れるな」「進めてと言うまで入れるな」「嫌」「反対」. */
const JP_NEVER = /な(?:[。.!！、]|$)|ない|ず|ダメ|だめ|駄目|嫌|いや|反対|待|まだ|保留|ストップ|キャンセル|やめ|止め|後で|あとで|かな|か[。.!！?？、]*$|[?？]/;

const enTokens = (text: string) =>
  (text.toLowerCase().normalize("NFKC").replace(/[’‘]/g, "'").match(/[a-z0-9][a-z0-9'.:-]*/g) ?? []).map((token) => token.replace(/[.:'-]+$/, ""));
const isNumber = (token: string) => /^\d+(?:[.:]\d+)*(?:st|nd|rd|th|am|pm|a\.m|p\.m|h|hr|hrs|m|min|mins)?$/.test(token);

/**
 * What's left of one message once everything known to be safe is taken out: words that must be the event's own
 * (its title, place, notes or LifeOS details) for the go-ahead to stand. In the go-ahead message only words before
 * the go-ahead phrase can be the event's; after it, only safe words and details may stand ("go ahead hang on",
 * "go ahead, Sam might bail"). A yes to her offer with no phrase has no "before". Null: something in it holds the
 * go-ahead back outright, whatever the event: a question, a no to it, a wait, a word that's never safe.
 */
function goAheadLeft(text: string, about: readonly string[], role: "go" | "later"): { left: string[]; detail: boolean } | null {
  const said = text.normalize("NFKC").replace(/[’‘]/g, "'");
  if (/[?？]/.test(said)) return null;
  // Only answers about details ("No, no reminders", 「通知はいらない」).
  if (role === "later" && onlyFieldAnswers(said, about)) return { left: [], detail: true };
  let kept = said.replace(EN_KEEP_FIRST, " ");
  if (EN_NO_GO.test(kept) || EN_DELAY.test(kept)) return null;
  if (role === "go") {
    const starts = [EN_GO_AHEAD.exec(kept)?.index, JP_GO_AHEAD.exec(kept)?.index].filter((index): index is number => index !== undefined);
    if (starts.length) {
      const index = Math.min(...starts);
      kept = `${kept.slice(0, index)}${GO_MARK}${kept.slice(index)}`;
    }
  }
  const answered = withoutFieldAnswers(kept, about);
  let detail = answered !== kept.replace(/\s+/g, " ").trim();
  let phrased = withoutNames(answered)
    .replace(EN_SAFE_PHRASES, (match) => {
      if (/one|repeat|recurr/i.test(match)) detail = true;
      return " ";
    })
    .replace(EN_TIMED, () => ((detail = true), " "));
  if (role === "later") phrased = phrased.replace(LATER_IF, " ");
  // A clause that opens like a question, its "?" lost to speech: "is it ok to…", "do you think…".
  const clauses = sentences(phrased.split(GO_MARK).join("")).flatMap((sentence) => sentence.split(/\s*[,;:]\s*/));
  if (clauses.some((part) => EN_ASKS_OPEN.test(part.trim()))) return null;
  if (hasJapanese(phrased) && JP_NEVER.test(phrased.replace(/\s+/g, ""))) return null;
  /** One side of the go-ahead phrase: what's left in it, or null for a word that's never safe. */
  const side = (part: string): string[] | null => {
    const left: string[] = [];
    let latin = part;
    if (hasJapanese(part)) {
      let japanese = part.replace(/\s+/g, "").replace(JP_FIELD_NO, () => ((detail = true), " "));
      japanese = japanese.replace(JP_SAFE_PHRASES, " ").replace(JP_DETAILS, () => ((detail = true), " "));
      if (role === "go") japanese = japanese.replace(JP_REQUEST, " ");
      // Latin words and numbers inside it are checked as English; particles alone say nothing.
      latin = japanese.replace(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]+/gu, (run) => {
        if (!JP_PARTICLES.has(run)) left.push(run);
        return " ";
      });
    }
    for (const token of enTokens(latin)) {
      for (const word of token.includes("-") ? token.split("-").filter(Boolean) : [token]) {
        if (NEVER_WORDS.has(word)) return null;
        if (DETAIL_WORDS.has(word) || isNumber(word)) detail = true;
        else if (SAFE_WORDS.has(word) || (role === "go" && REQUEST_WORDS.has(word)) || (role === "later" && LATER_WORDS.has(word))) continue;
        else left.push(word);
      }
    }
    return left;
  };
  const marked = phrased.indexOf(GO_MARK);
  const before = role === "later" ? phrased : marked >= 0 ? phrased.slice(0, marked) : "";
  const after = role === "later" ? "" : marked >= 0 ? phrased.slice(marked + GO_MARK.length) : phrased;
  const early = side(before);
  const late = side(after);
  if (!early || !late || late.length) return null;
  return { left: early, detail: detail || early.length > 0 };
}

/** Each leftover is one of these words: an English word of theirs, or a Japanese run that's only theirs and particles. */
function allKnown(left: readonly string[], vocabulary: readonly string[]): boolean {
  const known = new Set(vocabulary.flatMap((text) => enTokens(text).flatMap((token) => [token, ...token.split("-")])));
  const runs = vocabulary
    .flatMap((text) => text.normalize("NFKC").match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]{2,}/gu) ?? [])
    .sort((a, b) => b.length - a.length);
  return left.every((item) => {
    if (!hasJapanese(item)) return known.has(item);
    let rest = item;
    for (const run of runs) rest = rest.split(run).join(" ");
    return rest
      .split(/[\s、。,.!！・「」『』]+/)
      .filter(Boolean)
      .every((piece) => JP_PARTICLES.has(piece));
  });
}

/**
 * The leftovers all belong to this event. Those before the go-ahead phrase may be its title, place or notes
 * (`words`) or its LifeOS details (`details`); those in a later answer only its details: a later answer that
 * names the title ("hang on" with an event called "Hang out") excuses nothing.
 */
export function goAheadClear(ahead: Pick<GoAhead, "left" | "laterLeft">, words: readonly string[], details: readonly string[] = []): boolean {
  return allKnown(ahead.left, [...words, ...details]) && allKnown(ahead.laterLeft, details);
}

/** A clause that opens like a question: "is it ok…", "do you think…", "did you…", "or is it too early". */
const EN_ASKS_OPEN = /^(?:(?:and|or|but|so|well|um+|uh+|hey|ok(?:ay)?|like)[\s,]+)*(?:do|does|did|is|are|was|were|should|shall|can|could|would|will|may|might|am|have|has|had|what|when|where|why|how|which|who|whose|isn't|aren't|doesn't|don't|didn't|won't|wouldn't|shouldn't)\b/i;
/** Her question asks for something, not a yes: "Which calendar?", "What time?", 「何時？」. */
const OPEN_QUESTION = /^(?:[\p{L}'’]+,\s+)?(?:what|which|when|where|who|how|why)\b|何|いつ|どこ|どれ|どの|誰|どう/iu;
/** Her reply asks them to pick: "Work calendar or Home?". */
const CHOICE = /\b[\p{L}\p{N}'’-]+\s+or\s+[\p{L}\p{N}'’-]+[^.!?。]*[?？]/iu;

/**
 * Words in her offer about one detail, not the change: "Should I add a reminder 30 minutes before?", "want me to
 * put a note on it?". A yes to that answers the detail; it's no go-ahead for the whole change.
 */
const DETAIL_OFFER = /\b(?:reminders?|alarms?|notifications?|alerts?|repeats?|recurrences?|locations?|places?|venues?|notes?|descriptions?|costs?|expenses?|durations?|guests?|invites?)\b|リマインダー|リマインド|通知|アラーム|繰り返し|場所|メモ|費用/i;
/** Her offer of the change itself, the yes counting as their go-ahead: its clauses, or [] when there's none. */
function changeOffer(reply: string): string[] {
  if (CHOICE.test(reply)) return [];
  const offers = offerClauses(reply);
  if (!offers.length || offers.some((offer) => DETAIL_OFFER.test(offer.text))) return [];
  return offers.map((offer) => offer.text);
}

/** The days and start times the text names (the reference day only places "tomorrow"-style words). */
const REFERENCE_DAY = "2026-01-05";
const whenOf = (texts: readonly string[]) => ({
  days: texts.flatMap((text) => namedDays(text, REFERENCE_DAY) ?? []),
  clocks: texts.flatMap((text) => clockMentions(text).filter((mention) => !mention.end).flatMap((mention) => mention.clocks)),
});
/** A later message names a day or a time other than the ones said up to the go-ahead: a correction. */
function corrects(text: string, before: readonly string[]): boolean {
  const now = whenOf([text]);
  const then = whenOf(before);
  return (then.days.length > 0 && now.days.some((day) => !then.days.includes(day))) || (then.clocks.length > 0 && now.clocks.some((clock) => !then.clocks.includes(clock)));
}

/** What their go-ahead stands on. */
export type GoAhead = {
  /** The owner's own messages up to and with the go-ahead (never her words). */
  upTo: string[];
  /** The owner's own messages behind the request, through the latest (never her words): what every detail is checked against. */
  said: string[];
  /** Her offer's clauses, when the go-ahead is a yes to it in their latest message: theirs only if that reply read nothing from outside. */
  offer: string[];
  /** Words in the go-ahead message, before its go-ahead phrase, that must be the event's own (`goAheadClear`). */
  left: string[];
  /** Words in the detail answers after it that must be the event's LifeOS details. */
  laterLeft: string[];
};

/**
 * Their go-ahead for what's been asked, from the request on (oldest first): the latest message that says go ahead
 * outright, or is a clear yes to her offer of the change itself, built only from safe words and the event's details
 * (`goAheadLeft`). Every message after it must be wholly a detail answer ("it's a one-off, no need for any
 * reminders", "Home, and remind me 30 minutes before", "weekly, until June"): anything else takes it back, as
 * does a new day or time when one was already said (a correction), or a bare yes to her "Work or Home?". Null when
 * there's none. The gateway still checks `left` against the event's words and the change against their words
 * (`goAheadClear`, `goAheadDetailsWhy`, `namesTarget`, `quickWhy`).
 */
function goAheadFrom(lines: readonly { text: string; replyBefore?: string }[]): GoAhead | null {
  const about = lines.map((line) => line.text);
  let at = -1;
  let offer: string[] = [];
  let left: string[] = [];
  let laterLeft: string[] = [];
  lines.forEach((line, index) => {
    const offered = line.replyBefore ? changeOffer(line.replyBefore) : [];
    const yesToOffer = offered.length > 0 && confirmAnswer(line.text, line.replyBefore ? offeredKinds(line.replyBefore) : []) === "yes";
    const outright = sentences(line.text).some((sentence) => (hasJapanese(sentence) ? JP_GO_AHEAD.test(sentence.replace(/\s+/g, "")) : EN_GO_AHEAD.test(sentence.replace(/[’‘]/g, "'"))));
    if (yesToOffer || outright) {
      const go = declines(line.text, about) || isPlainQuestion(line.text) ? null : goAheadLeft(line.text, about, "go");
      at = go ? index : -1;
      offer = go && yesToOffer ? offered : [];
      left = go ? go.left : [];
      laterLeft = [];
      return;
    }
    if (at < 0) return;
    const later = declines(line.text, about) || isPlainQuestion(line.text) ? null : goAheadLeft(line.text, about, "later");
    // A bare yes to her pending yes-or-no question ("Is that Genshin Impact?") answers it; to a choice ("Work or
    // Home?") or an open question ("Which calendar?") it says nothing.
    const asked = line.replyBefore ? sentences(line.replyBefore).filter((sentence) => /[?？]\s*$/.test(sentence)).at(-1) : undefined;
    const answersHer = Boolean(asked && !CHOICE.test(asked) && !OPEN_QUESTION.test(asked) && confirmAnswer(line.text) === "yes");
    if (!later || corrects(line.text, about.slice(0, at + 1)) || !(later.detail || answersHer)) {
      at = -1;
      offer = [];
      left = [];
      laterLeft = [];
      return;
    }
    laterLeft = [...laterLeft, ...later.left];
  });
  if (at < 0) return null;
  // Her offer counts only when the go-ahead is the latest message's yes to it.
  return { upTo: about.slice(0, at + 1), said: about, offer: at === lines.length - 1 ? offer : [], left, laterLeft };
}

/** `goAheadFrom`'s words up to the go-ahead, when its leftovers are all the event's (`goAheadClear`). */
export function goAheadWords(lines: readonly { text: string; replyBefore?: string }[], words: readonly string[] = [], details: readonly string[] = []): string[] | null {
  const ahead = goAheadFrom(lines);
  return ahead && goAheadClear(ahead, words, details) ? [...ahead.upTo, ...ahead.offer] : null;
}

/**
 * What the owner has asked her to change, as of their latest message: what it asks for itself, or,
 * when it asks for nothing, doesn't decline and isn't a plain question, a request still standing from
 * just before it (never a draft; only for the companion it was made or handed to).
 */
export function changesStanding(args: StandingArgs): ChangeKind[] {
  return standingRequest(args).kinds;
}

type StandingArgs = {
  ownerText: string;
  previousReply?: string;
  earlier?: readonly OwnerLine[];
  nowMs?: number;
  settledAt?: number | null;
  speaker?: string;
  arrivedFrom?: string | null;
};

/**
 * `changesStanding`, with the owner's own words behind it: the latest message, or the standing
 * request's messages from the ask to now (with her offer when the ask was a yes to it). With "Ask me
 * first" off, a change runs straight away only when these words name it (`namesTarget`).
 * A message that asks again for a kind already standing ("yes, go ahead" to her "want me to add it?", "so
 * just go ahead put the event") carries the earlier words on (14 Dec: the details were in the messages before).
 * `goAhead`: their words up to their go-ahead, when they've said go ahead since the request (`goAheadWords`).
 */
export function standingRequest(args: StandingArgs): { kinds: ChangeKind[]; words: string[]; goAhead: GoAhead | null } {
  const own = changesAsked(args.ownerText, args.previousReply);
  const latest = { text: args.ownerText, at: args.nowMs ?? Date.now(), replyBefore: args.previousReply };
  const about = [...(args.earlier ?? []).slice(-STANDING_MESSAGES).map((line) => line.text), args.ownerText];
  // A no or a question is never a go-ahead (review, 14 Dec: "No need to go ahead" still counted as one).
  if (declines(args.ownerText, about) || isPlainQuestion(args.ownerText) || !args.earlier?.length) {
    const quiet = declines(args.ownerText, about) || isPlainQuestion(args.ownerText);
    return { kinds: own, words: own.length ? ownWords(args.ownerText, args.previousReply) : [], goAhead: own.length && !quiet ? goAheadFrom([latest]) : null };
  }
  const who = args.speaker ? { speaker: args.speaker, arrivedFrom: args.arrivedFrom ?? null } : undefined;
  const standing = standingFrom(args.earlier, args.nowMs ?? Date.now(), args.settledAt ?? null, who);
  if (own.length) {
    if (!standing.kinds.some((kind) => own.includes(kind))) {
      // A yes to her offer: the message her offer answered is theirs too ("lunch with Sam at 1 tomorrow" → "Want me
      // to add it?" → "yeah"), when it's recent, was made to her, didn't ask or refuse anything else, and her offer is
      // about it (a word of it in her offer: "My boss moved the board review to 4pm" isn't borrowed for "add lunch").
      const asked = args.earlier.at(-1);
      const fromOffer = !requestedKinds(args.ownerText).length;
      const nowMs = args.nowMs ?? Date.now();
      const offered = args.previousReply ? offerClauses(args.previousReply).map((offer) => offer.text).join("\n") : "";
      const before =
        fromOffer &&
        asked &&
        Number.isFinite(asked.at) &&
        nowMs - asked.at <= STANDING_MS &&
        !(args.settledAt != null && asked.at <= args.settledAt) &&
        (!who || handledBy([asked], who.speaker, who.arrivedFrom ?? null)) &&
        !changesAsked(asked.text, asked.replyBefore).length &&
        !declines(asked.text) &&
        !isPlainQuestion(asked.text) &&
        sharesName(asked.text, offered)
          ? [asked]
          : [];
      return { kinds: own, words: [...before.map((line) => line.text), ...ownWords(args.ownerText, args.previousReply)], goAhead: goAheadFrom([...before, latest]) };
    }
    const lines = [...standing.lines, latest];
    return { kinds: own, words: [...standing.words, ...ownWords(args.ownerText, args.previousReply)], goAhead: goAheadFrom(lines) };
  }
  if (!standing.kinds.length) return { kinds: [], words: [], goAhead: null };
  return { kinds: standing.kinds, words: [...standing.words, args.ownerText], goAhead: goAheadFrom([...standing.lines, latest]) };
}

/** Her offer names something from their message: a word of three letters or more that isn't a generic one. */
function sharesName(message: string, offer: string): boolean {
  if (!offer.trim()) return false;
  const theirs = titleWords(message);
  const hers = [...titleWords(offer)].filter((word) => word.length >= 3 && !/^(?:you|your|yours|calendar|lifeos|life|os|it's|them|that|this|those|these)$/.test(word));
  // "Want me to add it?": only a pronoun, so it's about what they just said.
  if (!hers.length && !hasJapanese(offer)) return true;
  if (hers.some((word) => theirs.has(word))) return true;
  // Japanese runs ("サムとランチ" and "ランチ"): a shared run of two or more characters.
  const runs = offer.match(/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}ー]{2,}/gu) ?? [];
  return runs.some((run) => run.length >= 2 && message.includes(run));
}

/**
 * Words that name no event by themselves ("the meeting", "my call", "on Friday", "delete it"): a title
 * made only of these needs its time named. Days, months, change verbs, pronouns and small words.
 */
const GENERIC = new Set([
  // Small words and pronouns.
  "the", "and", "with", "for", "from", "about", "into", "onto", "this", "that", "these", "those", "there", "here", "then", "than",
  "you", "your", "yours", "our", "ours", "his", "her", "hers", "their", "theirs", "them", "they", "she", "him", "its", "mine", "myself",
  "please", "pls", "just", "also", "too", "now", "can", "could", "would", "will", "should", "want", "need", "like", "let", "lets", "let's",
  "all", "both", "one", "ones", "some", "any", "every", "each", "new", "next", "last", "other", "same", "again", "instead", "only",
  "yes", "yeah", "okay", "sure", "thanks", "thank", "what", "which", "when", "where", "who", "how", "not", "don't", "dont", "it's",
  // Calendar words.
  "event", "events", "meeting", "meetings", "call", "calls", "calendar", "calendars", "appointment", "appointments", "appt", "thing", "things",
  "day", "days", "time", "times", "week", "weeks", "month", "months", "today", "tonight", "tomorrow", "yesterday", "morning", "afternoon",
  "evening", "night", "noon", "midnight", "weekend", "hour", "hours", "minute", "minutes", "o'clock", "half", "past", "google", "apple",
  "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday", "mon", "tue", "tues", "wed", "thu", "thur", "thurs", "fri", "sat", "sun",
  "january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december",
  "jan", "feb", "mar", "apr", "jun", "jul", "aug", "sep", "sept", "oct", "nov", "dec",
  // Change verbs.
  "add", "added", "adding", "book", "booked", "schedule", "scheduled", "put", "create", "make", "set", "plan", "pencil", "block",
  "delete", "deleted", "remove", "removed", "cancel", "cancelled", "canceled", "clear", "scrap", "erase", "trash", "drop", "get", "rid",
  "move", "moved", "reschedule", "change", "changed", "rename", "edit", "update", "shift", "push", "bump", "postpone", "delay", "extend", "shorten",
  "undo", "revert", "back",
]);
const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
};
const HOUR = String.raw`(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)`;
const MERIDIEM = String.raw`(a\.?\s?m\.?|p\.?\s?m\.?)`;

/** A text's words for matching names: any case, "Rohan's" as "rohan", a plural as its singular too. */
function nameTokens(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .split(/[^\p{L}\p{N}']+/u)
    .map((word) => word.replace(/^'+|'+$/g, "").replace(/'s$/, ""))
    .filter(Boolean);
}
const stem = (word: string) => (word.length > 3 ? word.replace(/(?:es|s)$/, "") : word);
const pad = (value: number) => String(value).padStart(2, "0");

/**
 * One time said in a clause: the clocks it may mean ("4" is 04:00 or 16:00), where it is, and whether it's
 * where something ends or goes ("to 4pm", "until 5", 「16時に」 in a move, 「17時まで」), not where it is now.
 */
type ClockMention = { clocks: string[]; index: number; end: boolean };

function hourOf(word: string): number {
  return /^\d+$/.test(word) ? Number(word) : (NUMBER_WORDS[word] ?? NaN);
}

/** The clocks "4", "4pm", "16:00", "4:30" may mean: with am/pm one, without it both halves of the day. */
function clocksFor(hour: number, minute: number, meridiem?: string): string[] {
  if (!Number.isInteger(hour) || hour > 23 || minute > 59) return [];
  if (meridiem) {
    if (hour < 1 || hour > 12) return [];
    const pm = meridiem.startsWith("p");
    return [`${pad((hour % 12) + (pm ? 12 : 0))}:${pad(minute)}`];
  }
  if (hour === 0 || hour > 12) return [`${pad(hour)}:${pad(minute)}`];
  return [`${pad(hour % 12)}:${pad(minute)}`, `${pad((hour % 12) + 12)}:${pad(minute)}`];
}

/** Where a move's new time starts: after "to", "until" or an arrow ("move my 3pm to 4pm": 4pm is where it goes). */
const EN_DESTINATION = /\b(?:to|until|till|til|into)\b|→|->/i;
/** Just before a time: it's an end ("from 3 to 4", "until 5", "3–4pm"). */
const EN_END_BEFORE = /(?:\b(?:to|until|till|til|through|thru)|[-–—→]|->)\s*$/i;

/**
 * The times a clause says, in English or Japanese. In a move (`move`), anything from its "to" on is where
 * it goes, so it's marked `end` too: it doesn't name the event as it is now. 6 Dec review: "the two
 * meetups" isn't 2 o'clock, so a bare number counts only after "at", "from", "by", "around", "@" or "my".
 */
function clockMentions(text: string, move = false): ClockMention[] {
  const found: ClockMention[] = [];
  if (hasJapanese(text)) {
    const compact = text.replace(/\s+/g, "");
    const pattern = /(午前|午後)?(\d{1,2})時(?:(半)|(\d{1,2})分)?|(\d{1,2}):(\d{2})/g;
    for (const match of compact.matchAll(pattern)) {
      const index = match.index ?? 0;
      const after = compact.slice(index + match[0].length);
      let clocks: string[];
      if (match[2] !== undefined) {
        const hour = Number(match[2]);
        const minute = match[3] ? 30 : match[4] ? Number(match[4]) : 0;
        clocks = match[1] ? clocksFor(hour === 0 ? 12 : hour, minute, match[1] === "午後" ? "pm" : "am") : clocksFor(hour, minute);
      } else {
        clocks = clocksFor(Number(match[5]), Number(match[6]));
      }
      const end = /^まで/.test(after) || (move && /^(?:に|へ)/.test(after));
      if (clocks.length) found.push({ clocks, index, end });
    }
    return found;
  }
  const lower = text.toLowerCase().replace(/[’‘]/g, "'");
  const cut = move ? lower.search(EN_DESTINATION) : -1;
  const add = (clocks: string[], index: number) => {
    if (!clocks.length) return;
    const end = EN_END_BEFORE.test(lower.slice(0, index)) || (cut >= 0 && index >= cut);
    found.push({ clocks, index, end });
  };
  const patterns: [RegExp, (match: RegExpMatchArray) => string[]][] = [
    // "16:00", "4:30", "4:30pm".
    [new RegExp(String.raw`(?<![\d:])(\d{1,2}):(\d{2})(?:\s*${MERIDIEM}(?![a-z]))?(?!\d)`, "g"), (m) => clocksFor(Number(m[1]), Number(m[2]), m[3]?.replace(/[.\s]/g, ""))],
    // "4pm", "four p.m.".
    [new RegExp(String.raw`(?<![\d:\p{L}])${HOUR}\s*${MERIDIEM}(?![a-z])`, "gu"), (m) => clocksFor(hourOf(m[1]!), 0, m[2]!.replace(/[.\s]/g, ""))],
    // "at 4", "my 4", "@4", "around four": not "at 4 people", "for 2 hours", "the 2 meetups".
    [
      new RegExp(String.raw`(?:\b(?:at|from|by|around|my)\s+|@\s*)${HOUR}\b(?![:\d])(?!\s*(?:a\.?\s?m|p\.?\s?m|o'?clock|th|st|nd|rd|days?|hours?|hrs?|minutes?|mins?|people|persons?|guests?|weeks?|months?|of|%)\b)`, "g"),
      (m) => clocksFor(hourOf(m[1]!), 0),
    ],
    [new RegExp(String.raw`\b${HOUR}\s*o'?clock`, "g"), (m) => clocksFor(hourOf(m[1]!), 0)],
    [new RegExp(String.raw`\bhalf\s+past\s+${HOUR}\b`, "g"), (m) => clocksFor(hourOf(m[1]!), 30)],
    [/\bnoon\b|\bmidday\b/g, () => ["12:00"]],
    [/\bmidnight\b/g, () => ["00:00"]],
  ];
  // Where a move goes: "to 5", "until 6". Only ever an end, so it never names the event as it is now.
  if (move) patterns.push([new RegExp(String.raw`\b(?:to|until|till)\s+${HOUR}\b(?![:\d])(?!\s*(?:a\.?\s?m|p\.?\s?m|o'?clock|th|st|nd|rd|days?|hours?|hrs?|minutes?|mins?|people|weeks?|months?|of|%)\b)`, "g"), (m) => clocksFor(hourOf(m[1]!), 0)]);
  for (const [pattern, clocks] of patterns) for (const match of lower.matchAll(pattern)) add(clocks(match), match.index ?? 0);
  return found;
}

/** "2026-12-07" + n days. */
function shiftDay(day: string, days: number): string {
  const ms = Date.parse(`${day}T00:00:00Z`) + days * 86_400_000;
  return new Date(ms).toISOString().slice(0, 10);
}
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MONTH = String.raw`(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?`;
const WEEKDAYS: [RegExp, number][] = [
  [/\bsun(?:day)?s?\b|日曜/u, 0],
  [/\bmon(?:day)?s?\b|月曜/u, 1],
  [/\btue(?:s|sday)?s?\b|火曜/u, 2],
  [/\bwed(?:nesday)?s?\b|水曜/u, 3],
  [/\bthu(?:r|rs|rsday)?s?\b|木曜/u, 4],
  [/\bfri(?:day)?s?\b|金曜/u, 5],
  [/\bsat(?:urday)?s?\b|土曜/u, 6],
];

/** A real day "YYYY-MM-DD", or null (31 Feb). */
function realDay(year: number, month: number, day: number): string | null {
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? date.toISOString().slice(0, 10) : null;
}
/** "7 Dec" this year or next; "the 7th" this month or next. */
function datesFor(today: string, month: number | null, day: number): string[] {
  const year = Number(today.slice(0, 4));
  const now = Number(today.slice(5, 7));
  const out = month
    ? [realDay(year, month, day), realDay(year + 1, month, day)]
    : [realDay(year, now, day), now === 12 ? realDay(year + 1, 1, day) : realDay(year, now + 1, day)];
  return out.filter((item): item is string => item !== null);
}

/**
 * The days a text names, as "YYYY-MM-DD", from `today`: today/tonight, tomorrow, the day after, a weekday
 * (its next two), "7 Dec", "Dec 7th", "the 7th", "2026-12-07", 「明日」「金曜」「12月7日」. Null when it names none.
 */
function namedDays(text: string, today: string): string[] | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today)) return null;
  const days = new Set<string>();
  let lower = text.toLowerCase();
  const take = (pattern: RegExp, offset: number) => {
    if (pattern.test(lower)) {
      days.add(shiftDay(today, offset));
      lower = lower.replace(new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`), " ");
    }
  };
  take(/\bday\s+after\s+tomorrow\b|明後日|あさって/u, 2);
  take(/\btomorrow\b|\btmrw?\b|明日|あした/u, 1);
  take(/\byesterday\b|昨日/u, -1);
  take(/\btoday\b|\btonight\b|\bthis\s+(?:morning|afternoon|evening)\b|今日|今夜|今晩|今朝/u, 0);
  for (const match of lower.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)) {
    const day = realDay(Number(match[1]), Number(match[2]), Number(match[3]));
    if (day) days.add(day);
  }
  const monthNumber = (word: string) => MONTHS.indexOf(word.slice(0, 3)) + 1;
  for (const match of lower.matchAll(new RegExp(String.raw`\b(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?${MONTH}(?![a-z])`, "g"))) {
    for (const day of datesFor(today, monthNumber(match[2]!), Number(match[1]))) days.add(day);
  }
  for (const match of lower.matchAll(new RegExp(String.raw`\b${MONTH}\s+(\d{1,2})(?:st|nd|rd|th)?\b`, "g"))) {
    for (const day of datesFor(today, monthNumber(match[1]!), Number(match[2]))) days.add(day);
  }
  for (const match of lower.matchAll(/\bthe\s+(\d{1,2})(?:st|nd|rd|th)\b/g)) for (const day of datesFor(today, null, Number(match[1]))) days.add(day);
  const compact = text.replace(/\s+/g, "");
  for (const match of compact.matchAll(/(\d{1,2})月(\d{1,2})日/g)) for (const day of datesFor(today, Number(match[1]), Number(match[2]))) days.add(day);
  for (const match of compact.replace(/\d{1,2}月\d{1,2}日/g, "").matchAll(/(?<!\d)(\d{1,2})日/g)) for (const day of datesFor(today, null, Number(match[1]))) days.add(day);
  const weekday = new Date(`${today}T00:00:00Z`).getUTCDay();
  for (const [pattern, target] of WEEKDAYS) {
    if (!pattern.test(lower)) continue;
    const ahead = (target - weekday + 7) % 7;
    days.add(shiftDay(today, ahead));
    days.add(shiftDay(today, ahead + 7));
  }
  return days.size ? [...days] : null;
}

/** One clause of the owner's words, with the kind of change its verb asks for (or the clause it goes with). */
type OwnerClause = { text: string; kind: ChangeKind | null; message: number; sentence: number };

const CLAUSE_KINDS: readonly ChangeKind[] = ["undo", "draft", "add", "edit", "delete"];

/**
 * The owner's words in clauses, each with its kind: "delete the gym tomorrow and the dentist at 9, then add
 * coffee at 11" → delete, delete, add. A clause with no verb goes with the one before it in English and the
 * one after it in Japanese (「15時の会議、消して」); a message with no verb at all ("at 11 please") has none.
 */
function ownerClauses(words: readonly string[]): OwnerClause[] {
  const out: OwnerClause[] = [];
  words.forEach((message, messageIndex) => {
    sentences(message).forEach((sentence, sentenceIndex) => {
      const japanese = hasJapanese(sentence);
      const parts = japanese
        ? sentence.split(/[、,]\s*/).map((part) => part.trim()).filter(Boolean)
        : clauses(sentence.replace(/^[A-Z][\p{L}'-]{1,20},\s+/u, "").replace(/[.!?]+\s*$/, ""));
      const kinds = parts.map((part) => {
        const compact = part.replace(/\s+/g, "");
        return CLAUSE_KINDS.find((kind) => (japanese ? JP_VERBS[kind].test(compact) : EN_VERBS[kind].test(part))) ?? null;
      });
      if (japanese) for (let index = kinds.length - 2; index >= 0; index -= 1) kinds[index] ??= kinds[index + 1]!;
      else for (let index = 1; index < kinds.length; index += 1) kinds[index] ??= kinds[index - 1]!;
      parts.forEach((text, index) => out.push({ text, kind: kinds[index] ?? null, message: messageIndex, sentence: sentenceIndex }));
    });
  });
  return out;
}

/** The title is named in this text: a word of it (three letters or more, not a generic one), its Japanese, or the whole title. */
function titleNamed(title: string, text: string): boolean {
  if (!title.trim() || !text.trim()) return false;
  const said = new Set(nameTokens(text).flatMap((word) => [word, stem(word)]));
  const own = nameTokens(title).filter((word) => !GENERIC.has(word) && !GENERIC.has(stem(word)) && (word.length >= 3 || hasJapanese(word)));
  if (own.some((word) => said.has(word) || said.has(stem(word)))) return true;
  if (hasJapanese(title)) {
    const runs = title.match(/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}ー]{2,}/gu) ?? [];
    if (runs.some((run) => text.includes(run))) return true;
  }
  const whole = nameTokens(title).join(" ");
  return whole.length >= 3 && ` ${nameTokens(text).join(" ")} `.includes(` ${whole} `);
}

/** Every word of a new value is in their words ("at Blue Bottle" for a place of “Blue Bottle”): the owner gave it. */
function valueGiven(value: string, text: string): boolean {
  const said = new Set(nameTokens(text).flatMap((word) => [word, stem(word)]));
  const own = nameTokens(value).filter((word) => (word.length >= 3 || hasJapanese(word)) && !GENERIC.has(word));
  if (hasJapanese(value)) {
    const runs = value.match(/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}ー]{2,}/gu) ?? [];
    if (!runs.every((run) => text.includes(run))) return false;
  }
  return own.every((word) => said.has(word) || said.has(stem(word)) || /^\d+$/.test(word) && text.includes(word));
}

/**
 * The days a clause stands for: the ones it names, else the ones its sentence names, else its message
 * (only from clauses of `fits` kinds: "add coffee Friday, and cancel my 3pm" doesn't move the 3pm to
 * Friday), else today.
 */
function clauseDays(clause: OwnerClause, all: readonly OwnerClause[], fits: (item: OwnerClause) => boolean, today: string): string[] {
  const own = namedDays(clause.text, today);
  if (own) return own;
  const from = (items: OwnerClause[]) => {
    const found = items.filter(fits).flatMap((item) => namedDays(item.text, today) ?? []);
    return found.length ? found : null;
  };
  return (
    from(all.filter((item) => item.message === clause.message && item.sentence === clause.sentence)) ??
    from(all.filter((item) => item.message === clause.message)) ?? [today]
  );
}

/**
 * Why a change can't run straight away on the owner's words (null when it can), with "Ask me first" off.
 * 6 Dec rule: their own words must name the event (an add by a word of its title; an edit or delete by
 * a word of its title, or by its start time on the day they named, today when they named none), and what
 * it writes must be theirs: an add at the time and day they said, with a place and notes from their words;
 * an edit's new name, place, notes and start from their words. Only clauses asking for this kind of
 * change, or no kind ("at 11 please"), count: a time tied to an add doesn't name the event a delete takes.
 */
export function quickWhy(kind: WriteKind, target: ChangeTarget | undefined, words: readonly string[], opts: { named?: boolean } = {}): string | null {
  if (!target) return "it couldn't be matched to their words";
  const all = ownerClauses(words);
  const fits = (item: OwnerClause) => item.kind === null || item.kind === kind;
  const mine = all.filter(fits);
  const text = mine.map((item) => item.text).join("\n");
  const today = target.today ?? "";
  // `named`: the caller already checked the event is named (a go-ahead's yes to her offer may name it).
  if (!opts.named && !namesTarget(target, words, kind)) return "their own words don't name this event";
  const set = target.set ?? {};
  if (kind === "add") {
    const said = mine.flatMap((item) => clockMentions(item.text).filter((mention) => !mention.end).flatMap((mention) => mention.clocks));
    if (said.length && !(target.clock && said.includes(target.clock))) return "its time isn't the one they said";
    const days = mine.flatMap((item) => namedDays(item.text, today) ?? []);
    if (days.length && !(target.day && days.includes(target.day))) return "its day isn't the one they said";
  }
  if (set.title !== undefined && set.title.trim() && !valueGiven(set.title, text)) return "its new name isn't in their words";
  if (set.location !== undefined) {
    if (set.location.trim() ? !valueGiven(set.location, text) : kind === "edit" && !/\b(?:place|location|venue|address|where)\b|場所/i.test(text)) {
      return "the place isn't from their words";
    }
  }
  if (set.notes !== undefined) {
    if (set.notes.trim() ? !valueGiven(set.notes, text) : kind === "edit" && !/\bnotes?\b|\bdescription\b|メモ/i.test(text)) return "the notes aren't from their words";
  }
  if (kind === "edit" && set.moves) {
    if (!set.clock && !set.day) return "its new time couldn't be checked against their words";
    const clocks = mine.flatMap((item) => clockMentions(item.text, true).flatMap((mention) => mention.clocks));
    if (set.clock && set.clock !== target.clock && !clocks.includes(set.clock)) return "its new time isn't the one they said";
    const days = mine.flatMap((item) => namedDays(item.text, today) ?? []);
    if (set.day && set.day !== target.day && !days.includes(set.day)) return "its new day isn't the one they said";
  }
  return null;
}

/** "All day", "the whole day", "no time for it", 「終日」: they said it has no time. */
const ALL_DAY = /\ball[- ]?day\b|\bwhole\s+day\b|\bno\s+(?:specific\s+|particular\s+|set\s+)?time\b|終日|一日中/i;

/**
 * Why a change can't run on their go-ahead with "Ask me first" on, beyond `quickWhy` (null when it can): an add's
 * day and its time (or that it's all day) must be in their own words (review, 14 Dec: "add lunch with Sam tomorrow,
 * go ahead" ran at 22:00); an edit or delete's day too, today when they named none ("cancel tomorrow's dentist"
 * never takes the 8th's); and nothing she filled in that they never mentioned (`target.unsaid`). `said`: the owner's
 * own messages only, never her offer.
 */
export function goAheadDetailsWhy(kind: WriteKind, target: ChangeTarget, said: readonly string[]): string | null {
  const today = target.today ?? "";
  const mine = ownerClauses(said).filter((item) => item.kind === null || item.kind === kind);
  const days = mine.flatMap((item) => namedDays(item.text, today) ?? []);
  if (kind === "add") {
    if (!target.day || !days.includes(target.day)) return "its day isn't one they said";
    if (target.clock) {
      const clocks = mine.flatMap((item) => clockMentions(item.text).filter((mention) => !mention.end).flatMap((mention) => mention.clocks));
      if (!clocks.includes(target.clock)) return "its time isn't one they said";
    } else if (!ALL_DAY.test(said.join("\n"))) return "they didn't say it's all day";
  } else if (target.day && (days.length ? !days.includes(target.day) : target.day !== target.today)) {
    return "its day isn't the one they said";
  }
  if (target.unsaid?.length) return `they never mentioned its ${target.unsaid.join(", ")}`;
  return null;
}

/**
 * The owner's own words name this change's event: a word of its title (three letters or more, not a
 * generic one like "meeting", "Friday" or "delete"), its whole title, or, for an edit or delete (the event
 * as it is now), its start time where they said it as the event now ("cancel my 3pm", not "move it to
 * 3pm"), on a day they named (today when they named none). Only their clauses asking for this kind of
 * change, or none, count. Text from a service proposing one more change of a kind they asked for doesn't
 * name what they named, so it waits for their yes instead of running.
 */
export function namesTarget(target: ChangeTarget, words: readonly string[], kind: WriteKind): boolean {
  const all = ownerClauses(words);
  const fits = (item: OwnerClause) => item.kind === null || item.kind === kind;
  const mine = all.filter(fits);
  if (!mine.length) return false;
  if (target.title && titleNamed(target.title, mine.map((item) => item.text).join("\n"))) return true;
  if (kind === "add" || !target.clock || !target.day || !target.today) return false;
  return mine.some(
    (clause) =>
      clockMentions(clause.text, clause.kind === "edit").some((mention) => !mention.end && mention.clocks.includes(target.clock!)) &&
      clauseDays(clause, all, fits, target.today!).includes(target.day!),
  );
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

/** A read-back in Japanese (LifeOS's, in a Japanese chat): kana outside its quoted title. */
export function isJapaneseReadBack(summary: string): boolean {
  return /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(summary.replace(/「[^」]*」|“[^”]*”/g, ""));
}

/** Her reply has the hub's read-back in it, word for word and whole (in Japanese too: never her own paraphrase). */
export function saysReadBack(reply: string, summary: string): boolean {
  return readBackCount(reply, summary) > 0;
}

/** Small words that say nothing about which event: "at 4:30 p.m.", "on the". */
const TITLE_FILLER = new Set(["at", "on", "in", "of", "to", "for", "a", "an", "am", "pm"]);

/**
 * The words that tell one change's event from another: digits ("4.0", "4:30") and words of two letters or more,
 * without generic ones ("today", "event", "add"). "Add “4.0 live stream at 4:30 p.m. today”" → 4.0, live, stream, 4:30.
 */
function titleWords(text: string): Set<string> {
  const found = text
    .toLowerCase()
    .normalize("NFKC")
    .replace(/[’‘]/g, "'")
    .match(/\d+(?:[.:]\d+)*|[\p{L}][\p{L}']+|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]+/gu);
  return new Set((found ?? []).map((word) => word.replace(/'s$/, "")).filter((word) => !GENERIC.has(word) && !TITLE_FILLER.has(word)));
}

/**
 * Two titles name the same event, near enough (owner, 11 Dec: a call made again with its fields fixed is the
 * same change): the same words, one's words all in the other's (at least two of them), or most words shared.
 * “4.0 live stream at 4:30 p.m. today” and “4.0 Wuthering Waves live stream at 4:30 p.m.” are; “4.0 … at 4:30”
 * and “4.8 … at 5” aren't.
 */
export function sameTitle(a: string, b: string): boolean {
  const one = titleWords(a);
  const two = titleWords(b);
  if (!one.size || !two.size) return a.trim().toLowerCase() === b.trim().toLowerCase() && Boolean(a.trim());
  const shared = [...one].filter((word) => two.has(word)).length;
  const small = Math.min(one.size, two.size);
  const union = one.size + two.size - shared;
  if (shared === small && small >= Math.min(2, Math.max(one.size, two.size))) return true;
  return shared / union >= 0.5;
}

/** Most of a title's words are in this text: her reply names the change. */
export function mentionsTitle(title: string, text: string): boolean {
  const own = titleWords(title);
  if (!own.size) return false;
  const said = titleWords(text);
  const shared = [...own].filter((word) => said.has(word)).length;
  return shared >= Math.max(1, Math.ceil(own.size * 0.6));
}
