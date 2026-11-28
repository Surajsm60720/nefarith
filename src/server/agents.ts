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

export type AgentRecord = {
  id: AgentId;
  displayName: string;
  shortName: string;
  accent: string;
  vrmFile: string;
  characterPath: string;
  modelTier: AgentModelTier;
  voices: Record<VoiceLocale, VoiceProfile>;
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
    capabilities: ["chat", "route", "done-check", "confirm"],
    summary: "Lead companion for daily chat and routing.",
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
    capabilities: ["review", "care", "multi-process"],
    summary: "Careful review and protective support.",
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
    capabilities: ["execute", "checklist", "finish"],
    summary: "Task execution with a light tsundere edge.",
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
    capabilities: ["deep-work", "multi-step", "high-stakes"],
    summary: "Gentle hard worker for the toughest jobs.",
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
    capabilities: ["fast-pass", "draft", "momentum"],
    summary: "Cheerful fast first pass and momentum.",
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

export function speechCacheKey(messageId: string, profile: VoiceProfile): string {
  return `${messageId}:${profile.voiceId}:${profile.voiceLang}:${profile.speed}`;
}

export function systemPromptFor(agent: AgentRecord, locale: VoiceLocale): string {
  if (locale !== "jp") return agent.note;
  return `${agent.note.trim()}

Voice locale is Japanese. Reply in natural Japanese (日本語). Keep the same personality and emotional range. Keep any trailing summon/hand_back directive lines in English exactly as specified.`;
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

/** Strip a trailing summon/hand_back directive and return the public reply text. */
export function parseHandoffDirective(text: string): {
  cleanText: string;
  action: HandoffAction | null;
} {
  const lines = text.replace(/\s+$/u, "").split("\n");
  if (!lines.length) return { cleanText: text, action: null };
  const last = lines[lines.length - 1]!.trim();
  const summon = last.match(/^summon\s+(nef|yuri|capella|amethyst|sonora)\s+(.+)$/i);
  if (summon) {
    const agentId = summon[1]!.toLowerCase() as AgentId;
    const reason = summon[2]!.trim();
    const cleanText = lines.slice(0, -1).join("\n").trimEnd();
    return { cleanText: cleanText || text, action: { type: "summon", agentId, reason } };
  }
  const handBack = last.match(/^hand_back\s+(.+)$/i);
  if (handBack) {
    const reason = handBack[1]!.trim();
    const cleanText = lines.slice(0, -1).join("\n").trimEnd();
    return { cleanText: cleanText || text, action: { type: "hand_back", reason } };
  }
  return { cleanText: text, action: null };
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
