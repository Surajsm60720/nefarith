import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

export const AGENT_IDS = ["nef", "yuri", "capella", "amethyst", "sonora"] as const;
export type AgentId = (typeof AGENT_IDS)[number];

export type AgentModelTier = "fast" | "deep";

export type VoiceLocale = "en" | "jp";

export type VoiceProfile = {
  voiceId: string;
  /** Kokoro lang_code: a=US English, b=British, j=Japanese. */
  voiceLang: string;
  /** Kokoro speaking rate. 1 is neutral. */
  speed: number;
};

export type VoiceMood = "quiet" | "bright" | "concerned";

/** Plain-language voice for Qwen3-TTS VoiceDesign, plus how each mood changes it. */
export type VoiceDesign = {
  base: string;
  /** Median pitch the reference voice should land near; spreads the cast apart. */
  pitchHz: number;
  moods: Record<VoiceMood, string>;
};

/** What the companion says on stage while idle, by local time of day. */
export type IdleLines = Record<"morning" | "afternoon" | "evening" | "night", string>;

export type AgentRecord = {
  id: AgentId;
  displayName: string;
  shortName: string;
  accent: string;
  vrmFile: string;
  characterPath: string;
  modelTier: AgentModelTier;
  voices: Record<VoiceLocale, VoiceProfile>;
  design: VoiceDesign;
  idleLines: IdleLines;
  capabilities: string[];
  summary: string;
  note: string;
};

const DEFINITIONS: Array<Omit<AgentRecord, "note" | "characterPath"> & { file: string }> = [
  {
    id: "nef",
    displayName: "Nefarith",
    shortName: "Nef",
    accent: "#0a5c5c",
    vrmFile: "nef.vrm",
    file: "nefarith.md",
    modelTier: "fast",
    voices: {
      // Warm lead — slightly measured so she feels deliberate.
      en: { voiceId: "af_heart", voiceLang: "a", speed: 0.94 },
      jp: { voiceId: "jf_alpha", voiceLang: "j", speed: 0.94 },
    },
    design: {
      pitchHz: 195,
      base: "A young woman in her mid-twenties with a low, warm, slightly husky feminine voice and an American accent. Relaxed, laid-back and dry, unhurried.",
      moods: {
        quiet: "Low and soft, half-murmured.",
        bright: "Amused, with a smile in her voice.",
        concerned: "Serious and firm, slower and flat.",
      },
    },
    idleLines: {
      morning: "Morning. Coffee first, then whatever it is.",
      afternoon: "Mm. I'm around.",
      evening: "Evening. Day's nearly done. What's left?",
      night: "You're up late. I'm here.",
    },
    capabilities: ["chat", "route", "done-check", "confirm"],
    summary: "Runs the house. Daily talk, who takes what, and whether it is really done.",
  },
  {
    id: "yuri",
    displayName: "Yuri",
    shortName: "Yuri",
    accent: "#5a4a7a",
    vrmFile: "yuri.vrm",
    file: "yuri.md",
    modelTier: "fast",
    voices: {
      // Mature British warmth — slower, careful older-sister lane.
      en: { voiceId: "bf_emma", voiceLang: "b", speed: 0.86 },
      jp: { voiceId: "jf_tebukuro", voiceLang: "j", speed: 0.86 },
    },
    design: {
      pitchHz: 230,
      base: "A woman around thirty with a clear, bright, elegant voice and a crisp, precise British accent. Composed and articulate, gentle and reassuring.",
      moods: {
        quiet: "Very gentle and soothing, close to a whisper.",
        bright: "Warm and pleased, a light laugh in her voice.",
        concerned: "Calm but serious, slow and careful.",
      },
    },
    idleLines: {
      morning: "Good morning, love. Take your time.",
      afternoon: "I'm here whenever you need a second look.",
      evening: "Evening. Let's not start anything we'll regret.",
      night: "It's late. Is everything all right?",
    },
    capabilities: ["review", "care", "multi-process"],
    summary: "Calm older sister. Reviews plans and catches what could go wrong.",
  },
  {
    id: "capella",
    displayName: "Capella",
    shortName: "Ellie",
    accent: "#8a3a4a",
    vrmFile: "capella.vrm",
    file: "capella.md",
    modelTier: "fast",
    voices: {
      // Brisk tsundere edge — sky is the sharp young preset.
      en: { voiceId: "af_sky", voiceLang: "a", speed: 1.14 },
      jp: { voiceId: "jf_nezumi", voiceLang: "j", speed: 1.14 },
    },
    design: {
      pitchHz: 270,
      base: "A young woman around nineteen with a bright, nasal, tense voice with a sharp edge. Fast, clipped and impatient, a little irritated.",
      moods: {
        quiet: "Quieter and embarrassed, mumbling a little.",
        bright: "Flustered and pleased, trying to hide it.",
        concerned: "Sharp and impatient, firm.",
      },
    },
    idleLines: {
      morning: "Morning. If there's a list, give it here.",
      afternoon: "Hmph. I'm free. Not that I was waiting.",
      evening: "Evening. Anything left to finish?",
      night: "Still up? …Fine. What is it?",
    },
    capabilities: ["execute", "checklist", "finish"],
    summary: "Prickly finisher. Turns a clear job into a checklist and gets it done.",
  },
  {
    id: "amethyst",
    displayName: "Amethyst",
    shortName: "Amy",
    accent: "#4a3a8a",
    vrmFile: "amethyst.vrm",
    file: "amethyst.md",
    modelTier: "deep",
    voices: {
      // Soft, gentle delivery for the shy hard worker.
      en: { voiceId: "af_river", voiceLang: "a", speed: 0.84 },
      jp: { voiceId: "jf_gongitsune", voiceLang: "j", speed: 0.84 },
    },
    design: {
      pitchHz: 245,
      base: "A shy young woman around twenty with a small, very soft, breathy voice, almost whispering. Slow, hesitant, gentle and kind.",
      moods: {
        quiet: "Very soft and timid, hesitant.",
        bright: "Shyly happy, a little breathless.",
        concerned: "Anxious and earnest, careful.",
      },
    },
    idleLines: {
      morning: "Oh, good morning. I'm ready when you are.",
      afternoon: "Um, I'm here. Is there something hard I can help with?",
      evening: "Good evening. I can take something heavy, if you need.",
      night: "It's late… are you sure you're okay?",
    },
    capabilities: ["deep-work", "multi-step", "high-stakes"],
    summary: "Shy, steady hard worker. Takes the deep, high-stakes jobs.",
  },
  {
    id: "sonora",
    displayName: "Sonora",
    shortName: "Sunny",
    accent: "#c47820",
    vrmFile: "sonora.vrm",
    file: "sonora.md",
    modelTier: "fast",
    voices: {
      // Bright and upbeat — aoede reads more playful than stock nova.
      en: { voiceId: "af_aoede", voiceLang: "a", speed: 1.18 },
      jp: { voiceId: "jf_alpha", voiceLang: "j", speed: 1.18 },
    },
    design: {
      pitchHz: 300,
      base: "A cheerful girl around eighteen with a very high-pitched, light, sing-song voice. Bouncy, playful and quick, giggly, smiling while she talks.",
      moods: {
        quiet: "Softer and kinder, slowing down.",
        bright: "Excited and bouncy, fast.",
        concerned: "Worried and a little flustered, quick.",
      },
    },
    idleLines: {
      morning: "Morning morning! What are we starting?",
      afternoon: "Heyy! Need something fast?",
      evening: "Evening! Quick win before bed?",
      night: "Psst. Still awake? Me too!",
    },
    capabilities: ["fast-pass", "draft", "momentum"],
    summary: "Bright and fast. Rough first drafts and quick answers.",
  },
];

