import { NEUTRAL, moodFor, type ReplyMood } from "./mood.ts";

/**
 * A cheap local read of how a companion feels about the owner's message:
 * keywords, no model call, English and Japanese. It drives her face the
 * moment a turn starts (the provisional `mood` event), stands in when her
 * reply has no usable mood line, and, for heavy personal news only
 * (`heavyPersonalNews`), overrules a light mood line.
 */

const OTHER_NAMES = /\b(nef|nefarith|yuri|ellie|capella|amy|amethyst|sunny|sonora)\b|(ネフ|ユリ|エリー|カペラ|エイミー|アメジスト|サニー|ソノラ)/i;
const NAME_TO_ID: Record<string, string> = {
  nef: "nef",
  nefarith: "nef",
  ネフ: "nef",
  yuri: "yuri",
  ユリ: "yuri",
  ellie: "capella",
  capella: "capella",
  エリー: "capella",
  カペラ: "capella",
  amy: "amethyst",
  amethyst: "amethyst",
  エイミー: "amethyst",
  アメジスト: "amethyst",
  sunny: "sonora",
  sonora: "sonora",
  サニー: "sonora",
  ソノラ: "sonora",
};

/** Laughing it off: heavy words in a joking message aren't heavy. */
const LAUGHING = /\b(lol|lmao|rofl|haha+|hehe+|jk|just kidding|kidding)\b|😂|🤣|😆|😅|[笑ｗ]{1,}$|www/i;
/** "I'm not sad at all", "never been less scared". */
const NEGATED =
  /\b(not|n't|never|no longer|isn't|wasn't)\s+(?:\w+\s+){0,2}(sad|scared|afraid|lonely|hurt|upset|depressed|worried|crying)\b|(悲しくない|怖くない|寂しくない)/i;

const RELATIVE =
  "(?:mom|mum|mother|dad|father|grandma|grandmother|gran|granny|nan|nana|grandpa|grandfather|granddad|sister|brother|friend|best friend|dog|cat|pet|wife|husband|partner|boyfriend|girlfriend|aunt|auntie|uncle|cousin|son|daughter|baby|kid)";
/** Personal grief or a loved one in danger: "my grandma's in hospital", "my dog died". */
const GRIEF = [
  new RegExp(
    `\\bmy\\s+(?:\\w+\\s+){0,2}${RELATIVE}(?:'s)?\\b[^.!?\\n]{0,50}?\\b(died|passed away|passed on|is dying|won'?t make it|might not make it|in (?:the )?hospital|in (?:the )?icu|has cancer|got cancer|was diagnosed|had a stroke|had a heart attack)\\b`,
    "i",
  ),
  new RegExp(`\\b(i|we) lost (my|our) ${RELATIVE}\\b`, "i"),
  new RegExp(`\\bmy ${RELATIVE}(?:'s)? funeral\\b`, "i"),
  /(亡くなった|亡くなりました|死んじゃった|死んだ|他界した|危篤|入院(した|して|中))/,
];
/** The owner in danger right now. */
const DANGER = [
  /\b(someone|somebody|a (man|guy|stranger|person))\s+(?:is\s+|'s\s+)?(outside|at (my|the) (door|window)|in (my|the) (house|flat|apartment|room|garden)|following me|breaking in|trying to get in)\b/i,
  /\b(i'?m|i am|i've been) (hurt|bleeding|injured|being followed|stuck|trapped)\b/i,
  /\bthe doctor wants\b[^.!?]{0,40}\bmore tests\b|\btest results\b[^.!?]{0,40}\b(bad|worried|scared)\b/i,
  /(誰か(が|が家の)?外に(いる|いて)|誰かいる|つけられて|後をつけ|怪我(した|して)|血が出)/,
];
/** Noise and being alone, together: "a weird scratching noise in the wall and I'm home alone". */
const NOISE = /\b(noise|noises|scratching|footsteps|knocking|banging|creaking)\b/i;
const ALONE = /\b(home alone|i'?m alone|by myself)\b/i;
/** The owner low about themself. */
const SAD = [
  /\bi (feel|am|'m|'ve been feeling)\s+(so |really |very |kind of |a bit )?(sad|lonely|empty|depressed|miserable|worthless|awful|terrible|low|down)\b/i,
  /\bi (failed|bombed|flunked) (my|the|an?) (exam|test|interview|class)\b/i,
  /\blet (everyone|you|them|people|my \w+) down\b/i,
  /\b(not friends anymore|stopped (answering|talking to me)|broke up with me|dumped me|left me)\b/i,
  /\beverything feels (grey|gray|pointless|heavy|wrong)\b/i,
  /\b(i'?ve been crying|can'?t stop crying|i cried)\b/i,
  /(悲しい|寂しい|さみしい|つらい|辛い|泣いて|泣きそう|落ち込)/,
];

/**
 * Heavy personal news: grief, danger, the owner low about themself. Precise
 * on purpose: "the build failed", "a hospital appointment", "the funeral home
 * invoice", "I'm not sad at all" and "power's out lol" are not heavy.
 */
export function heavyPersonalNews(text: string): ReplyMood | null {
  if (LAUGHING.test(text) || NEGATED.test(text)) return null;
  if (DANGER.some((re) => re.test(text)) || (NOISE.test(text) && ALONE.test(text))) return { mood: "scared", intensity: 0.75 };
  if (GRIEF.some((re) => re.test(text))) return { mood: "heartbroken", intensity: 0.8 };
  if (SAD.some((re) => re.test(text))) return { mood: "whisper", intensity: 0.7 };
  return null;
}

type Rule = { test: (text: string) => boolean; pick: (agentId: string) => ReplyMood };
const by = (moods: Partial<Record<string, ReplyMood>>, fallback: ReplyMood) => (agentId: string) =>
  moods[agentId] ?? fallback;
const re = (pattern: RegExp) => (text: string) => pattern.test(text);

/** Directed at her, not about a client or a build. "Shut up, that's amazing!!" is delight. */
function rudeToHer(text: string): boolean {
  if (LAUGHING.test(text)) return false;
  if (/\bshut up\b/i.test(text) && /\b(amazing|no way|seriously|wow|incredible|awesome)\b|!!/i.test(text)) return false;
  return /\b(i hate you|shut up|you'?re (useless|stupid|annoying|the worst|an idiot|pathetic)|you idiot|stupid bot)\b|(うざい|黙れ|ムカつく)/i.test(text);
}

const RULES: Rule[] = [
  {
    // Fright without the owner being in danger: a spooky story, a mouse, a storm.
    test: (text) =>
      !LAUGHING.test(text) &&
      !NEGATED.test(text) &&
      /\b(scared|terrified|afraid|frightened|creepy|intruder|ghost|pitch black|hacked|logged into my|ran across)\b|(怖い|こわい|不安|ゾッと)/i.test(text),
    pick: by({ yuri: { mood: "scared", intensity: 0.45 } }, { mood: "scared", intensity: 0.6 }),
  },
  {
    test: rudeToHer,
    pick: by({ amethyst: { mood: "heartbroken", intensity: 0.55 } }, { mood: "angry", intensity: 0.55 }),
  },
  {
    test: re(
      /\b(love you|crush on you|date with me|go out with me|marry me|kiss|my favou?rite part of the day|spend every|cute when|you'?re (so )?(cute|beautiful|pretty|adorable|gorgeous))\b|(大好き|好きだよ|好きです|愛してる|かわいい|可愛い|デートしよう)/i,
    ),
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
    // A riddle with its punchline ("Why don't skeletons fight? They don't have the guts."), or a laugh.
    test: re(
      /\b(why (did|do|don'?t|does|doesn'?t|can'?t|was|is|are|aren'?t)\b[^?]*\?\s*\S|what do you call|knock knock|get it\??|pun|joke|haha+|lol|lmao)|😂|🤣|\bimpossible to put down\b|(笑|ｗｗ|www|ダジャレ)/i,
    ),
    pick: by({ nef: { mood: "laughing", intensity: 0.35 }, sonora: { mood: "laughing", intensity: 0.8 } }, { mood: "laughing", intensity: 0.55 }),
  },
  {
    test: re(
      /\b(thank you|thanks|proud of you|amazing|brilliant|the best|reliable|you'?re (really |so )?(good|great|smart|awesome)|nice work|good job|well done|makes my (whole )?day)\b|(ありがとう|すごい|さすが|助かった)/i,
    ),
    pick: by(
      { capella: { mood: "tsundere", intensity: 0.6 }, amethyst: { mood: "flustered", intensity: 0.65 } },
      { mood: "happy", intensity: 0.55 },
    ),
  },
  {
    test: re(/\b(i got the job|good news|so excited|too excited|we did it|it worked)\b|(嬉しい|うれしい|やった|楽しい)/i),
    pick: () => ({ mood: "happy", intensity: 0.6 }),
  },
  {
    test: re(/\b(bet you|admit it|smug|bossing|new record|strikes again|i saw (it|that)|you totally|do you (actually|even))\b/i),
    pick: by({ capella: { mood: "tsundere", intensity: 0.55 }, amethyst: { mood: "flustered", intensity: 0.5 } }, { mood: "laughing", intensity: 0.45 }),
  },
  {
    test: (text) => !/\bexcited\b/i.test(text) && /\b(whisper|shh+|quietly|everyone'?s asleep|secret|can'?t sleep)\b|(眠れない|内緒|こっそり)/i.test(text),
    pick: () => ({ mood: "whisper", intensity: 0.55 }),
  },
];

const FOND = /\b(love (her|him)|favou?rite|the best|amazing|so (sweet|fun|fast|good)|trust (her|him) most|funnier|better than you)\b|(大好き|最高|一番)/i;

/** How she likely feels about the owner's message, from keywords alone. */
export function heuristicMood(agentId: string, ownerText: string): ReplyMood {
  const text = ownerText.trim();
  if (!text) return NEUTRAL;
  const heavy = heavyPersonalNews(text);
  if (heavy) return moodFor(agentId, heavy.mood, heavy.intensity);
  // Fond words about another companion: jealousy.
  const named = text.match(OTHER_NAMES);
  const other = named ? NAME_TO_ID[(named[1] ?? named[2] ?? "").toLowerCase()] ?? NAME_TO_ID[named[2] ?? ""] : undefined;
  if (other && other !== agentId && FOND.test(text)) {
    return moodFor(agentId, "jealous", agentId === "capella" && other === "sonora" ? 0.7 : 0.5);
  }
  for (const rule of RULES) {
    if (rule.test(text)) {
      const picked = rule.pick(agentId);
      return moodFor(agentId, picked.mood, picked.intensity);
    }
  }
  return NEUTRAL;
}
