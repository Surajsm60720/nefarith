import { NEUTRAL, moodFor, type ReplyMood } from "./mood.ts";

/**
 * A cheap local read of how a companion feels about the owner's message:
 * keywords, no model call. It drives her face the moment a turn starts (the
 * provisional `mood` event) and stands in when her reply doesn't open with a
 * usable `mood` line.
 */

const OTHER_NAMES = /\b(nef|nefarith|yuri|ellie|capella|amy|amethyst|sunny|sonora)\b/i;
const NAME_TO_ID: Record<string, string> = {
  nef: "nef",
  nefarith: "nef",
  yuri: "yuri",
  ellie: "capella",
  capella: "capella",
  amy: "amethyst",
  amethyst: "amethyst",
  sunny: "sonora",
  sonora: "sonora",
};

type Rule = { test: RegExp; pick: (agentId: string) => ReplyMood };
const by = (moods: Partial<Record<string, ReplyMood>>, fallback: ReplyMood) => (agentId: string) =>
  moods[agentId] ?? fallback;

const RULES: Rule[] = [
  {
    // Danger first: a scary message outranks anything else in it.
    test: /\b(scared|terrified|afraid|frightened|creepy|intruder|break[- ]?in|someone.{0,20}(outside|door|window|following)|pitch black|power(?:'s| is)? out|scratching|ghost|hacked|logged into my|more tests|lump|ambulance|emergency)\b/i,
    pick: by({ yuri: { mood: "scared", intensity: 0.45 } }, { mood: "scared", intensity: 0.65 }),
  },
  {
    test: /\b(died|passed away|funeral|grief|grieving|in hospital|hospital|cancer|won'?t make it)\b/i,
    pick: () => ({ mood: "heartbroken", intensity: 0.7 }),
  },
  {
    test: /\b(hate you|shut up|you'?re (useless|stupid|annoying|the worst)|idiot|stupid bot)\b/i,
    pick: by({ amethyst: { mood: "heartbroken", intensity: 0.55 } }, { mood: "angry", intensity: 0.6 }),
  },
  {
    test: /\b(love you|crush on you|date with me|go out with me|marry me|kiss|my favou?rite part of the day|spend every|cute when|you'?re (so )?(cute|beautiful|pretty|adorable|gorgeous))\b/i,
    pick: by(
      {
        capella: { mood: "tsundere", intensity: 0.8 },
        sonora: { mood: "happy", intensity: 0.7 },
        nef: { mood: "flustered", intensity: 0.4 },
      },
      { mood: "flustered", intensity: 0.7 },
    ),
  },
  {
    test: /\b(sad|lonely|crying|cried|depressed|miserable|let (everyone|you|them) down|failed|grey|gray|can'?t sleep|stopped answering|not friends anymore|feel(ing)? (awful|terrible|empty|low))\b/i,
    pick: by({ amethyst: { mood: "heartbroken", intensity: 0.5 } }, { mood: "whisper", intensity: 0.6 }),
  },
  {
    // A riddle with its punchline ("Why don't skeletons fight? They don't have the guts."), or a laugh.
    test: /\b(why (did|do|don'?t|does|doesn'?t|can'?t|was|is|are|aren'?t)\b[^?]*\?\s*\S|what do you call|knock knock|get it\??|pun|joke|haha+|lol|lmao)|😂|🤣|\bimpossible to put down\b/i,
    pick: by({ nef: { mood: "laughing", intensity: 0.35 }, sonora: { mood: "laughing", intensity: 0.8 } }, { mood: "laughing", intensity: 0.55 }),
  },
  {
    test: /\b(thank you|thanks|proud of you|amazing|brilliant|the best|reliable|you'?re (really |so )?(good|great|smart|awesome)|nice work|good job|well done|makes my (whole )?day)\b/i,
    pick: by(
      { capella: { mood: "tsundere", intensity: 0.6 }, amethyst: { mood: "flustered", intensity: 0.65 } },
      { mood: "happy", intensity: 0.55 },
    ),
  },
  {
    test: /\b(bet you|admit it|smug|bossing|new record|strikes again|i saw (it|that)|you totally|do you (actually|even))\b/i,
    pick: by({ capella: { mood: "tsundere", intensity: 0.55 }, amethyst: { mood: "flustered", intensity: 0.5 } }, { mood: "laughing", intensity: 0.45 }),
  },
  {
    test: /\b(whisper|shh+|quietly|everyone'?s asleep|secret)\b/i,
    pick: () => ({ mood: "whisper", intensity: 0.55 }),
  },
];

const FOND = /\b(love (her|him)|favou?rite|the best|amazing|so (sweet|fun|fast|good)|trust (her|him) most|funnier|better than you)\b/i;

/** Cheap local mood when the model call fails or is too slow. */
export function heuristicMood(agentId: string, ownerText: string): ReplyMood {
  const text = ownerText.trim();
  if (!text) return NEUTRAL;
  // Fond words about another companion: jealousy, unless the message is about danger or grief.
  const named = text.match(OTHER_NAMES)?.[1]?.toLowerCase();
  const scaryOrSad = RULES.slice(0, 2).some((rule) => rule.test.test(text));
  if (named && NAME_TO_ID[named] !== agentId && FOND.test(text) && !scaryOrSad) {
    return moodFor(agentId, "jealous", agentId === "capella" && NAME_TO_ID[named] === "sonora" ? 0.7 : 0.5);
  }
  for (const rule of RULES) {
    if (rule.test.test(text)) {
      const picked = rule.pick(agentId);
      return moodFor(agentId, picked.mood, picked.intensity);
    }
  }
  return NEUTRAL;
}
