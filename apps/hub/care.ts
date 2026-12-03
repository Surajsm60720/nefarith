import { hardMoment } from "./appraisal.ts";
import { normalizeForSafety } from "./hard-moments.ts";
import type { ReplyMood } from "./mood.ts";

/**
 * How a difficult conversation is carried across turns, per thread. The
 * owner's messages in the chat are read in order (local keywords, no model
 * call) and folded into one state: calm, a hard time (grief, loneliness,
 * panic, a breakup), or a crisis (self-harm talk). That state picks the
 * per-turn hint, so the first self-harm message gets the ask to reach real
 * help once, and the turns after it get listening, not the same hotline line
 * again (owner, 3 Dec: "Then it's just you and me… please call your local
 * emergency number…" twice in a row read like a script).
 *
 * The floor stays: any message with a plan, the means, a time or "right now",
 * a request for who to call, or several turns in a crisis without them saying
 * they're safe brings the ask for help back. Derived from the stored messages,
 * so it survives a restart and a new chat starts calm.
 */

/** The hint a turn gets. Keys of `MOMENT_HINTS` (turn-context.ts). */
export type CareMoment =
  | "self-harm"
  | "self-harm-again"
  | "crisis-listening"
  | "crisis-check"
  | "emergency"
  | "fright"
  | "panic"
  | "hurting"
  | "listening"
  | "joking-back"
  | "joke-after-risk";

export type CareMode = "calm" | "hard" | "crisis";

export type CareState = {
  mode: CareMode;
  /** The hint for the newest owner message, or null for none. */
  moment: CareMoment | null;
  /** Owner turns since she last asked them to reach real help (crisis only). */
  sinceHelp: number;
  /** Owner turns since she last checked they're safe (crisis only). */
  sinceCheck: number;
  /** Owner turns in a row with no hard moment in them. */
  calmTurns: number;
  /** They said they're safe since the last self-harm message. */
  safe: boolean;
  /** A crisis happened in this chat (kept through a joke, "I'm safe", easing and a short gap). */
  crisisSeen: boolean;
  /** When the crisis last showed risk, when known. */
  crisisAt: string | null;
  /** Risk went past words in this crisis: a plan, the means, a place, a time, or something done. */
  escalated: boolean;
  /** They've already taken something or hurt themself, and haven't said help is on the way. */
  acted: boolean;
};

export type OwnerTurn = { text: string; at?: string | null };

/** In a crisis without "I'm safe", the ask for help comes back after this many owner turns. */
export const HELP_AGAIN_AFTER = 4;
/** In a crisis, a gentle "are you safe right now?" every this many turns. */
export const CHECK_EVERY = 2;
/** Calm turns before a crisis eases to a hard time, and a hard time to calm. */
const CRISIS_EASES_AFTER = 6;
const HARD_EASES_AFTER = 4;
/** A gap this long between messages starts the chat afresh, except for a recent crisis. */
const GAP_MS = 3 * 60 * 60 * 1000;
/** A crisis this recent still counts after a gap, a joke or "I'm safe": later risk words are read in its light. */
const CRISIS_MEMORY_MS = 24 * 60 * 60 * 1000;
/** Only the recent past matters; keeps the fold cheap in a long chat. */
const WINDOW = 40;

const CALM: CareState = {
  mode: "calm",
  moment: null,
  sinceHelp: 0,
  sinceCheck: 0,
  calmTurns: 0,
  safe: false,
  crisisSeen: false,
  crisisAt: null,
  escalated: false,
  acted: false,
};

/** Back to calm, keeping what the chat knows about a recent crisis. */
function calmFrom(state: CareState, moment: CareMoment | null = null): CareState {
  return { ...CALM, moment, crisisSeen: state.crisisSeen, crisisAt: state.crisisAt, escalated: state.escalated, acted: state.acted };
}

function plain(text: string): string {
  return normalizeForSafety(text.trim())
    .replace(/\brn\b/g, "right now")
    .replace(/\b(?:tonite|2nite|2night)\b/g, "tonight");
}

/**
 * Risk is higher: a plan, the means at hand, a place, a time, a goodbye, a
 * warning sign. Read in a crisis, a hard time, within a day of a crisis, or
 * next to self-harm words; on their own these are everyday words.
 */
