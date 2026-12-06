export type CastAgentId = "nef" | "yuri" | "capella" | "amethyst" | "sonora";

export type CastVoiceProfile = {
  voiceId: string;
  voiceLang: string;
  speed: number;
};

export type CastAgent = {
  id: CastAgentId;
  /** Her full name, what the page shows: "Capella". */
  displayName: string;
  /** What the owner calls her for short: their own name for her, or the default. */
  shortName: string;
  /** The short name she has until the owner picks one ("Ellie"). */
  defaultShortName?: string;
  accent: string;
  voiceId?: string;
  voiceLang?: string;
  voiceSpeed?: number;
  voices?: {
    en: CastVoiceProfile;
    jp: CastVoiceProfile;
  };
  summary?: string;
};

export type CastManifest = {
  version: number;
  agents: CastAgent[];
};

const FALLBACK: CastManifest = {
  version: 1,
  agents: [
    { id: "nef", displayName: "Nefarith", shortName: "Nef", defaultShortName: "Nef", accent: "#0a5c5c" },
    { id: "yuri", displayName: "Yuri", shortName: "Yuri", defaultShortName: "Yuri", accent: "#5a4a7a" },
    { id: "capella", displayName: "Capella", shortName: "Ellie", defaultShortName: "Ellie", accent: "#8a3a4a" },
    { id: "amethyst", displayName: "Amethyst", shortName: "Amy", defaultShortName: "Amy", accent: "#4a3a8a" },
    { id: "sonora", displayName: "Sonora", shortName: "Sunny", defaultShortName: "Sunny", accent: "#c47820" },
  ],
};

export function isCastAgentId(value: string): value is CastAgentId {
  return FALLBACK.agents.some((agent) => agent.id === value);
}

export async function loadCastManifest(): Promise<CastManifest> {
  try {
    const res = await fetch("/api/agents", { cache: "no-store" });
    if (res.ok) {
      const body = (await res.json()) as { agents?: CastAgent[] };
      if (Array.isArray(body.agents) && body.agents.length) {
        return { version: 1, agents: body.agents };
      }
    }
  } catch {
    // The hub is unreachable: fall back to the built-in cast.
  }
  return FALLBACK;
}

export function agentById(manifest: CastManifest, id: CastAgentId): CastAgent {
  return manifest.agents.find((agent) => agent.id === id) ?? FALLBACK.agents[0]!;
}

export function shortNameFor(manifest: CastManifest | null, id: string | null | undefined): string {
  if (!id || !isCastAgentId(id) || !manifest) return "Nef";
  return agentById(manifest, id).shortName;
}

/** Her full name for labels: "Capella". */
export function displayNameFor(manifest: CastManifest | null, id: string | null | undefined): string {
  if (!id || !isCastAgentId(id) || !manifest) return "Nefarith";
  return agentById(manifest, id).displayName;
}
