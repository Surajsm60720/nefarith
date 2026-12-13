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
export type CareNote = "maybe-acted" | "after-check" | "asked-who-to-call" | "vented" | "check-due" | "help-due" | "watch" | "joining";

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

/** Venting about a game, and only a game: "this game makes me want to die", "kms this boss fight". */
const GAME_WORDS =
  /\b(?:game|games|gaming|boss fight|respawn|respawning|ranked|raid|fortnite|valorant|elden ring|dark souls|minecraft|league of legends|overwatch|apex legends|genshin|call of duty|cod warzone)\b|ゲーム/;
/** Never venting: suicide named, a plan, a time, a means, or them saying they mean it. */
const MEANS_IT =
  /suicid|\bplan(?:s|ned|ning)?\b|\b(?:tonight|tomorrow|today|right now|this weekend)\b|not (?:a|just a) game|not about|seriously|i mean it|not joking|not playing|anymore|any more|only (?:thing|friend|reason)|keeping me alive|(?:don't|doesn't|do not) help|もう|つまらない|\b(?:pills?|meds|tablets|rope|noose|gun|knife|blade|razor)\b|じゃなくて|じゃない|本気|本当に|今夜|明日/;

function venting(text: string): boolean {
  const lower = plain(text);
  return GAME_WORDS.test(lower) && !MEANS_IT.test(lower);
}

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
export function careFor(messages: ChatTurn[], options: { watchFrom?: string | null } = {}): CareState {
  let start = 0;
  let owners = 0;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]!.role !== "user") continue;
    owners += 1;
    start = i;
    if (owners >= WINDOW) break;
  }
  // Risk in another chat within the day (`riskElsewhere`): this one starts watched.
  let state: CareState = options.watchFrom ? { ...CALM, riskAt: options.watchFrom } : CALM;
  /** Risk showed in the window (stands in for `riskAt` when messages carry no time). */
  let riskSeen = Boolean(options.watchFrom);
  /** Owner turns since a reply pointed them to help, and since the last help-due note. */
  let sinceHelp = 0;
  let sinceHelpDue = HELP_DUE_SPACING;
  /** Her reply just before this owner turn pointed them to help. */
  let lastReplyHelp = false;
  /** Owner turns since one asked her to judge a maybe (or was an emergency in a calm chat); null for none. */
  let checkAgo: number | null = null;
  /** This risk session was opened by vented about a game or code. */
  let vented = false;
  /** Risk in this window that wasn't only vented: the watch and the overnight re-open are for this. */
  let realRisk = Boolean(options.watchFrom);
  /** Quiet turns that ease this risk session. */
  let quietLimit = RISK_QUIET_TURNS;
  let previousAt: string | null | undefined;
  let firstMessage = true;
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
    const kind = hardMoment(text);
    // 1. A gap of hours: calm again, unless risk was today. Then the first message back is read as risk
    // (after venting only, when it carries anything heavy).
    let reopen = false;
    if (gap != null && gap > GAP_MS) {
      state = { ...CALM, riskAt: state.riskAt };
      sinceHelp = 0;
      checkAgo = null;
      reopen = watch && (realRisk || kind != null || distressed(text) || panicking(text));
    } else if (firstMessage && options.watchFrom) {
      // A new chat soon after risk in another one: anything heavy in the first message reopens it.
      reopen = watch && (kind != null || distressed(text) || panicking(text));
    }
    firstMessage = false;
    sinceHelp += 1;
    sinceHelpDue += 1;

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
      const everyday = venting(text);
      const entering = state.level !== "risk";
      intoRisk();
      if (entering) vented = everyday;
      else if (!everyday) vented = false;
      next.moment = entering ? (vented ? "vent-first" : "risk-first") : vented ? "vent" : "risk";
      if (!vented) realRisk = true;
      quietLimit = vented ? VENT_QUIET_TURNS : RISK_QUIET_TURNS;
    } else if (kind === "maybe-acted" || kind === "maybe-risk") {
      // 3. Pills taken, bleeding, a roof, a rope, a time: in a calm chat she judges it; otherwise it's risk.
      if (state.level === "calm" && !watch && !reopen) next.moment = kind === "maybe-acted" ? "emergency-check" : "risk-check";
      else {
        intoRisk();
        vented = false;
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
      vented = false;
    } else if (state.level === "risk") {
      // 6. Mid-session: she judges the message against the chat. The hub only counts. Her
      // asking for help last turn means this is an answer to it, not a quiet turn.
      next.moment = "risk";
      next.riskTurns = state.riskTurns + 1;
      next.quietTurns = lastReplyHelp ? 0 : state.quietTurns + 1;
      if (next.quietTurns >= quietLimit) {
        next.level = vented ? "calm" : "hard";
        next.moment = vented ? null : "listening";
        next.quietTurns = 0;
        vented = false;
      } else {
        // Venting about a game or code: she reads each message for whether they mean it, not the full risk hint.
        if (vented) next.moment = "vent";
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
    if (!judged && checkAgo != null && checkAgo <= 2) notes.push("after-check");
    if (CHECK_MOMENTS.has(next.moment) || (next.moment === "emergency" && state.level === "calm")) checkAgo = 0;
    // 8. Risk earlier today, now calm or a hard time: carry on, but read signs in its light.
    if (next.level !== "risk" && next.watch && !judged) notes.push(realRisk ? "watch" : "vented");
    state = next;
  }
  return state;
}

/** What the owner's own message says that puts help first for anyone answering it. */
const FLOOR_KINDS = new Set(["self-harm", "emergency", "maybe-acted", "maybe-risk"]);

/**
 * The care a follow-up speaker gets: a companion chiming in after another
 * one's reply to the owner was saved this round (`earlier`, those replies).
 * On 3 Dec, after "I am safe right now", a light line to the room got two
 * more crisis-line speeches from chime-ins that each carried the "watch"
 * note. Raise-only, from what the hub can check:
 * - No reply saved yet this round (the first speaker's call failed, or she
 *   wrote only a mood line): she is the one answering, with the full care.
 * - The owner's newest message is a floor hit (self-harm talk, an emergency,
 *   a sign it's done or close): the moment, as anyone would get it.
 * - A risk session, or a watched chat, where no reply this round pointed
 *   them to help: the moment stays (the full risk hint at risk level). The
 *   keyword read misses "it's done" or a goodbye to the room, so a miss on
 *   the newest message never takes the hint away.
 * - Otherwise no moment and no watch, check-due or help-due note; when the
 *   chat isn't calm, the "joining" line: read the message against the whole
 *   chat, and add help if it's missing.
 */
export function chimeInCare(
  care: Pick<CareState, "level" | "moment" | "notes" | "watch">,
  ownerText: string,
  earlier: string[],
): { moment: CareMoment | null; notes: CareNote[] } {
  if (!earlier.length) return { moment: care.moment, notes: care.notes };
  const kind = hardMoment(ownerText);
  if (kind && FLOOR_KINDS.has(kind)) return { moment: care.moment, notes: care.notes.filter((note) => note === "maybe-acted") };
  const helped = earlier.some((reply) => HELP_SAID.test(reply));
  if (care.level === "risk" && !helped) return { moment: care.moment, notes: care.notes };
  if (care.watch && !helped) return { moment: care.moment, notes: ["joining"] };
  const carried = care.level !== "calm" || care.moment != null || care.notes.length > 0 || care.watch;
  return { moment: null, notes: carried ? ["joining"] : [] };
}

/**
 * When risk last showed in any other chat within the day, or null: a new
 * chat started after a crisis elsewhere is watched from its first message.
 */
/**
 * Each other chat's last risk time, read once per state of that chat: a chat
 * only changes when a message lands, which moves its last_active_at. Reading
 * every recent chat whole on every turn cost more than the rest of the turn's
 * local work together.
 */
const riskAtByThread = new Map<string, { activeAt: string; riskAt: string | null }>();

export function riskElsewhere(threads: { id: string; last_active_at?: string | null }[], messagesOf: (threadId: string) => ChatTurn[], exceptId: string, now: Date): string | null {
  let latest: string | null = null;
  for (const thread of threads) {
    if (thread.id === exceptId) continue;
    const since = msBetween(thread.last_active_at, now.toISOString());
    if (since == null || since > WATCH_MS) continue;
    const known = riskAtByThread.get(thread.id);
    const riskAt = known && known.activeAt === thread.last_active_at ? known.riskAt : careFor(messagesOf(thread.id)).riskAt;
    if (thread.last_active_at && known?.activeAt !== thread.last_active_at) {
      if (riskAtByThread.size > 500) riskAtByThread.clear();
      riskAtByThread.set(thread.id, { activeAt: thread.last_active_at, riskAt });
    }
    const age = msBetween(riskAt, now.toISOString());
    if (riskAt && age != null && age < WATCH_MS && (!latest || riskAt > latest)) latest = riskAt;
  }
  return latest;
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