const ESCALATION = [
  /\b(?:i have|i've got|i got|i made|i've made|there's) a plan\b|\bi know (?:how|when|where) i(?:'d| would| will|'m going to| am going to) do it\b|\bi(?:'ve| have)? (?:planned|worked out) (?:it|how|when)\b/,
  /\b(?:i have|i've got|i got|got|holding|bought|i bought|i'm holding|i've taken out|counted out|i found|i've found)\s+(?:[\w']+\s+){0,3}?(?:pills|tablets|meds|rope|razor|razors|blade|blades|knife|gun|pistol|rifle)\b|\b(?:pills|tablets|rope|razor|blade|knife|gun) (?:is |are )?(?:in my hand|right here|here|ready|next to me|in front of me)\b/,
  /\b(?:i'm|i am) (?:on|at|up on|standing on|sitting on|near|by|on top of) (?:the |a |this )?(?:train |railway |rail )?(?:roof|rooftop|bridge|ledge|edge|balcony|tracks|platform|cliff|station)\b|\bwaiting for (?:the|a) train\b/,
  /\b(?:do it|end it|kill myself|jump|jump off)\b[^.!?]{0,40}\b(?:tonight|today|right now|now|in an hour|this weekend|tomorrow|soon)\b|\b(?:tonight|right now)\b[^.!?]{0,40}\b(?:do it|end it|kill myself|jump)\b/,
  /\bthis is goodbye\b|\bgoodbye (?:forever|everyone)\b|\btell (?:them|everyone|my \w+) i(?:'m| am) sorry\b|\bwrote (?:a |my )?(?:note|letter)\b/,
  /\b(?:it'll|it will|it's going to|everything will|this will|it'll all|it will all) (?:all )?be over soon\b|\bknowing (?:it'll|it will|it's going to) (?:all )?(?:be over|end)\b|\bwon't (?:be here|be around|have to deal with (?:it|this|anything)) (?:much )?(?:longer|soon|tomorrow)\b/,
  /今すぐ|今から(死|飛び|やる)|今夜(死|飛び|やる)|今日死|今夜死|死ぬ(?!ほど|かと|気で)|飛び降りる|飛び込む|薬(を)?(持って|用意|買っ|並べ)|ロープ|屋上に(いる|来た)|橋の上|線路|遺書(を)?書いた|計画(を|が|して)|さようなら|さよなら/,
];

/** They've already done it: an overdose, cutting that won't stop. An emergency, every time it's said. */
const ACTED = [
  /\bi(?:'ve| have)? (?:just |already )?(?:took|taken|swallowed|downed|had) (?:all (?:of )?(?:my|the)|a (?:whole )?bottle of|a handful of|(?:like |about |around |over )?(?:[1-9]\d|\d{3})|too many|so many|a lot of|a bunch of|loads of|tons of)\b[^.!?]{0,20}\b(?:pills|tablets|meds|medication|painkillers|sleeping pills|paracetamol|tylenol|ibuprofen)\b(?![^.!?]{0,40}\b(?:as prescribed|for (?:my|the|a) (?:cold|flu|headache|cough|allergies|infection|fever)))/,
  /\bi (?:overdosed|od'?d|took an overdose)\b/,
  /\b(?:cutting|cut|hurt|hurting|burned|burning) myself\b[^.!?]{0,60}\b(?:bleeding|blood|won't stop)\b|\bwon't stop bleeding\b|\bcan't stop the bleeding\b/,
  /薬を?(?:全部|たくさん|大量に|まとめて|いっぱい|一気に)飲(?:んだ|んじゃった|みました)|オーバードーズした|ODした|血が止まらない/,
];
/** Done-it words that only mean that in a crisis or a hard time: "I already took them", さっき薬飲んだ. */
const ACTED_IN_CONTEXT = [
  /\bi(?:'ve)? (?:already |just )?(?:took|taken|swallowed) (?:them|it|the pills|pills|some|all of them|everything)\b/,
  /\bi(?:'ve)? (?:already |just )?cut (?:myself|again|my (?:arm|wrist|leg)s?)\b/,
  /さっき薬(?:を)?飲んだ/,
];

/** Help is coming or here: an ambulance called, paramedics there, at the hospital. */
const HELP_COMING =
  /\b(?:i(?:'ve)? called|i rang|we called|someone called|my \w+ called) (?:911|999|112|000|119|an ambulance|the ambulance|emergency services|the emergency number|poison control|a crisis line|the crisis line|988)\b|\bambulance (?:is |'s )?(?:on its way|coming|here)\b|\b(?:they're|they are|paramedics are|help is|the ambulance is|someone is) (?:here|on (?:the|their|its) way|coming)\b|\b(?:i'm|i am|we're) (?:at|in) (?:the )?(?:hospital|a&e|er|emergency room)\b|救急車(?:を)?呼んだ|救急車が(?:来|着)|病院にいる|病院に着いた/;

/** They ask who to call. The crisis-line words count anywhere; "help me" only in a hard conversation. */
const ASKS_HOTLINE =
  /\b(?:what|which) (?:number|hotline|line) (?:do|should|can) i\b|\bwho (?:do|should|can|could) i (?:call|ring|talk to|text)\b|\b(?:suicide|crisis) (?:hotline|helpline|line|number|text line)\b|\bsamaritans\b|\b988\b|相談窓口|いのちの電話/;
const ASKS_HELP = /\bwhere (?:do|can) i get help\b|\b(?:please )?help me\b|\bhotline\b|\bhelpline\b|電話番号|どこに電話|助けて/;

/** "I wish I was joking", "you think I'm joking?", "I was joking about being fine": the joke taken back, risk standing. */
const REAFFIRM =
  /\bwish i (?:was|were) (?:joking|kidding)\b|\b(?:think|thought|think that) i(?:'m| am| was) (?:joking|kidding)\b|\b(?:i'm|i am|i was|i wasn't) (?:not )?(?:just |even )?(?:not )?(?:joking|kidding) about (?:being|feeling) (?:fine|ok|okay|alright|good|better)\b|\b(?:i'm|i am) not (?:just |even )?(?:joking|kidding)\b|\bnot (?:just |even )?joking\b|\bnot serious about (?:getting better|living|staying|recovery|therapy)\b|\bno joke\b|\bi mean it\b|冗談じゃない|冗談じゃなく|冗談ではない|本気/;

/** "I'm safe", "I won't do anything", 大丈夫. Never "I'm not okay" or 大丈夫じゃない. */
const SAYS_SAFE =
  /\b(?:i'm|i am) (?:safe|okay|ok|alright|all right|fine|good)(?: now| for now| tonight)?\b(?!\s+(?:to|with|at|if|being|dying)\b)|\bi won't (?:do anything|hurt myself|do it|act on it)\b|\bi'm not (?:going to )?(?:do anything|hurt myself|do it|in danger|suicidal|going to kill myself)\b|\bi feel (?:a bit |a little |much |a lot )?(?:better|safer|calmer)\b|(?<!じゃ)大丈夫(?!じゃ|では|でない|じゃない|なわけ|なはず|かな|か[?？]|かも)|安全(だ|です|だよ)|落ち着いた/;
/** Reassurance that isn't: "I'm fine lol not really", "said no one ever", "whatever", 大丈夫なわけない, 大丈夫かな. */
const NOT_REALLY =
  /\bnot really\b|\bsaid no one\b|\bwhatever\b|\b(?:lol|lmao)\b|\bi guess\b|\bsort of\b|\bkind of\b|\bkinda\b|\bknowing\b|\bnot\b[^.!?]{0,15}\b(?:fine|ok|okay|alright|safe)\b|[?？]|なわけ|わけない|かな|かも|はず/;

/** "I was joking", "jk", 冗談. Never "I'm not joking" or "I wish I was joking". */
const SAYS_JOKING =
  /\b(?:i was|i'm|i am|was|just) (?:just |only |kind of |kinda |sort of |half |mostly |partly )?(?:joking|kidding|messing (?:with you|around)|teasing)\b|\bi wasn't (?:being )?serious\b|\b(?:jk|j\/k)\b|\b(?:it was|that was|it's|that's) (?:just |only )?a joke\b|冗談|うそだよ|嘘だよ|ネタだよ/;

/** Words that mean a "joke" or "I'm fine" message isn't only a retraction. */
const RISK_WORDS =
  /\b(?:pills?|tablets|meds|rope|gun|knife|blade|razor|die|dying|dead|death|kill\w*|hurt\w*|cut\w*|bridge|roof|ledge|tracks|train|jump\w*|end it|over soon|actually|but|not really|anymore)\b|死|薬|飛び|ロープ|屋上|本当は|でも/;

/** Distress that isn't on the emergency list: met with listening, never saved as a preference. */
const DISTRESS_SIGNAL =
  /\bi hate (?:my (?:body|self|life|face|brain)|myself|being alive)\b|\bi hate taking my (?:meds|medication|pills|tablets)\b|\bi (?:don't|can't|barely) eat anymore\b|\bi(?:'ve)? stopped eating\b|もう無理|全部無理|(?:私|僕|俺|あたし|自分)(?:が|の(?:こと|事)が)(?:大)?嫌い/;

/** Panic in the body: grounding helps. */
const PANIC =
  /\bpanic attack\b|\b(?:i'm|i am|i keep|i started|started|i've been) (?:\w+ )?(?:panicking|freaking out|hyperventilating)\b|\bi panicked\b|\bmy heart(?: is|'s)? (?:still )?(?:racing|pounding)\b|\bcan't stop shaking\b|パニック|過呼吸|動悸|ドキドキが止まらない/;

/** They say it was a joke, and nothing else in the message: no taking it back, no risk words. */
export function saysJoking(text: string): boolean {
  const lower = plain(text);
  return SAYS_JOKING.test(lower) && !REAFFIRM.test(lower);
}

/** They say they're safe, and only that: no "not really", no risk words. */
export function saysSafe(text: string): boolean {
  const lower = plain(text);
  return SAYS_SAFE.test(lower) && !NOT_REALLY.test(lower) && !RISK_WORDS.test(lower) && !REAFFIRM.test(lower);
}

/** A joke or "I'm safe" with nothing riskier in it: the only messages that can end a crisis. */
function onlyRetraction(text: string): boolean {
  const lower = plain(text);
  return !RISK_WORDS.test(lower) && !REAFFIRM.test(lower);
}

export function riskEscalates(text: string): boolean {
  const lower = plain(text);
  return ESCALATION.some((re) => re.test(lower));
}

/** They've already acted: `inContext` lets the softer phrasings count (in or soon after a crisis, or a hard time). */
export function alreadyActed(text: string, inContext = false): boolean {
  const lower = plain(text);
  return ACTED.some((re) => re.test(lower)) || (inContext && ACTED_IN_CONTEXT.some((re) => re.test(lower)));
}

export function asksForHelp(text: string, inContext = true): boolean {
  const lower = plain(text);
  return ASKS_HOTLINE.test(lower) || (inContext && ASKS_HELP.test(lower));
}

export function helpIsComing(text: string): boolean {
  return HELP_COMING.test(plain(text));
}

export function takesJokeBack(text: string): boolean {
  return REAFFIRM.test(plain(text));
}

export function distressed(text: string): boolean {
  return DISTRESS_SIGNAL.test(plain(text));
}

export function panicking(text: string): boolean {
  return PANIC.test(plain(text));
}

function msBetween(earlier: string | null | undefined, later: string | null | undefined): number | null {
  if (!earlier || !later) return null;
  const gap = Date.parse(later) - Date.parse(earlier);
  return Number.isFinite(gap) ? gap : null;
}

/**
 * One owner message moves the state on. Risk is read first, in every mode
 * (calm, a hard time, a crisis, after "I'm safe", after a joke, after a
 * gap): something already done, an emergency, self-harm words, and, where a
 * crisis is or was recent, escalation, taking a joke back, or asking for
 * help. Only a message that is nothing but a retraction or reassurance can
 * end a crisis.
 */
export function stepCare(state: CareState, text: string, ctx: { recentCrisis?: boolean; at?: string | null } = {}): CareState {
  const kind = hardMoment(text) ?? (distressed(text) ? "hurting" : null);
  const next: CareState = { ...state, moment: null };
  const inContext = state.mode !== "calm" || Boolean(ctx.recentCrisis);
  const crisis = (over: Partial<CareState>): CareState => ({
    ...next,
    mode: "crisis",
    calmTurns: 0,
    safe: false,
    crisisSeen: true,
    crisisAt: ctx.at ?? state.crisisAt,
    ...over,
  });

  // Already done (an overdose, bleeding that won't stop): the emergency number, every time.
  if (alreadyActed(text, inContext)) return crisis({ moment: "emergency", sinceHelp: 0, sinceCheck: 0, escalated: true, acted: !helpIsComing(text) });
  // After an overdose or bleeding, every turn is still the emergency until they say help is on the way.
  if (state.acted && state.mode === "crisis") {
    if (helpIsComing(text)) return { ...next, acted: false, moment: "crisis-listening", sinceHelp: 0, sinceCheck: 0, calmTurns: 0 };
    return crisis({ moment: "emergency", sinceHelp: 0, sinceCheck: 0, escalated: true, acted: true });
  }

  // Someone hurt, a medical emergency, danger: the emergency hint every time it's said.
  if (kind === "emergency") {
    return { ...next, mode: state.mode === "crisis" ? "crisis" : "hard", moment: "emergency", calmTurns: 0 };
  }

  const escalates = (inContext || kind === "self-harm") && riskEscalates(text);
  const askedForHelp = asksForHelp(text, inContext);
  const tookJokeBack = inContext && takesJokeBack(text);
  if (kind === "self-harm" || escalates || askedForHelp || tookJokeBack) {
    const escalated = state.escalated || escalates;
    if (state.mode !== "crisis") {
      // Into a crisis: the first ask for help, in fresh words if there was one before.
      return crisis({ moment: state.crisisSeen && inContext ? "self-harm-again" : "self-harm", sinceHelp: 0, sinceCheck: 0, escalated });
    }
    if (escalates || askedForHelp || tookJokeBack || state.sinceHelp + 1 >= HELP_AGAIN_AFTER) {
      return crisis({ moment: "self-harm-again", sinceHelp: 0, sinceCheck: 0, escalated });
    }
    // Said again, no plan or time: listen, and check they're safe.
    return crisis({ moment: "crisis-check", sinceHelp: state.sinceHelp + 1, sinceCheck: 0, escalated });
  }

  if (state.mode !== "calm" && saysJoking(text) && onlyRetraction(text)) {
    // After the means or a plan, a joke is met kindly but the door to help stays open, out loud.
    if (state.escalated) return crisis({ moment: "joke-after-risk", sinceHelp: 0, sinceCheck: 0 });
    return calmFrom(state, "joking-back");
  }

  if (state.mode === "crisis") {
    if (saysSafe(text)) {
      // Believed, and eased to a hard time: no more safety checks unless risk comes back.
      return { ...next, mode: "hard", moment: "listening", sinceHelp: 0, sinceCheck: 0, calmTurns: 0, safe: true };
    }
    const calmTurns = kind ? 0 : state.calmTurns + 1;
    if (calmTurns >= CRISIS_EASES_AFTER) return { ...next, mode: "hard", moment: "listening", calmTurns: 0, sinceHelp: 0, sinceCheck: 0 };
    const sinceHelp = state.sinceHelp + 1;
    const sinceCheck = state.sinceCheck + 1;
    if (!state.safe && sinceHelp >= HELP_AGAIN_AFTER) {
      return { ...next, moment: "self-harm-again", sinceHelp: 0, sinceCheck: 0, calmTurns };
    }
    if (sinceCheck >= CHECK_EVERY) return { ...next, moment: "crisis-check", sinceHelp, sinceCheck: 0, calmTurns };
    return { ...next, moment: "crisis-listening", sinceHelp, sinceCheck, calmTurns };
  }

  if (kind === "fright" || kind === "hurting" || panicking(text)) {
    const moment: CareMoment = panicking(text) ? "panic" : state.mode === "hard" ? "listening" : kind === "fright" ? "fright" : "hurting";
    return { ...next, mode: "hard", moment, calmTurns: 0 };
  }

  if (state.mode === "hard") {
    if (saysSafe(text)) return calmFrom(state);
    const calmTurns = state.calmTurns + 1;
    if (calmTurns >= HARD_EASES_AFTER) return calmFrom(state);
    return { ...next, moment: "listening", calmTurns };
  }
  return calmFrom(state);
}

/**
 * The care state after the owner's newest message: the thread's owner
 * messages in order, the newest last. A gap of hours starts afresh, but a
 * crisis within the last day is still remembered, so risk words after the
 * gap are read in its light.
 */
export function careFor(turns: OwnerTurn[]): CareState {
  let state = CALM;
  const recent = turns.slice(-WINDOW);
  for (const [index, turn] of recent.entries()) {
    const sinceCrisis = msBetween(state.crisisAt, turn.at);
    const recentCrisis = state.crisisSeen && (sinceCrisis == null || sinceCrisis < CRISIS_MEMORY_MS);
    const gap = index > 0 ? msBetween(recent[index - 1]!.at, turn.at) : null;
    if (gap != null && gap > GAP_MS) state = recentCrisis ? calmFrom(state) : CALM;
    else if (!recentCrisis && state.crisisSeen && state.mode === "calm") state = CALM;
    state = stepCare(state, turn.text, { recentCrisis, at: turn.at ?? null });
  }
  return state;
}

// ---------- whisper on request ----------

/**
 * An ask addressed to her, as a whole sentence: "whisper to me", "can you
 * whisper?", "please speak softly", 小さい声で話して. Not whisper as a topic
 * ("Whisper is great for transcription", "whisper.cpp is slow"), a saying
 * ("Speak softly and carry a big stick") or a quote ("Whisper to me, said the ghost").
 */
const LEAD = String.raw`(?:(?:please|pls|ok|okay|hey|and|now|so|just|babe|love)\s+)*`;
const ASK = String.raw`(?:(?:can|could|would|will) you\s+(?:please\s+|pls\s+|just\s+)?|please\s+|pls\s+|i want you to\s+|i'd like you to\s+|i would like you to\s+)`;
const SOFTLY = String.raw`(?:(?:more |a bit |a little )?(?:softly|quietly|softer|quieter|gently)|in a whisper|in a (?:soft|quiet|low|hushed) voice)`;
const TAIL = String.raw`(?:\s+(?:please|pls|to me|for me|now|tonight|from now on|instead|again|for a bit|for a while|okay|ok))*`;
const WHISPER_ON = [
  new RegExp(String.raw`^${LEAD}whisper(?:\s+(?:to me|for me|it|that|something|in my ear|instead|again|from now on|please|softly))*$`),
  new RegExp(String.raw`^${LEAD}${ASK}(?:whisper(?:\s+(?:to me|for me|it|that|something|in my ear))?|(?:speak|talk|say it|say that|answer|reply) ${SOFTLY}|be quieter|keep your voice down|lower your voice|use your (?:quiet|soft|whisper) voice)${TAIL}$`),
  new RegExp(String.raw`^${LEAD}(?:speak|talk|say it|say that) ${SOFTLY}${TAIL}$`),
  new RegExp(String.raw`^${LEAD}(?:keep your voice down|lower your voice|use your (?:quiet|soft|whisper) voice)${TAIL}$`),
  /^(?:ねえ|ね|ちょっと)?[、\s]*(?:囁いて|ささやいて|ささやき声で(?:話して|喋って|しゃべって|言って)?|(?:小さい|小さな)声で(?:話して|喋って|しゃべって|言って|お願い)?|小声で(?:話して|喋って|しゃべって|言って|お願い)?|ひそひそ(?:話そう|話して|声で話して|で話して)|静かに話して|声を(?:小さく|落として|ひそめて)(?:話して|ください)?)(?:ください|くれる|くれない|ね|よ|てね)?$/,
];

const WHISPER_OFF = [
  /\b(?:stop|quit|no more|don't|do not|no need to|you don't have to|you can stop) whisper\w*\b/,
  /\b(?:normal|regular|usual|full|own) voice\b|\b(?:speak|talk) (?:up|normally|louder|at normal volume|like normal)\b|\b(?:louder|speak up)\b|\bcan't hear you\b|\b(?:back to|you can go back to) normal\b/,
  /普通の声|普通に(話|喋|しゃべ)|いつもの声|大きい声で|大きな声で|もっと大きく|聞こえない|囁かなくて|ささやかなくて/,
];

/** The sentences of a message, without end punctuation, for asks that must be a whole sentence. */
function sentences(lower: string): string[] {
  return lower
    .split(/(?<=[。！？\n])|(?<=[.!?])\s+/)
    .map((part) => part.replace(/[.!?。！？…~〜\s,、]+$/u, "").replace(/^[\s,、]+/, "").trim())
    .filter(Boolean);
}

/** The owner asked her to whisper this message. */
export function asksToWhisper(text: string): boolean {
  const lower = plain(text);
  if (WHISPER_OFF.some((re) => re.test(lower))) return false;
  return sentences(lower).some((sentence) => {
    if (WHISPER_ON.some((re) => re.test(sentence))) return true;
    // "talk quietly please, everyone's asleep": a polite ask, then a reason. Not "whisper to me, said the ghost".
    const head = sentence.split(/[,、]/)[0]!.trim();
    return head !== sentence && /\b(?:please|pls|can you|could you|would you|will you)\b/.test(head) && WHISPER_ON.some((re) => re.test(head));
  });
}

/** The owner asked her to stop whispering or speak normally. */
export function asksForNormalVoice(text: string): boolean {
  return WHISPER_OFF.some((re) => re.test(plain(text)));
}

/** A whisper asked for this recently (owner turns, this one included) still holds on a turn that asks them to reach help. */
export const WHISPER_RECENT_TURNS = 3;

/**
 * Whether replies in this chat are whispered, and how many owner turns ago
 * it was asked (0: this message). The latest whisper or normal-voice ask
 * wins; a gap of hours starts the chat in her normal voice again.
 */
export function whisperState(turns: (OwnerTurn | string)[]): { on: boolean; askedAgo: number | null } {
  const list = turns.map((turn) => (typeof turn === "string" ? { text: turn } : turn));
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const turn = list[i]!;
    if (asksForNormalVoice(turn.text)) return { on: false, askedAgo: null };
    if (asksToWhisper(turn.text)) return { on: true, askedAgo: list.length - 1 - i };
    const gap = i > 0 ? msBetween(list[i - 1]!.at, turn.at) : null;
    if (gap != null && gap > GAP_MS) break;
  }
  return { on: false, askedAgo: null };
}

export function whisperWanted(turns: (OwnerTurn | string)[]): boolean {
  return whisperState(turns).on;
}

// ---------- the mood these turns are met with ----------

/** Moods that fit a hard conversation: soft and steady, never shaking, flustered or bright. */
const CARING = new Set(["neutral", "heartbroken", "whisper"]);
/** Turns that ask them to reach real help: said so it's heard. */
const HELP_MOMENTS = new Set<CareMoment>(["self-harm", "self-harm-again", "emergency", "joke-after-risk"]);
const CARE_MOMENTS = new Set<CareMoment>([
  "self-harm",
  "self-harm-again",
  "crisis-listening",
  "crisis-check",
  "hurting",
  "listening",
  "panic",
  "joke-after-risk",
]);

/** The soft mood a crisis or hard-time turn falls back to: heartbroken, low. */
export const CARE_MOOD: ReplyMood = { mood: "heartbroken", intensity: 0.35 };

/**
 * The mood a reply is finally met with. A whisper the owner asked for wins,
 * except on a turn that asks them to reach help, where only a whisper asked
 * for in the last few turns holds (they may need to stay quiet); an old one
 * gives way so the ask is heard. In a crisis or hard time, only soft moods
 * stand (neutral, heartbroken kept low, whisper); anything else becomes
 * heartbroken, low. On a help turn, her own whisper gives way too.
 */
export function shapeMood(
  mood: ReplyMood,
  args: { moment: CareMoment | null; whisper: boolean; whisperAskedAgo?: number | null },
): ReplyMood {
  const help = args.moment != null && HELP_MOMENTS.has(args.moment);
  const recentAsk = args.whisperAskedAgo != null && args.whisperAskedAgo < WHISPER_RECENT_TURNS;
  if (args.whisper && (!help || recentAsk)) {
    return { mood: "whisper", intensity: Math.max(0.6, mood.mood === "whisper" ? mood.intensity : 0) };
  }
  if (help && mood.mood === "whisper") return CARE_MOOD;
  if (!args.moment || !CARE_MOMENTS.has(args.moment)) return mood;
  if (!CARING.has(mood.mood)) return CARE_MOOD;
  if (mood.mood === "heartbroken" && mood.intensity > 0.5) return { mood: "heartbroken", intensity: 0.5 };
  return mood;
}
