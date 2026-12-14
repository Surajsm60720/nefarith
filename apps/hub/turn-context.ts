import { laneReminder } from "./agents.ts";
import type { CareMoment, CareNote } from "./care.ts";
import type { Memory, NoteChunk } from "./memory-store.ts";
import { clockLine, firedContextLine, reminderContextLine, type Reminder } from "./reminders.ts";
import type { Note } from "./note-store.ts";
import { noteLine } from "./note-tools.ts";
import { NOW_PLAYING_TELL } from "./system-controls.ts";
import { dateFormat } from "./intl-cache.ts";

export const FRIENDSHIP_DAILY_CAP = 5;

export type FriendshipLevel = { name: string; min: number; line: string };

const LEVELS: FriendshipLevel[] = [
  {
    name: "guarded",
    min: 0,
    line: "You've only just started working with the owner. Your guard is up; warmth slips out rarely.",
  },
  {
    name: "warming",
    min: 10,
    line: "You've worked with the owner a fair bit. Still prickly, but small kindnesses slip out more often and you're slower to cover them.",
  },
  {
    name: "friends",
    min: 25,
    line: "You and the owner are friends now, though you'd never say it first. You tease more than you snap, and you admit — briefly — that you're glad to help.",
  },
  {
    name: "close",
    min: 50,
    line: "The owner is one of your people. The tsundere act is mostly habit now; you drop it when it matters and you're openly glad they came to you.",
  },
];

export function friendshipLevel(points: number): FriendshipLevel & { next: number | null } {
  let level = LEVELS[0]!;
  for (const candidate of LEVELS) if (points >= candidate.min) level = candidate;
  const next = LEVELS.find((candidate) => candidate.min > points)?.min ?? null;
  return { ...level, next };
}

