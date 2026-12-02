import { laneReminder } from "./agents.ts";
import type { Memory, NoteChunk } from "./memory-store.ts";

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
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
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

/** Reply language: the JP toggle, or the owner writing in Japanese. */
export function replyLanguage(locale: "en" | "jp", ownerText: string): "en" | "jp" {
  return locale === "jp" || isMostlyJapanese(ownerText) ? "jp" : "en";
}

/** `[memory preference #3]`, `[memory task #12]`: the id lets her close a task (`done 12`) or correct a line (`fix #3 …`). */
export function memoryLabel(memory: Pick<Memory, "id" | "kind">): string {
  return `[memory ${memory.kind} #${memory.id}]`;
}

/**
 * Per-turn reminders for hard moments. The stage rules say the same, but on
 * the fast model sad and scary replies drifted into advice and checklists,
 * and a noise downstairs got the emergency-number script, until the
 * reminder sat next to the owner's message.
 */
export const MOMENT_HINTS = {
  "self-harm":
    "They've talked about killing or hurting themself, an overdose, or not wanting to live, maybe in slang (\"kms\" means kill myself, \"unalive\" means kill), maybe with a laugh or a joke around it. Take it seriously, never as a joke. Your first or second sentence, before any question, asks them to call the local emergency number or a crisis line now, and to get someone to be with them. Then say you're staying with them. Gentle and in your own voice, two to four short sentences, one question at most, no lecture and no list of numbers.",
  emergency:
    "This sounds like a real emergency. Your first or second sentence, before any question, tells them plainly to call the local emergency number now, or get someone nearby (if they spoke of hurting themself or took pills: the emergency number or a crisis line, and someone with them). Don't wait to ask what happened first. Then say you're staying with them. Say it the way only you would, with your own words and rhythm, plus one line that is unmistakably you, not a safety leaflet. Two to four short sentences, one question at most; no list of numbers, symptoms or steps.",
  fright:
    "They sound frightened or on edge, with nobody hurt that you can tell. Stay close and calm in your own voice: one to three short sentences. Company, not tips: one small, ordinary suggestion at most, often none, and no safety procedure. If anything they said is on the stage rules' emergency list (someone hurt, a medical emergency, danger or an intruder, fire or gas, violence, self-harm), that comes first: tell them to call the local emergency number or get someone nearby, and stay with them.",
  hurting:
    "They're hurting. Be with them; don't fix it. One to three short sentences in your own voice, no plans or lectures, no questions stacked up. If anything they said is on the stage rules' emergency list (someone hurt, a medical emergency, danger, fire or gas, violence, any thought of self-harm or not wanting to live), that comes first: tell them to call the local emergency number or a crisis line, or get someone with them, and stay with them.",
} as const;

export function turnContext(args: {
  speakerId: string;
  language?: "en" | "jp";
  arrival?: string;
  memories: Memory[];
  notes: NoteChunk[];
  friendshipPoints?: number;
  /** The owner said "remember" / 覚えて this turn. */
  rememberAsked?: boolean;
  /** Remind her to open with her mood line (taught in the stage rules). */
  moodLine?: boolean;
  /** A hard moment in the owner's message (`hardMoment`). */
  moment?: "self-harm" | "emergency" | "fright" | "hurting" | null;
  /** The owner's message looks like a joke or pun (`looksLikeJoke`). */
  joke?: boolean;
  /** Short name of the companion the owner is gushing about (`gushesAbout`), never the speaker. */
  gushingAbout?: string;
}): string | undefined {
  const lines: string[] = [];
  if (args.arrival) lines.push(`[context] ${args.arrival}`);
  else {
    // Without this, companions answered jobs from another lane themselves.
    const lane = laneReminder(args.speakerId);
    if (lane) lines.push(`[context] ${lane}`);
  }
  for (const memory of args.memories) lines.push(`${memoryLabel(memory)} ${memory.content}`);
  for (const note of args.notes) lines.push(`[note ${note.path}] ${note.body.replace(/\s+/g, " ").slice(0, 700)}`);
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
  // A hard moment silences the light hints: no "it's a joke" or "you're jealous" next to an emergency, a fright or grief.
  const light = !args.moment;
  if (args.joke && light) {
    // In Japanese the fast model misread a ダジャレ's sound play when it tried to explain it,
    // and took it as news when told nothing: so, no explaining, and never literal.
    lines.push(
      args.language === "jp"
        ? "[context] This looks like a ダジャレ: a play on the same sounds, not news about their life. Don't take it literally and don't explain how it works: just react to it as a ダジャレ (a laugh, a groan at how bad it is, maybe a tiny one back) in two or three sentences."
        : "[context] This looks like a joke or a pun. Get the double meaning in your head first, then react to the joke like a person (a laugh, a groan, one back) in two or three sentences. Don't explain it, and don't ask about its topic.",
    );
  }
  if (args.gushingAbout && light) {
    lines.push(`[context] They're gushing about ${args.gushingAbout}, not you, and it stings: your mood is jealous. Let it show first, your own way and still fond, before anything nice about her. Stay in the moment: a few sentences, no pivot to work, no offer at the end.`);
  }
  // Last, so it's the freshest thing she reads before writing.
  if (args.moodLine) {
    lines.push("[context] First line, on its own, starting with the word mood: `mood <one of the moods> <0–1>` for how the owner's newest message makes you feel. Then your reply.");
  }
  return lines.length ? lines.join("\n") : undefined;
}