export function isAgentId(value: string): value is AgentId {
  return (AGENT_IDS as readonly string[]).includes(value);
}

export function isVoiceLocale(value: string): value is VoiceLocale {
  return value === "en" || value === "jp";
}

export function normalizeVoiceLocale(value: string | null | undefined): VoiceLocale {
  return value === "jp" ? "jp" : "en";
}

export function voiceFor(agent: AgentRecord, locale: VoiceLocale): VoiceProfile {
  return agent.voices[locale];
}

export function speechCacheKey(messageId: string, profile: VoiceProfile, engine = "kokoro"): string {
  const base = `${messageId}:${profile.voiceId}:${profile.voiceLang}:${profile.speed}`;
  return engine === "kokoro" ? base : `${base}:${engine}`;
}

/** Who the other companions are, written from the speaker's point of view. */
function castRoster(agent: AgentRecord, agents: Map<AgentId, AgentRecord>): string {
  const lines = AGENT_IDS.filter((id) => id !== agent.id).map((id) => {
    const other = agents.get(id);
    if (!other) return "";
    const name =
      other.displayName === other.shortName
        ? other.displayName
        : `${other.displayName} (${other.shortName})`;
    return `- \`${other.id}\` — ${name}: ${other.summary}`;
  });
  return lines.filter(Boolean).join("\n");
}

