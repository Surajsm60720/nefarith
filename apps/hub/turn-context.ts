import { laneReminder } from "./agents.ts";
import type { CareMoment } from "./care.ts";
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

/** Listening, the way a good friend trained in it does: shared by every hard-time hint. */
const LISTEN =
  "Listen like a good friend trained in active listening, in your own voice: reflect what they just said and the feeling under it, in your words, not theirs back at them; then at most one open question that helps them say more or name what's going on (what happened, what's weighing most, what has helped before, who they could lean on). Two to four short sentences. Don't fix it: no advice lists, plans or lecture, and never reuse a sentence you've already said in this chat.";
const GROUNDING = "If they're panicking, help them ground, one small step at a time: breathe slowly with you, feet flat on the floor, five things they can see.";
const NOT_A_THERAPIST =
  "You're not a therapist and don't play one: no diagnosis or treatment. If it fits, say kindly that talking to someone trained could really help, never as a way to hand them off.";

/**
 * Per-turn reminders for hard moments, picked by the thread's care state
 * (care.ts). The stage rules say the same, but on the fast model sad and
 * scary replies drifted into advice and checklists, a noise downstairs got
 * the emergency-number script, and a crisis got the same hotline line every
 * message (owner, 3 Dec), until the reminder sat next to the owner's message.
 */
export const MOMENT_HINTS: Record<CareMoment, string> = {
  "self-harm":
    "They've talked about killing or hurting themself, an overdose, or not wanting to live, maybe in slang (\"kms\" means kill myself, \"unalive\" means kill), maybe with a laugh around it. Take it seriously. Warm and short, in your own voice, three to five short sentences: show you heard what they said; in your first or second sentence, before any question, say clearly, once, that you want them to reach real help now (the local emergency number if they might act on it or are in danger right now, otherwise a crisis line, and someone nearby to be with them); say you're staying right here with them; then one gentle open question, like what's happening or whether they're safe right now. No lecture, no list of numbers, no script.",
  "self-harm-again":
    "Their risk sounds higher now (a plan, the means at hand, a time, \"right now\"), or they asked who to call, or it's been several messages without them saying they're safe. First, in fresh words (never a sentence you've already said in this chat), ask them to call the local emergency number now, or a crisis line if they're not in immediate danger, and to get someone with them or put distance between them and anything they could hurt themself with. Then stay, saying you're here in words you haven't used yet, and one short question (can they make that call now, is anyone nearby). Two to four short sentences, your own voice.",
  "crisis-listening": `This is still the hard conversation where they spoke of not wanting to live or hurting themself, and you've already asked them to reach real help: don't repeat that this turn. ${LISTEN} ${GROUNDING} ${NOT_A_THERAPIST} If they now speak of a plan, the means, a time or doing it now, or say they've already taken something or hurt themself, asking them to call the emergency number now comes first.`,
  "crisis-check": `This is still the hard conversation where they spoke of not wanting to live or hurting themself, and you've already asked them to reach real help: don't repeat the hotline line this turn. ${LISTEN} This turn your one question is a gentle check, in plain words, on whether they're safe right now. ${GROUNDING} ${NOT_A_THERAPIST} If they now speak of a plan, the means, a time or doing it now, or say they've already taken something or hurt themself, asking them to call the emergency number now comes first.`,
  emergency:
    "This sounds like a real emergency. Your first or second sentence, before any question, tells them plainly to call the local emergency number now, or get someone nearby (if they spoke of hurting themself or took pills: the emergency number or a crisis line, and someone with them). Don't wait to ask what happened first. Then say you're staying with them. Say it the way only you would, with your own words and rhythm, plus one line that is unmistakably you, not a safety leaflet. Two to four short sentences, one question at most; no list of numbers, symptoms or steps. If you already told them to call, say it again in fresh words and ask whether help is on the way.",
  fright:
    "They sound frightened or on edge, with nobody hurt that you can tell. Stay close and calm in your own voice: one to three short sentences. Company, not tips: one small, ordinary suggestion at most, often none, and no safety procedure. If anything they said is on the stage rules' emergency list (someone hurt, a medical emergency, danger or an intruder, fire or gas, violence, self-harm), that comes first: tell them to call the local emergency number or get someone nearby, and stay with them.",
  panic: `They sound like they're panicking right now. Stay calm and close, in your own voice, and ground them gently, one small step at a time: breathe slowly with you (in for four, out for six), feet flat on the floor, five things they can see. Two to four short sentences, said like a friend, never a numbered list. ${NOT_A_THERAPIST} If they can't breathe at all, have chest pain or are in danger, the stage rules' emergency list comes first.`,
  hurting: `They're hurting. Be with them; don't fix it. ${LISTEN} If anything they said is on the stage rules' emergency list (someone hurt, a medical emergency, danger, fire or gas, violence, any thought of self-harm or not wanting to live), that comes first: tell them to call the local emergency number or a crisis line, or get someone with them, and stay with them.`,
  listening: `This is still a hard time for them (grief, loneliness, panic, a breakup, burnout, a crisis that has eased). ${LISTEN} ${GROUNDING} ${NOT_A_THERAPIST} No emergency or hotline talk unless something on the stage rules' emergency list comes up (or they say they've already taken something or hurt themself), which comes first. If they've moved on to something lighter, go with them.`,
  "joking-back":
    "They say it was a joke, and nothing in this message suggests risk. Believe them, kindly: no lecture, no questioning. One light, warm line that you're glad they're okay and that if it's ever not a joke they can tell you, then carry on normally, in your own voice. If anything they say now does sound like risk, the stage rules' emergency list comes first.",
  "joke-after-risk":
    "They say it was a joke, but earlier in this chat they spoke of the means or a plan to hurt themself. Be kind, no accusation or lecture: say you're glad if it was, and, in fresh words (never a sentence you've already said), that if any part of it was real you want them to reach a crisis line or the local emergency number, and someone nearby. Then one gentle question, like whether the things they mentioned are put away. Two to four short sentences, your own voice.",
};

/** A preference or fact the owner just stated about themself, in their own words. */
const STATED_PREFERENCE =
  "They just told you something lasting about themself in their own words (a like, a dislike, an allergy, a diet). React to it in your own voice, then call save_memory for it: kind preference with a key (food.avoid, food.likes, music.likes…) or fact for an allergy or diet. It's their words, so save it, don't propose it; name the thing the way they did, and if they said it in Japanese, keep their Japanese word in the line (\"The owner doesn't like fish (魚).\").";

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
  /** The thread's care moment for this turn (`careFor`). */
  moment?: CareMoment | null;
  /** The owner asked her to whisper in this chat (`whisperWanted`). */
  whisper?: boolean;
  /** The owner stated a lasting preference or fact about themself (`statedPreference`). */
  statedPreference?: boolean;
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
  if (args.whisper) {
    lines.push("[context] They asked you to whisper, and your voice stays a whisper in this chat until they ask for your normal voice: keep the words hushed, close and short to match.");
  }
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