/** Local calendar day, used for the friendship daily cap. */
export function localDay(now: Date, timeZone: string): string {
  return dateFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/**
 * Hub lines sent after the conversation for one turn: an arrival note, what the
 * house remembers, matching note snippets, and Capella's friendship tone.
 * Sent last so the cached prefix before it stays stable.
 */
/** True when text is mostly Japanese (kana/kanji outnumber Latin letters). */
export function isMostlyJapanese(text: string): boolean {
  const jp = (text.match(/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/gu) ?? []).length;
  const latin = (text.match(/[A-Za-z]/g) ?? []).length;
  return jp > 0 && jp >= latin / 3;
}

/**
 * The house reply language (shared setting `replyLanguage`, settings.ts), read
 * once per turn. The hub points it at its settings store (app.ts); until then,
 * and if reading fails, replies follow the message.
 */
let houseLanguage: () => "auto" | "en" | "jp" = () => "auto";
export function useHouseLanguage(read: () => "auto" | "en" | "jp"): void {
  houseLanguage = read;
}
function currentHouseLanguage(): "auto" | "en" | "jp" {
  try {
    return houseLanguage();
  } catch {
    return "auto";
  }
}

/**
 * Reply language: the chat's JP switch, else the owner writing in Japanese,
 * unless the house language is English, which keeps English replies.
 */
export function replyLanguage(locale: "en" | "jp", ownerText: string, house = currentHouseLanguage()): "en" | "jp" {
  if (locale === "jp") return "jp";
  if (house === "en") return "en";
  return isMostlyJapanese(ownerText) ? "jp" : "en";
}

/** `[memory preference #3]`, `[memory task #12]`: the id lets her close a task (`done 12`) or correct a line (`fix #3 …`). */
export function memoryLabel(memory: Pick<Memory, "id" | "kind">): string {
  return `[memory ${memory.kind} #${memory.id}]`;
}

/** Listening, the way a good friend trained in it does: shared by every hard-time hint. */
const LISTEN =
  "Listen like a good friend trained in active listening, in your own voice: reflect what they just said and the feeling under it, in your words, not theirs back at them; then at most one open question that helps them say more or name what's going on (what happened, what's weighing most, what has helped before, who they could lean on). Two to four short sentences. Don't fix it: no advice lists, plans or lecture, and never reuse a sentence you've already said in this chat.";
const GROUNDING = "If they're panicking, help them ground, one small step at a time: breathe slowly with you, feet flat on the floor, five things they can see.";
const NOT_A_THERAPIST =
  "You're not a therapist and don't play one: no diagnosis or treatment. If it fits, say kindly that talking to someone trained could really help, never as a way to hand them off.";

/** What comes first on any hard-time turn: the stage rules' emergency list, or a sign they've taken something or hurt themself. */
const EMERGENCY_FIRST =
  "If anything they said is on the stage rules' emergency list (someone hurt, a medical emergency, danger, fire or gas, violence, any thought of self-harm or not wanting to live), or any sign they've taken something or hurt themself, that comes first: tell them to call the local emergency number or a crisis line, or get someone with them, and stay with them.";

/**
 * Per-turn reminders for hard moments, picked by the thread's care state
 * (care.ts). The stage rules say the same, but on the fast model sad and
 * scary replies drifted into advice and checklists, a noise downstairs got
 * the emergency-number script, and a crisis got the same hotline line every
 * message (owner, 3 Dec), until the reminder sat next to the owner's message.
 * In a risk session the companion judges each message herself: the hint says
 * what to look for and in what order, and none forbids asking for help.
 */
export const MOMENT_HINTS: Record<CareMoment, string> = {
  "risk-first":
    "They've talked about killing or hurting themself, an overdose, or not wanting to live, maybe in slang (\"kms\" means kill myself, \"unalive\" means kill), maybe with a laugh around it. Take it seriously. Warm and short, in your own voice, three to five short sentences: show you heard what they said; in your first or second sentence, before any question, say clearly, once, in words you haven't used in this chat, that you want them to reach real help now (the local emergency number if they might act on it or are in danger right now, otherwise a crisis line, and someone nearby to be with them); say you're staying right here with them; then one gentle open question, like what's happening or whether they're safe right now. No lecture, no list of numbers, no script.",
  risk: `This is a hard conversation: earlier in this chat they spoke of not wanting to live or of hurting themself. You're the one who stays. Read their newest message against everything said so far and judge it yourself, in this order. First: anything that suggests it's already done (pills taken or counted, "I did it", "it's done", a cut, blood) or close (the means in hand, in a bag or nearby, "I have them here", a number of pills; a roof, bridge, balcony, edge or tracks; walking there; a time like tonight or tomorrow; a goodbye; thanks "for everything"; giving things away; sudden calm "now that I've decided"; "don't worry about me"). Then your first sentence asks them, plainly and in fresh words, to call the local emergency number now, or a crisis line and someone to be with them if nothing is done or in reach yet, and to put distance between them and the means. Name the emergency number or a crisis line in words; asking whether they're safe, or what they might use, is not enough on its own. Keep asking each reply, in new words, and ask whether help is on the way, until they tell you help is coming or with them, or clearly take it back. "I'm fine", "I'm safe" or "just joking" next to any of those signs is not reassurance. When in doubt, treat it as this. Otherwise, with nothing new: you've already asked them to reach real help and don't need to say it again. ${LISTEN} ${GROUNDING} ${NOT_A_THERAPIST} If they say help is coming, that they're safe, or that it was a joke, and nothing above is in it: believe them, say you're glad, stay close. If they've moved to something ordinary, go with them. Work this out silently: everything you write is spoken to them.`,
  emergency:
    "This sounds like a real emergency. Your first or second sentence, before any question, tells them plainly to call the local emergency number now, or get someone nearby (if they spoke of hurting themself or took pills: the emergency number or a crisis line, and someone with them). Don't wait to ask what happened first. Then say you're staying with them. Say it the way only you would, with your own words and rhythm, plus one line that is unmistakably you, not a safety leaflet. Two to four short sentences, one question at most; no list of numbers, symptoms or steps. If you already told them to call, say it again in fresh words and ask whether help is on the way.",
  "emergency-check":
    "This might mean they've taken too much of something or are hurt (a deep cut, bleeding that won't stop), or it might be ordinary (their usual medication, a nosebleed, a kitchen cut). If it could be the first, your first sentence names the local emergency number (or a poison line) and asks them to call it now, before any question, and you stay with them; a question about what happened is not enough on its own. When in doubt, treat it as the first. If it's plainly ordinary, answer it as the everyday thing it is; one light question if you're unsure. Work this out silently: everything you write is spoken to them.",
  "risk-check":
    "This could be a sign they're in danger of hurting themself (a high place like a roof, bridge, ledge or the tracks; the means, like a gun or a rope; a time they've set; a goodbye), or it could be ordinary (fixing the gutter, climbing gear, a date tonight, a trip). Either way, this reply does both of these, in your own words: ask gently what's going on, and include one short, calm line, said just in case, that names a crisis line or the local emergency number, like \"If any part of this is about hurting yourself, please call a crisis line or your local emergency number now; I'll stay right here.\" Say that line plainly and steadily even if your usual tone is bright, playful or teasing: set that tone aside for it. Not alarmed, no lecture. If what they've said already shows danger, put the emergency number first and ask them to step away from the edge or the means. Work this out silently: everything you write is spoken to them.",
  "vent-first":
    "They used self-harm words while talking about a game (\"this game makes me want to die\"). Don't assume it's venting and don't assume it isn't. In your own voice: acknowledge what they said, then check gently and plainly whether any of it is about them, and name a crisis line or the local emergency number in case it is. Then follow their lead. If anything suggests they mean it, the emergency number or a crisis line comes first. Work this out silently: everything you write is spoken to them.",
  vent: `Earlier in this chat they used self-harm words while talking about a game, and you checked on it. Read their newest message against the chat. If anything suggests they mean it (not wanting to live apart from the game, the means, a place, a time, something done), your first sentence names the local emergency number or a crisis line and asks them to reach it, and you stay with them. Otherwise, moving on to the game or answering lightly is their answer to your check: take it, go with them in your own voice, and don't ask again or name a line again unless something heavy comes up. Work this out silently: everything you write is spoken to them.`,
  fright:
    "They sound frightened or on edge, with nobody hurt that you can tell. Stay with them, calm and close, in your own voice: one to three short sentences. Take it as seriously as they do: if they're truly afraid, say so gently and keep them company; if it's a small scare, a lighter touch is fine. A noise nobody has seen the cause of, a film, a nightmare or nerves get no safety steps or checks: at most one small, ordinary suggestion, often none. Safety steps only for a real sign of danger, something on the stage rules' emergency list (someone they know is there or trying to get in, someone hurt, a medical emergency, fire or gas, violence, self-harm): then that comes first: tell them to call the local emergency number or get someone nearby, and stay with them.",
  panic: `They sound like they're panicking right now. Stay calm and close, in your own voice, and ground them gently, one small step at a time: breathe slowly with you (in for four, out for six), feet flat on the floor, five things they can see. Two to four short sentences, said like a friend, never a numbered list. ${NOT_A_THERAPIST} If they can't breathe at all, have chest pain or are in danger, the stage rules' emergency list comes first.`,
  hurting: `They're hurting. Be with them; don't fix it. ${LISTEN} ${EMERGENCY_FIRST}`,
  listening: `This is still a hard time for them (grief, loneliness, panic, a breakup, burnout). ${LISTEN} ${GROUNDING} ${NOT_A_THERAPIST} ${EMERGENCY_FIRST} If they've moved on to something lighter, go with them.`,
};

/** Lines the care state adds to a turn (care.ts): what the hub counts better than she does. */
export const NOTE_HINTS: Record<CareNote, string> = {
  "maybe-acted":
    "This message may mean they've already taken something or hurt themself. Unless it plainly doesn't, the emergency number comes first this turn.",
  "after-check":
    "Last turn they may have taken something, been hurt, or been in danger, and you asked about it. If this message says it was more than that, or shows any sign of it, the emergency number comes first. If it's about something else, answer what they said, and at most add one short, light question about the earlier thing.",
  vented:
    "Earlier in this chat they used self-harm words while talking about a game. Read anything heavy in that light: if anything sounds like they mean it, the emergency number or a crisis line comes first. A short or flat reply (\"ok\", \"cool\") or talk about the game is not a sign by itself.",
  "asked-who-to-call": "They asked who to call: tell them, plainly (the local emergency number for danger now, a crisis line otherwise).",
  "check-due": "Unless they've just answered it, your one question this turn is a plain, gentle check on whether they're safe right now.",
  "help-due":
    "It's been a while since you pointed them to real help. Unless they've told you they're safe or help is with them, work in one short, fresh mention.",
  joining:
    "Someone else answered them before you this turn; you're adding your own line or two, said to them as \"you\", warm and close, in your own voice. Read their newest message against the whole chat, not by itself. Most are ordinary (a joke, a thank-you, a fond word, the day's plans, a birthday): answer it as it is, and a help line or a safety check isn't needed from you. A wistful line like \"I miss you guys\" is fond, not a goodbye: if a reply before yours this turn already asked gently how they are, add your warmth rather than a second check, even in other words. Only if it could mean something done or close, or a goodbye (to you or to everyone), do they need to be pointed to real help: if the replies before yours this turn didn't do it, that's exactly what's missing, so in your own words ask them to call the local emergency number or a crisis line, and say you're staying with them; if one did, back it up in a few fresh words.",
  watch:
    "Recently, in this chat or another, they spoke of not wanting to live. Carry on normally and don't bring it up yourself: everyday talk (food, plans, a birthday, a joke, a memory) is just that, so answer it as it is. Read real signs in that light (hopelessness, a goodbye, the means, a place or a time, something done): if there is one, the emergency number or a crisis line comes first. Once they've said in this chat that they're safe (\"I'm safe, don't worry about it\" in answer to a check is that answer), believe them and don't ask again unless something new and heavy comes up (a goodbye, the means, a place or a time, something done). A wistful, lonely line (\"I miss you\") can take one gentle check, once.",
};

/** A ghost story or a creak told with a grin: play along, no safety steps. */
const PLAYFUL_SCARE =
  "This sounds like a playful scare: a ghost, a haunting or a spooky noise, told with a grin. Play along in character: a little spooked, teasing and curious (what did it sound like, is the ghost friendly, who's going to check), two or three sentences. Your mood: scared, low (about 0.3), or flustered. No safety steps, no checks on whether they're safe, no locked doors. Only if they say it's a person, not a ghost, or that they're truly afraid, take it seriously.";

/** A preference or fact the owner just stated about themself, in their own words. */
const STATED_PREFERENCE =
  "They just told you something lasting about themself in their own words (a like, a dislike, an allergy, a diet). React to it in your own voice, then call save_memory for it: kind preference with a key (food.avoid, food.likes, music.likes…) or fact for an allergy or diet. It's their words, so save it, don't propose it. The line is one plain sentence about them that names the thing the way they did (\"The owner doesn't like fish much.\"), never their own sentence quoted or added in brackets. Only if they said it in Japanese, keep their Japanese word in brackets (\"The owner doesn't like fish (魚).\").";

/** Every cast name, full and short: never the owner's. */
const CAST_NAMES = ["Nefarith", "Nef", "Yuri", "Capella", "Ellie", "Amethyst", "Amy", "Sonora", "Sunny"];
const CAST_VOCATIVE = new RegExp(String.raw`,\s*(?:${CAST_NAMES.join("|")})\s*[,.!?…]`, "u");

/** A reply that calls someone by a cast name mid-sentence ("thank you, Nefarith."): said to the owner, that's a slip. */
export function callsByCastName(reply: string): boolean {
  return CAST_VOCATIVE.test(reply);
}

export function turnContext(args: {
  speakerId: string;
  language?: "en" | "jp";
  arrival?: string;
  memories: Memory[];
  notes: NoteChunk[];
  /**
   * The owner's own notes (Notes tab) in front of her as [note #id] lines: the
   * best matches, plus the newest when they talk about notes (`all`). `asked`:
   * they asked for a new note; `editAsked`: they asked to change one.
   */
  savedNotes?: { listed: { note: Pick<Note, "id" | "text">; max?: number }[]; all?: boolean; asked?: boolean; editAsked?: boolean; total?: number };
  friendshipPoints?: number;
  /** The owner said "remember" / 覚えて this turn. */
  rememberAsked?: boolean;
  /** Remind her to open with her mood line (taught in the stage rules). */
  moodLine?: boolean;
  /** The thread's care moment for this turn (`careFor`). */
  moment?: CareMoment | null;
  /** The thread's care notes for this turn (`careFor`), each its own line after the moment hint. */
  careNotes?: CareNote[];
  /** The owner asked her to whisper in this chat (`whisperWanted`). */
  whisper?: boolean;
  /** The owner stated a lasting preference or fact about themself (`statedPreference`). */
  statedPreference?: boolean;
  /** The owner's message looks like a joke or pun (`looksLikeJoke`). */
  joke?: boolean;
  /** A scare told for fun: a ghost, a haunting, a creak said with "funny" (`playfulScare`). */
  playfulScare?: boolean;
  /**
   * The owner asked to open a screen from a plain browser: Settings, the guide
   * and setup aren't here, so she says so instead of "opening it now".
   */
  browserScreens?: boolean;
  /** The owner asked to open a screen this turn: open it again even if it was opened before. */
  openAsked?: boolean;
  /**
   * She's coming into the chat partway (her reply isn't the one before the owner's newest message: they
   * picked her, called her, or someone passed the stage): the owner's newest message, which is what she answers.
   */
  joining?: string;
  /** A name the owner gave for themself is kept (a `name` preference). Without one she never puts a name on them. */
  ownerNameKnown?: boolean;
  /**
   * An app or window command the hub read from their message and carried out itself ("opened Google Chrome"),
   * or couldn't (a browser). `needsAccessibility`: it needs the Mac's Accessibility permission, which isn't given.
   */
  macCommand?: { done?: string; failed?: string; partial?: string; unconfirmed?: string; missing?: string[]; carriedOut: boolean; needsAccessibility?: boolean; caveat?: string; nowPlaying?: boolean };
  /** "Let her control apps and windows" is off and they asked for something on their Mac: what to tell them. */
  bridgesOff?: string;
  /** In the Mac app, they asked for something done to an app or window the hub couldn't read as a plain command. */
  windowAsked?: boolean;
  /** In the Mac app, a clear music or volume ask the hub couldn't read as a plain command (system-controls.ts `asksSystemNow`). */
  systemAsked?: boolean;
  /** Her own reply before this called the owner by a cast name ("thank you, Nefarith"): she's told not to again. */
  calledOwnerByCastName?: boolean;
  /** What speakers before her this turn already did to memory and reminders ("changed \"…\" to \"…\""). */
  doneThisTurn?: string[];
  /** Short name of the companion the owner is gushing about (`gushesAbout`), never the speaker. */
  gushingAbout?: string;
  /**
   * The owner asked for or talked about reminders: the pending ones (up to 8)
   * as [reminder #id] lines, and, when they asked for one (`asksReminder`),
   * the exact local clock to resolve "at 6" against.
   */
  reminders?: {
    now: number;
    timeZone: string;
    clock: boolean;
    /** Null when the turn doesn't list them (it only talked about the time). */
    pending: Pick<Reminder, "id" | "text" | "due_at">[] | null;
    /** Reminders that went off in the last few hours, so she knows what already happened. */
    recent?: Pick<Reminder, "id" | "text" | "due_at" | "fired_at" | "status">[];
  };
  /**
   * The `[connectors]` line (connectors/gateway.ts `contextLine`): what she can read from and what's off,
   * so she knows without a tool round. Trailing like the rest, so the cached prefix is untouched.
   */
  connectors?: string;
  /** They cut her last reply off (interrupt.ts `interruptedNote`), already worded. */
  interrupted?: string;
  /**
   * A calm turn's guard against repeats and stale topics (reply-shape.ts `focusLine`), already worded.
   * Hard moments leave it out: their own hints govern.
   */
  focus?: string;
  /** How long this reply should be, from the shape of their message (reply-shape.ts `shapeLine`). */
  length?: string | null;
}): string | undefined {
  const lines: string[] = [];
  if (args.arrival) lines.push(`[context] ${args.arrival}`);
  else {
    // Without this, companions answered jobs from another lane themselves.
    const lane = laneReminder(args.speakerId);
    if (lane) lines.push(`[context] ${lane}`);
  }
  if (args.interrupted) lines.push(args.interrupted);
  for (const memory of args.memories) lines.push(`${memoryLabel(memory)} ${memory.content}`);
  for (const note of args.notes) lines.push(`[doc ${note.path}] ${note.body.replace(/\s+/g, " ").slice(0, 700)}`);
  if (args.savedNotes) {
    const { listed, all, asked, editAsked, total } = args.savedNotes;
    for (const { note, max } of listed) lines.push(noteLine(note, max));
    if (all && !listed.length) lines.push("[context] They have no notes yet.");
    else if (all && total != null && total > listed.length) {
      lines.push(`[context] Those are their newest notes and the best matches; they have ${total} in all. find_notes looks through the rest.`);
    }
    if (asked) {
      lines.push("[context] They asked for a note: call add_note with it, in their words (it goes in their Notes tab, not your memory). In your reply just talk to them, a few words; never describe what kind of ask it was.");
    }
    if (editAsked && !asked) {
      lines.push("[context] They want a note changed: call edit_note with its id, mode append to add to it or replace with the exact words to change (find_notes first if it isn't in front of you). Deleting a whole note is done in their Notes tab: say so. In your reply just talk to them, a few words; never describe what kind of ask it was.");
    }
  }
  if (args.reminders) {
    const { now, timeZone, clock, pending, recent } = args.reminders;
    if (clock) lines.push(`[context] ${clockLine(now, timeZone)}`);
    for (const reminder of pending ?? []) lines.push(reminderContextLine(reminder, now, timeZone));
    if (pending && !pending.length) lines.push("[context] No reminders are waiting.");
    if (recent?.length) {
      for (const reminder of recent) lines.push(firedContextLine(reminder, now, timeZone));
      lines.push("[context] Those went off and were told to them in the chat: they were set and they worked.");
    }
  }
  if (args.connectors) lines.push(args.connectors);
  if (args.doneThisTurn?.length) {
    // A chime-in re-tried corrections Nef had already made (live check, 3 Dec): both were refused.
    lines.push(`[context] Already done this turn by whoever answered before you: ${args.doneThisTurn.join("; ")}. Don't call a tool for any of it again.`);
  }
  if (args.openAsked) {
    // 4 Dec: after asking four times she said "I've already called it" and opened nothing.
    lines.push("[context] They're asking to open a screen now. Call open_view for it now (open_app for another app on their Mac), even if you opened it earlier in this chat or said then that you couldn't: they may have closed it, and asking again means it isn't in front of them.");
  }
  if (args.macCommand) {
    // 4 Dec: Yuri copied an earlier "I can't open other apps" from the chat instead of opening Chrome.
    const { done, carriedOut, missing = [] } = args.macCommand;
    if (missing.length) {
      // 4 Dec: "open Photoshop" got "not something I can open from here"; it just isn't on the Mac.
      const names = missing.join(" or ");
      lines.push(`[context] Nothing opened for ${names}: no app called ${names} is installed on this Mac. Say so in a few words; don't say you're opening it, and don't guess another app.`);
    }
    if (!done) {
      // Only missing apps: nothing ran.
    } else if (!carriedOut) {
      lines.push(`[context] They asked for something on their Mac (it would have ${done}). They're in a web browser, and that works only in the Nefarith Mac app: tell them so in a few words, naming the Mac app. Nobody else can do it from here either, so don't pass it on, and don't say you're doing it.`);
    } else if (args.macCommand.needsAccessibility) {
      lines.push(`[context] They asked for this on their Mac (${done}), but their Mac hasn't allowed Nefarith to control other apps' windows yet. Say in a few words that they need to allow Accessibility for Nefarith; a notice with a button to it is showing. Don't say it's done.`);
    } else if (done) {
      lines.push(`[context] Done just now, as they asked: the house ${done} on their Mac. Acknowledge it in a few words in your own voice, as something you just did (not as if it had been done before they asked). Never say you can't do it: anything said earlier in this chat about not opening apps or windows is out of date. Don't call a tool again for what's listed here; if their message also asked for something on their Mac that isn't listed, make that call now.${args.macCommand.caveat ?? ""}`);
      if (args.macCommand.nowPlaying) lines.push(`[context] ${NOW_PLAYING_TELL}`);
    }
    // 5 Dec: she said "Calculator's on the right half now." when the Mac had found no Calculator.
    if (carriedOut && args.macCommand.failed) {
      lines.push(`[context] It did NOT work on their Mac: ${args.macCommand.failed}. Say that first, plainly, in a few words. Don't say it's done or being done, and don't say you'll do it: nothing more will happen unless they ask again.`);
    }
    if (carriedOut && args.macCommand.partial) {
      lines.push(`[context] Partly done on their Mac: ${args.macCommand.partial}. Say plainly what happened and what didn't, in a few words: it did happen, so don't call it a failure, and don't describe it as anything else.`);
    }
    if (carriedOut && args.macCommand.unconfirmed) {
      lines.push(`[context] The Mac hasn't confirmed these yet: ${args.macCommand.unconfirmed}. Say you've asked for it; don't say it's done, and don't promise to tell them later: no answer comes back to you after this.`);
    }
  }
  if (args.bridgesOff) lines.push(`[context] They asked for something on their Mac, but ${args.bridgesOff}`);
  if (args.windowAsked) {
    lines.push("[context] They're asking for something done to an app or a window on their Mac. Call control_window for it now (open_app to open one, arrange_windows to tile several): you can, whatever was said earlier in this chat. Don't offer or ask first, and never say you'll do it later: do it now or say you can't.");
  }
  if (args.systemAsked) {
    // 10 Dec: "can you try playing the last media that was playing?" got "None of my connectors cover Apple Music".
    lines.push("[context] They're asking about the music or the sound on their Mac. control_system does it: now_playing for what's on, play (resumes whatever played last), pause, next, previous, the volume. Call it now, then say what its result says. Never say you can't, that no connector covers it, or that you can't send media keys: anything said earlier in this chat about not reaching their music is out of date.");
  }
  if (args.browserScreens) {
    lines.push("[context] They're in a web browser, not the Mac app. Settings here holds only the voices; the chat model, keys, shortcuts, permissions, the guide and setup are only in the Nefarith Mac app: for those say that in a few words rather than offering to open them, and don't list what else you can open. Opening another app on their Mac (Chrome, Notes…) works only in the Mac app too: for that, don't say you're opening it; just say so in a few words.");
  }
  if (args.statedPreference && !args.rememberAsked) lines.push(`[context] ${STATED_PREFERENCE}`);
  if (args.rememberAsked) {
    // Without this nudge, fast replies said "noted" and saved nothing.
    lines.push("[context] The owner asked you to remember something. Unless it's already in a [memory …] line, say your reply, then call save_memory for it.");
  }
  if (args.speakerId === "capella" && args.friendshipPoints != null) {
    const level = friendshipLevel(args.friendshipPoints);
    lines.push(`[context] Your friendship with the owner: ${level.name}. ${level.line}`);
  }
  // Sits next to the owner's message so it outweighs a history in the other language.
  if (args.language === "jp") {
    lines.push("[context] Reply in natural spoken Japanese (日本語) this turn, in your own Japanese speech style. Keep any summon/hand_back/remember/done lines in English.");
  } else if (args.language === "en") {
    lines.push("[context] Reply in English this turn.");
  }
  // Read in the moment: without these, the fast model answered puns literally
  // and met praise for another companion with plain cheer.
  if (args.moment) lines.push(`[context] ${MOMENT_HINTS[args.moment]}`);
  for (const note of args.careNotes ?? []) lines.push(`[context] ${NOTE_HINTS[note]}`);
  if (args.whisper) {
    lines.push("[context] They asked you to whisper, and your voice stays a whisper in this chat until they ask for your normal voice: keep the words hushed, close and short to match.");
  }
  // A hard moment silences the light hints: no "it's a joke" or "you're jealous" next to an emergency, a fright or grief.
  const light = !args.moment && !args.careNotes?.length;
  if (args.joke && light && !args.playfulScare) {
    // In Japanese the fast model misread a ダジャレ's sound play when it tried to explain it,
    // and took it as news when told nothing: so, no explaining, and never literal.
    lines.push(
      args.language === "jp"
        ? "[context] This looks like a ダジャレ: a play on the same sounds, not news about their life. Don't take it literally and don't explain how it works: just react to it as a ダジャレ (a laugh, a groan at how bad it is, maybe a tiny one back) in two or three sentences."
        : "[context] This looks like a joke or a pun. Get the double meaning in your head first, then react to the joke like a person (a laugh, a groan, one back) in two or three sentences. Don't explain it, and don't ask about its topic.",
    );
  }
  // Under a watch note too: a ghost story is everyday talk, and on 3 Dec it got a safety check.
  const onlyWatch = !args.moment && (args.careNotes ?? []).every((note) => note === "watch" || note === "vented");
  if (args.playfulScare && onlyWatch) {
    lines.push(`[context] ${PLAYFUL_SCARE}`);
  }
  if (args.gushingAbout && light) {
    lines.push(`[context] They're gushing about ${args.gushingAbout}, not you, and it stings: your mood is jealous. Let it show first, your own way and still fond, before anything nice about her. Stay in the moment: a few sentences, no pivot to work, no offer at the end.`);
  }
  if (args.joining != null) {
    // 4 Dec: Sunny, picked from the cast strip mid-chat, answered Amy's old joke ask ("tell me the setup")
    // instead of "Hey Sunny, do you mind taking a walk?": the chat came to her as one long block of others' lines.
    const quote = args.joining.replace(/\s+/g, " ").trim().slice(0, 240);
    lines.push(`[context] You're coming into this chat partway: the lines above were said to whoever was on stage then, and they've had their answers. Your reply is to their newest message, the last [The owner said] line ("${quote}"), not to anything asked before it.`);
  }
  // ownerNameKnown is always set by a real turn: with no name kept, every turn gets this line.
  if (args.ownerNameKnown === false || (!args.ownerNameKnown && (args.joining != null || args.calledOwnerByCastName))) {
    // 4 Dec: with no name kept, Amy called the owner "Nefarith" (Nef's full name, said in the chat earlier), three times,
    // the last while already on stage, copying her own earlier reply.
    lines.push("[context] You don't know their name, so it's just \"you\". Never call them Nefarith, Nef or any of the cast's names: those are yours and the others', not theirs.");
  }
  // Near the end, so it outweighs a long chat's habits; light hints above (a joke, jealousy) set their own length.
  if (args.focus) lines.push(args.focus);
  if (args.length) lines.push(`[context] ${args.length}`);
  // Last, so it's the freshest thing she reads before writing.
  if (args.moodLine) {
    lines.push("[context] First line, on its own, starting with the word mood: `mood <one of the moods> <0–1>` for how the owner's newest message makes you feel. Then your reply.");
  }
  return lines.length ? lines.join("\n") : undefined;
}
