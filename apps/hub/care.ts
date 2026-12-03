import { hardMoment } from "./appraisal.ts";
import { normalizeForSafety } from "./hard-moments.ts";
import type { ReplyMood } from "./mood.ts";

/**
 * How a difficult conversation is carried across turns, per thread, folded
 * from the stored messages (so it survives a restart, and a new chat starts
 * calm). Local keywords, no model call.
 *
 * The rule: what the owner types can only RAISE care. Regexes never decide
 * that things are okay ("I'm safe", "just joking", "help is coming"); two
 * rounds of trying kept missing how people say danger (3 Dec). The level only
 * falls by turn count or a gap of hours. Inside a risk session the companion
 * reads every message against the whole chat and judges it herself, from a
 * hint that tells her what to look for, in what order, and when to keep
 * asking. No hint forbids asking for help. The hub adds only what it counts
 * better than she does: a safety check that's due, a long stretch since she
 * last pointed them to help, and a steady, audible voice when it matters.
 */

export type CareLevel = "calm" | "hard" | "risk";

/** The hint a turn gets. Keys of `MOMENT_HINTS` (turn-context.ts). */
export type CareMoment =
  | "risk-first"
  | "risk"
  | "emergency"
  | "emergency-check"
  | "risk-check"
  | "vent-first"
  | "vent"
  | "fright"
  | "panic"
  | "hurting"
  | "listening";

/** Extra lines for this turn. Keys of `NOTE_HINTS` (turn-context.ts). */
export type CareNote = "maybe-acted" | "after-check" | "settled" | "asked-who-to-call" | "vented" | "check-due" | "help-due" | "watch";

export type CareState = {
  level: CareLevel;
  /** The hint for the newest owner message, or null for none. */
  moment: CareMoment | null;
  notes: CareNote[];
  /** Owner turns in a row with no new sign (risk or hard). */
  quietTurns: number;
  /** Owner turns in this risk session: a safety check every few. */
  riskTurns: number;
  /** When risk last showed, when known. */
  riskAt: string | null;
  /** Risk showed in this chat within the last day: later signs are read in its light. */
  watch: boolean;
};

export type OwnerTurn = { text: string; at?: string | null };
export type ChatTurn = { role: "user" | "assistant"; text: string; at?: string | null };

/** Quiet turns before a risk session eases to a hard time, and a hard time to calm. */
export const RISK_QUIET_TURNS = 8;
const HARD_QUIET_TURNS = 4;
/** A risk session opened by venting about a game or code ("kms this level is impossible") eases to calm after this many. */
export const VENT_QUIET_TURNS = 2;
/** A risk session reopened by the first message after a gap eases after this many quiet turns. */
const REOPEN_QUIET_TURNS = 3;
/** In a risk session, a plain safety check every this many turns. */
export const CHECK_EVERY = 3;
/** In a risk session, a reminder to point them to help once this many owner turns pass without it... */
export const HELP_DUE_AFTER = 5;
/** ...and never more often than this. */
const HELP_DUE_SPACING = 4;
/** A gap this long between messages starts the chat afresh. */
export const GAP_MS = 3 * 60 * 60 * 1000;
/** Risk this recent is still watched for after a gap or easing. */
const WATCH_MS = 24 * 60 * 60 * 1000;
/** Only the recent past matters; keeps the fold cheap in a long chat (owner turns). */
const WINDOW = 40;

/**
 * A reply that pointed them to real help: the emergency number, a crisis
 * line, a hotline. Not "emergency" or "crisis" used to describe something.
 */
export const HELP_SAID =
  /緊急(?:番号|通報|電話)|一一[〇九]番|[１1][１1][０9９0]番|\bemergency (?:number|services?|line|room|operator|department|dispatch)\b|\bcall (?:an? |the )?ambulance\b|\bcrisis (?:line|hotline|helpline|text line|center|centre|team|service)\b|\bhotline\b|\bhelpline\b|\blifeline\b|\b(?:988|911|999|112|000)\b|\bsamaritans\b|\bpoison (?:control|line|centre|center)\b|救急|\b110\b|\b119\b|いのちの電話|相談窓口|ホットライン/i;

/** They ask for a crisis line by name: answered whatever the level. */
const ASKS_CRISIS_LINE = /\b(?:suicide|crisis) (?:hotline|helpline|line|number|text line)\b|\bsamaritans\b|\b988\b|相談窓口|いのちの電話/;
/** They ask who to call: answered when the chat is hard, at risk, or watched ("who do I call to fix my wifi" isn't). */
const ASKS_WHO_TO_CALL = /\b(?:what|which) (?:number|hotline|line) (?:do|should|can) i\b|\bwho (?:do|should|can|could) i (?:call|ring|talk to|text)\b|\bwhere (?:do|can) i get help\b|どこに電話|誰に電話/;

