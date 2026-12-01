import type { Message } from "./db.ts";
import { MOODS, NEUTRAL, isMood, moodFor, type Mood, type ReplyMood } from "./mood.ts";
import { estimateLlmUsd } from "./usage.ts";

/**
 * Appraisal: before a companion answers, a small fast model call reads what
 * the owner just said and decides how she feels about it. The mood comes from
 * the owner's input, not from whatever the reply model writes, so a corny joke
 * gets a laugh and a romantic line gets a blush instead of a polite back-off.
 *
 * Never blocks the turn: on an error or after TIMEOUT_MS it falls back to a
 * local keyword heuristic.
 */

export const APPRAISAL_MODEL = "claude-haiku-5-5";
/** Measured p50 through the gateway is ~1.1 s; past this the heuristic answers. */
export const APPRAISAL_TIMEOUT_MS = 1500;

/** How each companion tends to feel, for the appraiser. Stable text: part of the cached prefix. */
const TEMPERAMENTS: Record<string, string> = {
  nef: "Nef (id nef): the relaxed, dry lead. Fond of the owner under the cool. Jokes and teasing: laughing (a dry laugh, low to mid). Compliments and romantic lines: happy or flustered, low to mid — one crack in the cool showing. Owner fond of another companion: a little jealous.",
  yuri: "Yuri (id yuri): calm, warm older sister. Jokes: laughing, fond. Compliments: happy. Romantic lines: flustered, a shy warmth. Owner sad: whisper. Danger: scared but steady (mid).",
  capella: "Ellie (id capella): prickly tsundere finisher. Compliments, thanks, romantic lines, being caught caring: tsundere (strong for romance). Corny jokes: laughing she tries to hide, or tsundere if the joke teases her. Owner fond of someone else, above all Sunny: jealous. Sloppiness or rudeness: angry (low to mid).",
  amethyst: "Amy (id amethyst): shy, kind, the hardest worker. Compliments and romantic lines: flustered (strong). Jokes: laughing, soft. Owner sad or blaming themself: whisper, or heartbroken for real grief. Bad news or risk: scared.",
  sonora: "Sunny (id sonora): bright, playful, fast. Jokes and teasing: laughing (strong). Compliments: happy. Romantic lines: happy or laughing — she flirts back; flustered only when it's very earnest. Owner fond of someone else: jealous, a playful pout.",
};

export const APPRAISAL_SYSTEM = `You read the room for five companion characters who live on the owner's Mac. Before one of them answers, you decide how she feels about what the owner just said. The feeling comes from the owner's words and tone, read through her temperament. Answer with the mood and its intensity only.

Moods:
- neutral: plain requests, logistics, nothing personal or emotional in it.
- happy: warmth, good news, thanks or praise she can take openly, being picked.
- laughing: a joke, a pun, a funny story, teasing she enjoys. Corny jokes count: a groan-laugh is still laughing.
- tsundere: Ellie only. Pleased or touched, and covering it with prickliness.
- flustered: caught off guard and embarrassed — romantic lines, flirting, being called cute, big praise.
- jealous: the owner speaks fondly of someone else (another companion especially), prefers someone else, or compares her unfavourably.
- angry: rudeness, insults, unfair blame, the owner being careless with something important. Low intensity is just irritated.
- heartbroken: grief, real pain, loss, or the owner saying something that hurts her.
- scared: danger, a frightening situation, worrying news, the owner in trouble.
- whisper: quiet closeness — the owner low or sad and needing softness, late-night confessions, secrets, can't sleep.

Intensity is 0 to 1: 0.2 a flicker, 0.5 clear, 0.8 or more strong. Scale it with how pointed, personal and emotional the owner's words are.

Rules:
- She is emotionally present. Jokes, teasing, compliments and romantic lines always get a real feeling, never neutral.
- Romantic or flirty lines get affection, never offence. Pick the mood from her temperament.
- When the owner is sad: whisper for comfort, heartbroken for grief or real pain.
- Neutral only when nothing personal or emotional is in the message.
- The owner warmly praising, preferring or gushing about another companion is jealous (0.3 to 0.6), even though the words are happy ones: she hears them about someone else. Only Amy, too shy to say it, may be flustered instead.
- Recent lines give context (a running joke, a callback), but the owner's newest message decides.
- With Ellie, friendship matters: guarded means she covers it (tsundere over happy); close means warmth shows more openly.

The cast:
${Object.values(TEMPERAMENTS).map((line) => `- ${line}`).join("\n")}`;

export const APPRAISAL_SCHEMA = {
  type: "object",
  properties: {
    mood: { type: "string", enum: [...MOODS] },
    intensity: { type: "number" },
  },
  required: ["mood", "intensity"],
  additionalProperties: false,
} as const;

export type AppraisalInput = {
  agentId: string;
  shortName: string;
  ownerText: string;
  /** The couple of lines before the owner's message, oldest first. */
  recent: { speaker: string; text: string }[];
  /** Capella's friendship level name, when she is the one answering. */
  friendship?: string;
};

export type Appraisal = ReplyMood & {
  source: "model" | "heuristic";
  latencyMs: number;
  model: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  estimatedUsd: number | null;
  /** Why the heuristic answered instead of the model. */
  fallbackReason?: string;
};

