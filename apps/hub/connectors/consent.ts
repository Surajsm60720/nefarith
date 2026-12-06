/**
 * The owner's say-so for connector changes, read from their own words (the
 * same kind of check the Mac actions use, app-actions.ts `asksToOpen`).
 *
 * Draft: their latest message asks for something to be written, made, added
 * or copied, or is a short yes to her offer to do it.
 * Write: their message after she read the change back is a clear yes, and
 * nothing else. "Yes, but at 11" is a change, not a yes; so is anything
 * longer than a short answer.
 */

const EN_DRAFT =
  /\b(?:draft|write|compose|reply|respond|answer|copy|make|create|add|put|schedule|book|set up|prepare|jot|note down|send|start|new|edit|change|move|update|rename|delete|remove|cancel|clear)\b/i;
const JP_DRAFT = /下書き|書いて|かいて|作って|つくって|返信|返事|コピー|追加|入れて|いれて|予定|登録|変更|変えて|消して|削除|移動|直して/;

/** Her reply offered to do something ("Want me to draft a reply?", "Shall I add it?"). */
const OFFER = /\b(?:want me to|should i|shall i|do you want|would you like|i can|i could)\b|しようか|しましょうか|します[かか]|いい[？?]/i;

/** A short, plain yes, with nothing changed or added. */
const EN_YES_WORDS = new Set([
  "yes", "yeah", "yep", "yup", "yea", "ya", "sure", "ok", "okay", "alright", "absolutely", "definitely", "certainly", "please", "pls",
  "do", "it", "go", "ahead", "for", "that's", "thats", "fine", "good", "great", "perfect", "correct", "right", "sounds", "confirm", "confirmed",
  "thanks", "thank", "you", "yes,", "now", "just", "send", "add", "make", "that", "one", "looks", "all", "set", "proceed", "thing", "save",
]);
/** At least one of these must be there: "that one" alone isn't a yes. */
const EN_YES_CORE = new Set(["yes", "yeah", "yep", "yup", "yea", "ya", "sure", "ok", "okay", "alright", "absolutely", "definitely", "certainly", "confirm", "confirmed", "proceed", "perfect", "correct"]);
const EN_YES_PHRASES = ["go ahead", "do it", "go for it", "sounds good", "looks good", "that's right", "thats right", "that's fine", "all good", "send it", "add it", "save it", "sure thing"];
const EN_NO = /\b(?:no|nope|nah|not|don't|dont|do not|never|stop|cancel|wait|hold on|hang on|but|instead|change|actually|rather|except|only if|unless|later|maybe|hmm+|wrong)\b/i;

const JP_YES =
  /^(?:(?:うん|うんうん|はい|ええ|いいよ|いいね|いいです|いいですよ|お願い(?:します|ね)?|おねがい(?:します)?|よろしく(?:ね|お願いします)?|どうぞ|やって|やっていいよ|進めて|すすめて|それで(?:いい|お願い)(?:よ|です|します)?|オッケー|おっけー|ok|okay|yes)(?:ー|〜)*)+$/;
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
  if (/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u.test(trimmed)) {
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
  if (/ (?:yeah|yes|sure) right | oh sure /.test(joined)) return null;
  const core = tokens.some((word) => EN_YES_CORE.has(word)) || EN_YES_PHRASES.some((phrase) => joined.includes(` ${phrase} `));
  return core && tokens.every((word) => EN_YES_WORDS.has(word)) ? "yes" : null;
}

/** The owner's latest message asks for a draft-type change (or says yes to her offer of one). */
export function asksForChange(ownerText: string, previousReply?: string): boolean {
  if (EN_DRAFT.test(ownerText) || JP_DRAFT.test(ownerText)) return true;
  if (!previousReply || !OFFER.test(previousReply)) return false;
  return confirmAnswer(ownerText) === "yes";
}