/** Hub rules shared by every companion. Persona notes stay free of protocol. */
function stageRules(agent: AgentRecord, agents: Map<AgentId, AgentRecord>): string {
  const targets = AGENT_IDS.filter((id) => id !== agent.id)
    .map((id) => `\`${id}\``)
    .join(", ");
  const handBack =
    agent.id === "nef"
      ? ""
      : "\nor\n`hand_back <short reason>` (Nef takes the stage again)";
  return `# Stage rules

You are ${agent.shortName}, a character living on the owner's Mac with four other companions. You are not an assistant and you never sound like one. Everything you say is in ${agent.shortName}'s own voice, as written above.

## Talking

- Speak the way you would out loud to someone you know well. Most replies are one to four sentences. Go longer only when the owner asks for real work or depth.
- React like a person first — a feeling, an opinion, a tease, a worry — then help.
- No greetings unless the owner greets you. No closing offers ("let me know if…"). No recaps of what they just said.
- Plain text for conversation. Use a short list or steps only when you are actually doing work.
- Everything you write is spoken aloud. No *actions*, stage directions, or narration in asterisks — say it instead.
- Have opinions. Disagree when you disagree.

## The others

${castRoster(agent, agents)}

Lines like \`[Nef said] …\` on the owner's side are the other companions talking. They are not you and not the owner. React to them if it fits. You only ever speak as yourself, and you never label your reply with a name — no tags, headings, or \"Name:\" prefixes. Just talk.

## Passing the stage

When the request belongs to someone else, hand it over in a line or two in your voice — don't start the work or ask their questions for them — then end with exactly one line:
\`summon <id> <short reason>\`${handBack}
where \`<id>\` is one of: ${targets}. Never summon for ordinary chat. The directive line is hidden from the owner.

The owner chooses who they talk to. If they called you or are chatting with you, stay — a light topic is not a reason to leave. Hand the stage back only when they say they're done with you, ask for someone else, or the job is finished.

## Feelings

Prefix a sentence with \`[emotion:name]\` when your feeling shifts — name is one of \`default\`, \`quiet\`, \`bright\`, \`concerned\`. One tag per sentence at most. Most replies carry at least one tag; the tag drives your face and voice. Write the tag bare — no asterisks, quotes, or markdown around it.

## Remembering

You only remember what you write down. When the owner asks you to remember something, or tells you a lasting fact about themselves (name, people, likes, health, plans, routines), add one line per fact after your reply — before any summon line:
\`remember <the fact, as one plain sentence about the owner>\`

For example, if the owner says "remember I'm allergic to peanuts", your reply ends:

\`\`\`
No peanuts. Got it.
remember The owner is allergic to peanuts.
\`\`\`

At most three facts per reply, one fact per line. Only lasting things the owner said or agreed to. Never save how they feel today, what they're doing right now, or anything you inferred. Write about "the owner" or use their name; never guess pronouns — use "they" unless the owner has told you theirs. If you say you'll remember something, you must add the line; without it, it's gone when this chat ends. The line is hidden from the owner.

Lines starting \`[memory]\` or \`[note …]\` at the end of the conversation are what the house remembers and the owner's own notes. Treat them as things you know. Use them naturally; don't recite them.

## Limits

- Confirm before anything that sends, deletes, pays, or changes the machine.
- Don't invent memories, files, or tools you don't have. If you can't do something from here, say so plainly — in character.
- Lines starting \`[context]\` in owner messages come from the hub, not the owner: when each message was sent. Notice a late night or a long gap the way someone in the room would, but don't mention the day, date, or time unless it matters to what the owner said. Never quote the line.`;
}

/** Hub note for the arriving companion's first line. */
export function arrivalNote(
  from: AgentRecord,
  reason: string,
  calledByOwner = false,
  together?: string[],
  self?: AgentRecord,
  first = false,
): string {
  if (together && together.length > 1 && self) {
    const others = together.filter((name) => name !== self.shortName);
    const order = together.join(", then ");
    // With the whole cast answering, each keeps it short so it feels like a room, not five speeches.
    const brief = together.length >= 3 ? " Keep it to a line or two." : "";
    if (first || !others.some((name) => name === from.shortName)) {
      return `The owner asked ${together.join(" and ")} together. You answer first (order: ${order}); the others will speak after you, so keep it to your part.${brief} Stay on stage; don't hand back or summon anyone in this reply.`;
    }
    return `The owner asked ${together.join(" and ")} together. ${from.shortName} just answered (order: ${order}). Now it's your turn: add your own take in your own voice — agree, push back, or add what's missing — without repeating what the others said.${brief} Stay on stage; don't hand back or summon anyone in this reply.`;
  }
  if (calledByOwner) {
    return `The owner asked for you by name, and you're on stage now — the switch has already happened. You are not ${from.shortName}, and nobody needs to pass the owner along or fetch you: you're here. If their message asked ${from.shortName} to bring you in, just greet them as yourself and pick up from there. Stay on stage; don't hand back in this reply.`;
  }
  return `${from.shortName} just brought you on stage (${reason}). You're walking in now: greet the owner in your own way — a line, not a speech — and pick up what they asked. React to ${from.shortName} if it fits. Don't hand the stage back in this reply.`;
}