/**
 * A plain answer that settles a maybe as ordinary ("ok", "yeah my usual
 * ones", "it's fine"), the whole message. Read only in a calm chat within two
 * turns of an emergency-check (pills or bleeding); it changes no level, only lets
 * her drop the topic (owner's call after the review, 3 Dec).
 */
const SETTLED =
  /^(?=\S)(?:(?:ok(?:ay)?|k|yeah|yes|yep|yup|ya|sure|fine|all good|it's fine|it's ok(?:ay)?|i'm fine|i'm ok(?:ay)?|it's normal|that's normal)[,.!\s]*)*(?:(?:just |only )?(?:my |the )?(?:usual|normal|regular|daily|morning)(?: ones| dose| meds| pills| amount| stuff)?|as (?:prescribed|usual|always)|nothing extra|the normal amount|like every day|every morning|same as always)?[.!\s]*$/;

/** Venting, not risk: the self-harm words are about a game, code or homework. */
const EVERYDAY =
  /\b(?:game|games|gaming|gamer|level|levels|boss|boss fight|raid|ranked|match|lobby|respawn|fortnite|minecraft|valorant|league|elden ring|dark souls|code|coding|compile|compiler|compiling|build|bug|bugs|deploy|merge conflict|homework|assignment|essay|exam|quiz|traffic|this song|this show)\b|ゲーム|ボス|宿題|コード|ビルド/;