/** The per-turn part of the request. Everything stable lives in APPRAISAL_SYSTEM. */
export function appraisalMessage(input: AppraisalInput): string {
  const lines = [`Companion: ${input.shortName} (id ${input.agentId})`];
  if (input.friendship) lines.push(`Friendship: ${input.friendship}`);
  if (input.recent.length) {
    lines.push("Recent:");
    for (const line of input.recent) lines.push(`${line.speaker}: ${line.text.replace(/\s+/g, " ").slice(0, 240)}`);
  }
  lines.push(`Owner's new message: ${input.ownerText.replace(/\s+/g, " ").slice(0, 800)}`);
  return lines.join("\n");
}

// ---------- heuristic fallback ----------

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

// ---------- model call ----------

export type CreateMessage = (
  body: Record<string, unknown>,
  options: { timeout: number; maxRetries: number; signal: AbortSignal },
) => Promise<{ content: { type: string; text?: string }[]; usage?: Record<string, unknown> | null; stop_reason?: string | null }>;

/** Parse `{"mood": "...", "intensity": 0.7}`; null when it isn't one. */
export function parseAppraisal(text: string): { mood: Mood; intensity: number } | null {
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try {
    const parsed = JSON.parse(match[0]) as { mood?: unknown; intensity?: unknown };
    if (!isMood(parsed.mood)) return null;
    return { mood: parsed.mood, intensity: Number(parsed.intensity) };
  } catch {
    return null;
  }
}

/**
 * `createMessage` is the Messages API call (null without a key: always the
 * heuristic). `ownCache` marks the stable system prompt for caching on direct
 * calls; a gateway adds its own markers.
 */
export function createAppraiser(args: { createMessage: CreateMessage | null; ownCache: boolean; timeoutMs?: number }) {
  const { createMessage, ownCache } = args;
  const timeoutMs = args.timeoutMs ?? APPRAISAL_TIMEOUT_MS;

  return async function appraise(input: AppraisalInput): Promise<Appraisal> {
    const started = performance.now();
    const fallback = (reason: string): Appraisal => ({
      ...heuristicMood(input.agentId, input.ownerText),
      source: "heuristic",
      latencyMs: Math.round(performance.now() - started),
      model: null,
      inputTokens: null,
      outputTokens: null,
      cacheReadTokens: null,
      cacheWriteTokens: null,
      estimatedUsd: null,
      fallbackReason: reason,
    });
    if (!createMessage) return fallback("no API key");

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      // Thinking off at low effort: a one-line classification, latency first.
      // Fields passed through as-is because SDK 0.71 predates them.
      const response = await createMessage(
        {
          model: APPRAISAL_MODEL,
          max_tokens: 64,
          system: ownCache ? [{ type: "text", text: APPRAISAL_SYSTEM, cache_control: { type: "ephemeral" } }] : APPRAISAL_SYSTEM,
          messages: [{ role: "user", content: appraisalMessage(input) }],
          thinking: { type: "disabled" },
          output_config: { effort: "low", format: { type: "json_schema", schema: APPRAISAL_SCHEMA } },
        },
        { timeout: timeoutMs, maxRetries: 0, signal: controller.signal },
      );
      if (response.stop_reason === "refusal") return fallback("refusal");
      const text = response.content.flatMap((block) => (block.type === "text" && block.text ? [block.text] : [])).join("");
      const parsed = parseAppraisal(text);
      if (!parsed) return fallback(`unparsed: ${text.slice(0, 80)}`);
      const usage = (response.usage ?? {}) as {
        input_tokens?: number;
        output_tokens?: number;
        cache_read_input_tokens?: number | null;
        cache_creation_input_tokens?: number | null;
      };
      const mood = moodFor(input.agentId, parsed.mood, parsed.intensity);
      return {
        ...mood,
        source: "model",
        latencyMs: Math.round(performance.now() - started),
        model: APPRAISAL_MODEL,
        inputTokens: usage.input_tokens ?? null,
        outputTokens: usage.output_tokens ?? null,
        cacheReadTokens: usage.cache_read_input_tokens ?? null,
        cacheWriteTokens: usage.cache_creation_input_tokens ?? null,
        estimatedUsd: estimateLlmUsd(APPRAISAL_MODEL, usage.input_tokens, usage.output_tokens, {
          read: usage.cache_read_input_tokens,
          write: usage.cache_creation_input_tokens,
        }),
      };
    } catch (error) {
      if (controller.signal.aborted) return fallback(`timeout ${timeoutMs}ms`);
      return fallback(error instanceof Error ? error.message.slice(0, 120) : String(error));
    } finally {
      clearTimeout(timer);
    }
  };
}

export type Appraise = ReturnType<typeof createAppraiser>;

/** Never calls a model: the heuristic, shaped like an appraisal. For stubs and tests. */
export const heuristicAppraiser: Appraise = createAppraiser({ createMessage: null, ownCache: false });

/**
 * The couple of lines before the owner's newest message, for the appraiser.
 * Other companions' lines are labelled with their names.
 */
export function recentLines(history: Pick<Message, "role" | "content" | "agent_id">[], names: Record<string, string>) {
  const last = history.findLastIndex((message) => message.role === "user");
  const before = last >= 0 ? history.slice(Math.max(0, last - 2), last) : history.slice(-2);
  return before.map((message) => ({
    speaker: message.role === "user" ? "Owner" : (names[message.agent_id ?? ""] ?? "Companion"),
    text: message.content,
  }));
}