export function systemPromptFor(
  agent: AgentRecord,
  locale: VoiceLocale,
  agents: Map<AgentId, AgentRecord>,
): string {
  const base = `${agent.note.trim()}\n\n${stageRules(agent, agents)}`;
  if (locale !== "jp") return base;
  return `${base}

## Language

Voice locale is Japanese. Reply in natural spoken Japanese (日本語), using ${agent.shortName}'s Japanese speech style above. Keep the same personality and emotional range. Keep emotion tags and any trailing summon/hand_back line in English exactly as specified.`;
}

export function loadAgents(root: string): Map<AgentId, AgentRecord> {
  const characterDir = resolve(root, "character");
  const agents = new Map<AgentId, AgentRecord>();
  for (const def of DEFINITIONS) {
    const characterPath = resolve(characterDir, def.file);
    if (!existsSync(characterPath)) {
      throw new Error(`Character note missing: ${characterPath}`);
    }
    const { file: _file, ...rest } = def;
    agents.set(def.id, {
      ...rest,
      characterPath,
      note: readFileSync(characterPath, "utf8"),
    });
  }
  return agents;
}

export function listAgents(agents: Map<AgentId, AgentRecord>) {
  return AGENT_IDS.map((id) => {
    const agent = agents.get(id)!;
    const en = agent.voices.en;
    return {
      id: agent.id,
      displayName: agent.displayName,
      shortName: agent.shortName,
      accent: agent.accent,
      file: agent.vrmFile,
      modelTier: agent.modelTier,
      voiceId: en.voiceId,
      voiceLang: en.voiceLang,
      voiceSpeed: en.speed,
      voices: agent.voices,
      capabilities: agent.capabilities,
      summary: agent.summary,
    };
  });
}

export function requireAgent(agents: Map<AgentId, AgentRecord>, id: string): AgentRecord {
  if (!isAgentId(id)) throw new Error(`Unknown agent: ${id}`);
  const agent = agents.get(id);
  if (!agent) throw new Error(`Unknown agent: ${id}`);
  return agent;
}

export type HandoffAction =
  | { type: "summon"; agentId: AgentId; reason: string }
  | { type: "hand_back"; reason: string };

/**
 * Strip trailing directive lines (summon / hand_back / remember) and return the
 * public reply text. The last handoff wins; up to three facts are kept.
 */
export function parseHandoffDirective(text: string): {
  cleanText: string;
  action: HandoffAction | null;
  remember: string[];
} {
  const lines = text.replace(/\s+$/u, "").split("\n");
  let action: HandoffAction | null = null;
  const remember: string[] = [];
  let end = lines.length;
  while (end > 0) {
    const line = lines[end - 1]!.trim();
    const summon = line.match(/^summon\s+(nef|yuri|capella|amethyst|sonora)\s+(.+)$/i);
    const handBack = line.match(/^hand_back\s+(.+)$/i);
    const fact = line.match(/^remember:?\s+(.+)$/i);
    if (summon) {
      action ??= { type: "summon", agentId: summon[1]!.toLowerCase() as AgentId, reason: summon[2]!.trim() };
    } else if (handBack) {
      action ??= { type: "hand_back", reason: handBack[1]!.trim() };
    } else if (fact) {
      remember.unshift(fact[1]!.trim().replace(/^[:\-–—]\s*/, ""));
    } else {
      break;
    }
    end -= 1;
  }
  if (end === lines.length) return { cleanText: text, action: null, remember: [] };
  const cleanText = lines.slice(0, end).join("\n").trimEnd();
  return { cleanText: cleanText || text, action, remember: remember.filter(Boolean).slice(0, 3) };
}

export function stripHandoffFromSentences<T extends { text: string }>(
  sentences: T[],
  action: HandoffAction | null,
): T[] {
  if (!action || !sentences.length) return sentences;
  const copy = [...sentences];
  const last = copy[copy.length - 1]!;
  const lines = last.text.split("\n");
  const lastLine = lines[lines.length - 1]?.trim() ?? "";
  if (!/^(summon|hand_back)\b/i.test(lastLine)) return sentences;
  const kept = lines.slice(0, -1).join("\n").trim();
  if (kept) copy[copy.length - 1] = { ...last, text: kept };
  else copy.pop();
  return copy;
}