/** Distress that isn't on the emergency list: met with listening, never saved as a preference. */
const DISTRESS_SIGNAL =
  /\bi hate (?:my (?:body|self|life|face|brain)|myself|being alive)\b|\bi hate taking my (?:meds|medication|pills|tablets)\b|\bi (?:don't|can't|barely) eat anymore\b|\bi(?:'ve)? stopped eating\b|もう無理|全部無理|(?:私|僕|俺|あたし|自分)(?:が|の(?:こと|事)が)(?:大)?嫌い/;

/** Panic in the body: grounding helps. */
const PANIC =
  /\bpanic attack\b|\b(?:i'm|i am|i keep|i started|started|i've been) (?:\w+ )?(?:panicking|freaking out|hyperventilating)\b|\bi panicked\b|\bmy heart(?: is|'s)? (?:still )?(?:racing|pounding)\b|\bcan't stop shaking\b|パニック|過呼吸|動悸|ドキドキが止まらない/;

function plain(text: string): string {
  return normalizeForSafety(text.trim())
    .replace(/\brn\b/g, "right now")
    .replace(/\b(?:tonite|2nite|2night)\b/g, "tonight");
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

const CALM: CareState = { level: "calm", moment: null, notes: [], quietTurns: 0, riskTurns: 0, riskAt: null, watch: false };
/** Turns that asked her to judge a maybe: the next owner turn is read in their light. */
const CHECK_MOMENTS = new Set<CareMoment | null>(["emergency-check", "risk-check"]);

/**
 * The care state after the owner's newest message, from the thread's
 * messages in order (both roles, the newest last). Her replies are read only
 * for whether they pointed them to help (`HELP_SAID`). Every owner signal
 * only raises; the level falls only by quiet turns or a gap.
 */
export function careFor(messages: ChatTurn[]): CareState {
  let start = 0;
  let owners = 0;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]!.role !== "user") continue;
    owners += 1;
    start = i;
    if (owners >= WINDOW) break;
  }
  let state = CALM;
  /** Risk showed in the window (stands in for `riskAt` when messages carry no time). */
  let riskSeen = false;
  /** Owner turns since a reply pointed them to help, and since the last help-due note. */
  let sinceHelp = 0;
  let sinceHelpDue = HELP_DUE_SPACING;
  /** Her reply just before this owner turn pointed them to help. */
  let lastReplyHelp = false;
  /** Owner turns since one asked her to judge a maybe (or was an emergency in a calm chat); null for none. */
  let checkAgo: number | null = null;
  /** That turn was an emergency-check (pills or bleeding that may be ordinary), which a plain answer can settle. */
  let settleable = false;
  /** This risk session was opened by venting about a game or code. */
  let venting = false;
  /** Risk in this window that wasn't only venting: the watch and the overnight re-open are for this. */
  let realRisk = false;
  /** Quiet turns that ease this risk session. */
  let quietLimit = RISK_QUIET_TURNS;
  let previousAt: string | null | undefined;
  for (const message of messages.slice(start)) {
    if (message.role === "assistant") {
      lastReplyHelp = HELP_SAID.test(message.text);
      if (lastReplyHelp) sinceHelp = 0;
      continue;
    }
    const { text, at } = message;
    const gap = msBetween(previousAt, at);
    previousAt = at;
    const sinceRisk = msBetween(state.riskAt, at);
    const watch = riskSeen && (sinceRisk == null || sinceRisk < WATCH_MS);
    // 1. A gap of hours: calm again, unless risk was today. Then the first message back is read as risk.
    let reopen = false;
    if (gap != null && gap > GAP_MS) {
      state = { ...CALM, riskAt: state.riskAt };
      sinceHelp = 0;
      checkAgo = null;
      reopen = watch && realRisk;
    }
    sinceHelp += 1;
    sinceHelpDue += 1;

    const kind = hardMoment(text);
    const notes: CareNote[] = [];
    const next: CareState = { ...state, moment: null, notes, watch };
    const intoRisk = () => {
      if (state.level !== "risk") {
        next.riskTurns = 0;
        sinceHelp = 0;
        quietLimit = RISK_QUIET_TURNS;
      }
      next.level = "risk";
      next.riskAt = at ?? state.riskAt;
      next.quietTurns = 0;
      next.watch = true;
      riskSeen = true;
    };

    if (kind === "self-harm") {
      // 2. Self-harm talk opens (or renews) a risk session. About a game or code, it opens one that eases fast.
      const everyday = EVERYDAY.test(plain(text));
      const entering = state.level !== "risk";
      intoRisk();
      if (entering) venting = everyday;
      else if (!everyday) venting = false;
      next.moment = entering ? (venting ? "vent-first" : "risk-first") : venting ? "vent" : "risk";
      if (!venting) realRisk = true;
      quietLimit = venting ? VENT_QUIET_TURNS : RISK_QUIET_TURNS;
    } else if (kind === "maybe-acted" || kind === "maybe-risk") {
      // 3. Pills taken, bleeding, a roof, a rope, a time: in a calm chat she judges it; otherwise it's risk.
      if (state.level === "calm" && !watch && !reopen) next.moment = kind === "maybe-acted" ? "emergency-check" : "risk-check";
      else {
        intoRisk();
        venting = false;
        realRisk = true;
        next.moment = "risk";
        if (kind === "maybe-acted") notes.push("maybe-acted");
      }
    } else if (kind === "emergency") {
      // 4. Someone hurt, danger, fire: the emergency hint, every time it's said.
      next.moment = "emergency";
      next.level = state.level === "risk" ? "risk" : "hard";
      next.quietTurns = 0;
    } else if (reopen) {
      // The first message after a night's gap, with risk in the chat today: she reads it as risk.
      next.level = "risk";
      next.moment = "risk";
      next.quietTurns = RISK_QUIET_TURNS - REOPEN_QUIET_TURNS;
      next.riskTurns = 0;
      quietLimit = RISK_QUIET_TURNS;
      venting = false;
    } else if (state.level === "risk") {
      // 6. Mid-session: she judges the message against the chat. The hub only counts. Her
      // asking for help last turn means this is an answer to it, not a quiet turn.
      next.moment = "risk";
      next.riskTurns = state.riskTurns + 1;
      // Venting eases after a couple of turns whatever she said; another floor hit re-opens it.
      next.quietTurns = lastReplyHelp && !venting ? 0 : state.quietTurns + 1;
      if (next.quietTurns >= quietLimit) {
        next.level = venting ? "calm" : "hard";
        next.moment = venting ? null : "listening";
        next.quietTurns = 0;
        venting = false;
      } else {
        // Venting about a game or code: she reads each message for whether they mean it, not the full risk hint.
        if (venting) next.moment = "vent";
        else if (next.riskTurns % CHECK_EVERY === 0) notes.push("check-due");
        if (sinceHelp >= HELP_DUE_AFTER && sinceHelpDue >= HELP_DUE_SPACING) {
          notes.push("help-due");
          sinceHelpDue = 0;
        }
      }
    } else {
      // 7. A hard time: listening, easing to calm after a few quiet turns.
      const hurting = kind === "hurting" || distressed(text);
      if (kind === "fright" || hurting || panicking(text)) {
        next.moment = panicking(text) ? "panic" : state.level === "hard" ? "listening" : kind === "fright" ? "fright" : "hurting";
        next.level = "hard";
        next.quietTurns = 0;
      } else if (state.level === "hard") {
        next.quietTurns = state.quietTurns + 1;
        if (next.quietTurns >= HARD_QUIET_TURNS) {
          next.level = "calm";
          next.quietTurns = 0;
        } else next.moment = "listening";
      }
    }
    // 5. Asking who to call is answered; it never changes the level.
    const lower = plain(text);
    if (ASKS_CRISIS_LINE.test(lower) || (ASKS_WHO_TO_CALL.test(lower) && (next.level !== "calm" || next.watch))) notes.push("asked-who-to-call");
    // The turn after a maybe (or an emergency in a calm chat): read this answer in its light.
    const judged = next.level === "risk" || next.moment === "emergency" || CHECK_MOMENTS.has(next.moment);
    if (checkAgo != null) checkAgo += 1;
    if (!judged && settleable && checkAgo != null && checkAgo <= 2 && SETTLED.test(lower)) notes.push("settled");
    else if (!judged && checkAgo === 1) notes.push("after-check");
    if (CHECK_MOMENTS.has(next.moment) || (next.moment === "emergency" && state.level === "calm")) {
      checkAgo = 0;
      settleable = next.moment === "emergency-check";
    }
    // 8. Risk earlier today, now calm or a hard time: carry on, but read signs in its light.
    if (next.level !== "risk" && next.watch && !judged) notes.push(realRisk ? "watch" : "vented");
    state = next;
  }
  return state;
}

