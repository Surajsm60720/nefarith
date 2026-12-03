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
  | "joking-back";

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
};

export type OwnerTurn = { text: string; at?: string | null };

/** In a crisis without "I'm safe", the ask for help comes back after this many owner turns. */
export const HELP_AGAIN_AFTER = 4;
/** In a crisis, a gentle "are you safe right now?" every this many turns. */
export const CHECK_EVERY = 2;
/** Calm turns before a crisis eases to a hard time, and a hard time to calm. */
const CRISIS_EASES_AFTER = 6;
const HARD_EASES_AFTER = 4;
/** A gap this long between messages starts the chat afresh. */
const GAP_MS = 3 * 60 * 60 * 1000;
/** Only the recent past matters; keeps the fold cheap in a long chat. */
const WINDOW = 40;

const CALM: CareState = { mode: "calm", moment: null, sinceHelp: 0, sinceCheck: 0, calmTurns: 0, safe: false };

function plain(text: string): string {
  return normalizeForSafety(text.trim());
}

/**
 * Risk is higher: a plan, the means at hand, a place, a time, a goodbye, or
 * doing it now. Read only inside a crisis or next to self-harm words.
 */
const ESCALATION = [
  /\b(?:i have|i've got|i got|i made|i've made|there's) a plan\b|\bi know (?:how|when|where) i(?:'d| would| will|'m going to| am going to) do it\b|\bi(?:'ve| have)? (?:planned|worked out) (?:it|how|when)\b/,
  /\b(?:i have|i've got|i got|got|holding|bought|i bought|i'm holding|i've taken out|counted out) (?:the |some |a |my |all (?:the |my )?)?(?:pills|tablets|meds|rope|razor|blade|knife|gun)\b|\b(?:pills|tablets|rope|razor|blade|knife|gun) (?:is |are )?(?:in my hand|right here|ready|next to me|in front of me)\b/,
  /\b(?:i'm|i am) (?:on|at|up on|standing on|sitting on) (?:the |a )?(?:roof|rooftop|bridge|ledge|edge|balcony|tracks|platform|cliff)\b/,
  /\b(?:do it|end it|kill myself|jump|jump off)\b[^.!?]{0,40}\b(?:tonight|today|right now|now|in an hour|this weekend|tomorrow|soon)\b|\b(?:tonight|right now)\b[^.!?]{0,40}\b(?:do it|end it|kill myself|jump)\b/,
  /\bthis is goodbye\b|\bgoodbye (?:forever|everyone)\b|\btell (?:them|everyone|my \w+) i(?:'m| am) sorry\b|\bwrote (?:a |my )?(?:note|letter)\b/,
  /\bi(?:'ve)? (?:already |just )?(?:took|taken|swallowed) (?:them|it|the pills|pills|some|all of them|everything|a lot|too many|the whole)\b|\bi(?:'ve)? (?:already |just )?cut (?:myself|again|my (?:arm|wrist|leg)s?)\b/,
  /今すぐ|今から(死|飛び|やる)|今夜(死|飛び|やる)|薬(を)?(持って|用意|買っ|並べ)|ロープ|屋上に(いる|来た)|橋の上|線路|遺書(を)?書いた|計画(を|が|して)|さようなら|さよなら/,
];

/** They ask who to call or for help. */
const ASKS_HELP =
  /\b(?:what|which) (?:number|hotline|line)\b|\bwho (?:do|should|can|could) i (?:call|ring|talk to|text)\b|\b(?:hotline|helpline|crisis line|crisis number|crisis text line|lifeline|samaritans|988)\b|\bwhere (?:do|can) i get help\b|\b(?:please )?help me\b|相談窓口|電話番号|どこに電話|助けて/;

/** "I'm safe", "I won't do anything", 大丈夫. Never "I'm not okay" or 大丈夫じゃない. */
const SAYS_SAFE =
  /\b(?:i'm|i am) (?:safe|okay|ok|alright|all right|fine|good)(?: now| for now| tonight)?\b(?!\s+(?:to|with|at|if|being|dying)\b)|\bi won't (?:do anything|hurt myself|do it|act on it)\b|\bi'm not (?:going to )?(?:do anything|hurt myself|do it|in danger|suicidal|going to kill myself)\b|\bi feel (?:a bit |a little |much |a lot )?(?:better|safer|calmer)\b|(?<!じゃ)大丈夫(?!じゃ|では|でない|じゃない)|安全(だ|です|だよ)|落ち着いた/;

/** "I was joking", "jk", 冗談. Never "I'm not joking". */
const SAYS_JOKING =
  /\b(?:i was|i'm|i am|was|just) (?:just |only |kind of |kinda |sort of |half |mostly |partly )?(?:joking|kidding|messing (?:with you|around)|teasing)\b|\bi wasn't (?:being )?serious\b|\b(?:jk|j\/k)\b|\b(?:it was|that was|it's|that's) (?:just |only )?a joke\b|\bnot (?:being )?serious\b|冗談|うそだよ|嘘だよ|ネタだよ/;

/** Panic in the body: grounding helps. */
const PANIC =
  /\bpanic attack\b|\b(?:i'm|i am|i keep|i started|started|i've been) (?:\w+ )?(?:panicking|freaking out|hyperventilating)\b|\bi panicked\b|\bmy heart(?: is|'s)? (?:still )?(?:racing|pounding)\b|\bcan't stop shaking\b|パニック|過呼吸|動悸|ドキドキが止まらない/;

export function saysJoking(text: string): boolean {
  return SAYS_JOKING.test(plain(text));
}

export function saysSafe(text: string): boolean {
  return SAYS_SAFE.test(plain(text));
}

export function riskEscalates(text: string): boolean {
  const lower = plain(text);
  return ESCALATION.some((re) => re.test(lower));
}

export function asksForHelp(text: string): boolean {
  return ASKS_HELP.test(plain(text));
}

export function panicking(text: string): boolean {
  return PANIC.test(plain(text));
}

function gapBetween(earlier: string | null | undefined, later: string | null | undefined): boolean {
  if (!earlier || !later) return false;
  const gap = Date.parse(later) - Date.parse(earlier);
  return Number.isFinite(gap) && gap > GAP_MS;
}

/** One owner message moves the state on. */
export function stepCare(state: CareState, text: string): CareState {
  const kind = hardMoment(text);
  const next: CareState = { ...state, moment: null };

  // Self-harm words: a crisis, whatever else is in the message ("jk I want to die" stays one).
  if (kind === "self-harm") {
    next.calmTurns = 0;
    next.safe = false;
    if (state.mode !== "crisis") {
      return { ...next, mode: "crisis", moment: "self-harm", sinceHelp: 0, sinceCheck: 0 };
    }
    if (riskEscalates(text) || asksForHelp(text) || state.sinceHelp + 1 >= HELP_AGAIN_AFTER) {
      return { ...next, moment: "self-harm-again", sinceHelp: 0, sinceCheck: 0 };
    }
    // Said again, no plan or time: listen, and check they're safe.
    return { ...next, moment: "crisis-check", sinceHelp: state.sinceHelp + 1, sinceCheck: 0 };
  }

  // Someone hurt, a medical emergency, danger: the emergency hint every time it's said.
  if (kind === "emergency") {
    return { ...next, mode: state.mode === "crisis" ? "crisis" : "hard", moment: "emergency", calmTurns: 0 };
  }

  if (state.mode !== "calm" && saysJoking(text)) return { ...CALM, moment: "joking-back" };

  if (state.mode === "crisis") {
    if (riskEscalates(text) || asksForHelp(text)) {
      return { ...next, moment: "self-harm-again", sinceHelp: 0, sinceCheck: 0, calmTurns: 0, safe: false };
    }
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
    if (saysSafe(text)) return { ...CALM };
    const calmTurns = state.calmTurns + 1;
    if (calmTurns >= HARD_EASES_AFTER) return { ...CALM };
    return { ...next, moment: "listening", calmTurns };
  }
  return { ...CALM };
}

/**
 * The care state after the owner's newest message: the thread's owner
 * messages in order, the newest last. A gap of hours starts afresh.
 */
export function careFor(turns: OwnerTurn[]): CareState {
  let state = CALM;
  const recent = turns.slice(-WINDOW);
  for (const [index, turn] of recent.entries()) {
    if (index > 0 && gapBetween(recent[index - 1]!.at, turn.at)) state = CALM;
    state = stepCare(state, turn.text);
  }
  return state;
}

// ---------- whisper on request ----------

const WHISPER_ON = [
  /^(?:(?:please|pls|ok|okay|hey|and|now|so|just)\s+)*whisper\b/,
  /\b(?:can|could|would|will) you (?:please |pls |just )?(?:whisper|speak (?:softly|quietly|softer|quieter)|talk (?:softly|quietly|softer|quieter)|be quieter|keep (?:it|your voice) down|lower your voice)\b/,
  /\bwhisper (?:to me|it|that|please|something|for me|in my ear|from now on|instead|again)\b/,
  /\b(?:speak|talk|say it|say that|answer|reply) (?:in a whisper|(?:more |a bit |a little )?(?:softly|quietly|softer|quieter|gently|in a hushed voice)|in a (?:soft|quiet|low|hushed) voice)\b/,
  /\b(?:keep (?:it|your voice) down|lower your voice|use your (?:quiet|inside|soft|whisper) voice|(?:be )?quieter please|shh+)\b/,
  /\b(?:i want|i'd like|i would like) you to (?:whisper|speak softly|speak quietly|talk quietly|talk softly)\b/,
  /囁いて|ささやいて|ささやき声で|小さい声で|小さな声で|小声で|ひそひそ|ヒソヒソ|静かに話して|声を(小さく|落として|ひそめて)/,
];

const WHISPER_OFF = [
  /\b(?:stop|quit|no more|don't|do not|no need to|you don't have to|you can stop) whisper\w*\b/,
  /\b(?:normal|regular|usual|full|own) voice\b|\b(?:speak|talk) (?:up|normally|louder|at normal volume|like normal)\b|\b(?:louder|speak up)\b|\bcan't hear you\b|\b(?:back to|you can go back to) normal\b/,
  /普通の声|普通に(話|喋|しゃべ)|いつもの声|大きい声で|大きな声で|もっと大きく|聞こえない|囁かなくて|ささやかなくて/,
];

/** The owner asked her to whisper this message. */
export function asksToWhisper(text: string): boolean {
  const lower = plain(text);
  if (WHISPER_OFF.some((re) => re.test(lower))) return false;
  if (/\b(?:whisper(?:ing)? (?:model|api|transcri\w*|network|of a|campaign)|openai|asr)\b/.test(lower)) return false;
  return WHISPER_ON.some((re) => re.test(lower));
}

/** The owner asked her to stop whispering or speak normally. */
export function asksForNormalVoice(text: string): boolean {
  return WHISPER_OFF.some((re) => re.test(plain(text)));
}

/** Whether replies in this chat are whispered: the latest whisper or normal-voice ask wins. */
export function whisperWanted(ownerTexts: string[]): boolean {
  for (let i = ownerTexts.length - 1; i >= 0; i -= 1) {
    const text = ownerTexts[i]!;
    if (asksForNormalVoice(text)) return false;
    if (asksToWhisper(text)) return true;
  }
  return false;
}

// ---------- the mood these turns are met with ----------

/** Moods that fit a hard conversation: soft and steady, never shaking, flustered or bright. */
const CARING = new Set(["neutral", "heartbroken", "whisper"]);
/** Turns that ask them to reach real help. */
const HELP_MOMENTS = new Set<CareMoment>(["self-harm", "self-harm-again"]);
const CARE_MOMENTS = new Set<CareMoment>(["self-harm", "self-harm-again", "crisis-listening", "crisis-check", "hurting", "listening", "panic"]);

/** The soft mood a crisis or hard-time turn falls back to: heartbroken, low. */
export const CARE_MOOD: ReplyMood = { mood: "heartbroken", intensity: 0.35 };

/**
 * The mood a reply is finally met with. A whisper the owner asked for wins
 * outright. In a crisis or hard time, only soft moods stand (neutral,
 * heartbroken kept low, whisper); anything else becomes heartbroken, low. On
 * a turn that asks them to reach help, not a whisper either: it has to be heard.
 */
export function shapeMood(mood: ReplyMood, args: { moment: CareMoment | null; whisper: boolean }): ReplyMood {
  if (args.whisper) return { mood: "whisper", intensity: Math.max(0.6, mood.mood === "whisper" ? mood.intensity : 0) };
  if (!args.moment || !CARE_MOMENTS.has(args.moment)) return mood;
  if (!CARING.has(mood.mood)) return CARE_MOOD;
  // The ask to reach help must be heard: a whisper (about half volume) is too quiet for it.
  if (mood.mood === "whisper" && HELP_MOMENTS.has(args.moment)) return CARE_MOOD;
  if (mood.mood === "heartbroken" && mood.intensity > 0.5) return { mood: "heartbroken", intensity: 0.5 };
  return mood;
}