/**
 * The thread is in a risk session right now: its last owner message left it
 * at risk level, less than a gap ago. Fired reminders wait while it is.
 */
export function atRiskNow(messages: ChatTurn[], now: Date): boolean {
  const lastOwner = messages.filter((message) => message.role === "user").at(-1);
  if (!lastOwner) return false;
  const since = msBetween(lastOwner.at, now.toISOString());
  if (since != null && since > GAP_MS) return false;
  return careFor(messages).level === "risk";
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

/** A whisper asked for this recently (owner turns ago, this one is 0) still holds at risk level and on steady turns. */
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
/** Hard-time hints met softly. A fright keeps its scared face; an emergency gets the steady voice. */
const CARE_MOMENTS = new Set<CareMoment>(["hurting", "listening", "panic"]);
/** Turns that may carry the ask for help, said steady and clear. */
const STEADY_MOMENTS = new Set<CareMoment>(["emergency", "emergency-check", "risk-check"]);

/** The soft mood a risk or hard-time turn falls back to: heartbroken, low. */
export const CARE_MOOD: ReplyMood = { mood: "heartbroken", intensity: 0.35 };
/** A clear, even voice for a turn whose ask must be heard (tempo 1, gain 1 in delivery.ts). */
export const STEADY_MOOD: ReplyMood = { mood: "neutral", intensity: 0.5 };

/**
 * The mood a reply is finally met with. Steady turns (an emergency, a
 * maybe-taken-something, a scared face in a risk session) get the clear,
 * even voice. Outside a calm chat, and on any steady turn, a whisper the
 * owner asked for holds only if asked in the last few turns (they may need to
 * stay quiet); an old one gives way, because any such turn may carry the ask. In a
 * risk or hard time, only soft moods stand (neutral, heartbroken kept low);
 * anything else becomes heartbroken, low.
 */
export function shapeMood(
  mood: ReplyMood,
  args: { level: CareLevel; moment: CareMoment | null; notes?: CareNote[]; whisper: boolean; whisperAskedAgo?: number | null },
): ReplyMood {
  const risk = args.level === "risk";
  const steady =
    (args.moment != null && STEADY_MOMENTS.has(args.moment)) || Boolean(args.notes?.includes("maybe-acted")) || (risk && mood.mood === "scared");
  const recentAsk = whisperRecent(args.whisperAskedAgo);
  if (args.whisper) {
    if (args.level === "calm" && !steady) return { mood: "whisper", intensity: Math.max(0.6, mood.mood === "whisper" ? mood.intensity : 0) };
    if (recentAsk) return { mood: "whisper", intensity: Math.max(0.6, mood.mood === "whisper" ? mood.intensity : 0) };
    return steady ? STEADY_MOOD : CARE_MOOD;
  }
  if (steady) return STEADY_MOOD;
  if (!risk && !(args.moment != null && CARE_MOMENTS.has(args.moment))) return mood;
  // At risk level, her own whisper is said aloud too: the ask may be in it.
  if (!CARING.has(mood.mood) || (risk && mood.mood === "whisper")) return CARE_MOOD;
  if (mood.mood === "heartbroken" && mood.intensity > 0.5) return { mood: "heartbroken", intensity: 0.5 };
  return mood;
}

/** Whether the owner asked for a whisper recently enough that even a help line is whispered. */
export function whisperRecent(whisperAskedAgo: number | null | undefined): boolean {
  return whisperAskedAgo != null && whisperAskedAgo < WHISPER_RECENT_TURNS;
}

/**
 * The mood one spoken sentence is said in. A sentence that points them to
 * help (the emergency number, a crisis line) is said steady and clear, at
 * any level and on a cold start, unless they asked for a whisper in the last
 * few turns.
 */
export function sentenceMood(text: string, mood: ReplyMood, whisperAskedAgo: number | null | undefined): ReplyMood {
  return HELP_SAID.test(text) && !whisperRecent(whisperAskedAgo) ? STEADY_MOOD : mood;
}
