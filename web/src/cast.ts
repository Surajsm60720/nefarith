export type CastAgentId = "nef" | "yuri" | "capella" | "amethyst" | "sonora";

export type CastVoiceProfile = {
  voiceId: string;
  voiceLang: string;
  speed: number;
};

export type CastAgent = {
  id: CastAgentId;
  displayName: string;
  shortName: string;
  file: string;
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
    { id: "nef", displayName: "Nefarith", shortName: "Nef", file: "nef.vrm", accent: "#0a5c5c" },
    { id: "yuri", displayName: "Yuri", shortName: "Yuri", file: "yuri.vrm", accent: "#5a4a7a" },
    { id: "capella", displayName: "Capella", shortName: "Ellie", file: "capella.vrm", accent: "#8a3a4a" },
    { id: "amethyst", displayName: "Amethyst", shortName: "Amy", file: "amethyst.vrm", accent: "#4a3a8a" },
    { id: "sonora", displayName: "Sonora", shortName: "Sunny", file: "sonora.vrm", accent: "#c47820" },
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
    // Fall through to the VRM manifest / local fallback.
  }

  try {
    const res = await fetch("/vrm/manifest.json", { cache: "no-store" });
    if (!res.ok) return FALLBACK;
    const body = (await res.json()) as CastManifest;
    if (!body || !Array.isArray(body.agents) || body.agents.length === 0) return FALLBACK;
    return body;
  } catch {
    return FALLBACK;
  }
}

export function agentById(manifest: CastManifest, id: CastAgentId): CastAgent {
  return manifest.agents.find((agent) => agent.id === id) ?? FALLBACK.agents[0]!;
}

export function shortNameFor(manifest: CastManifest | null, id: string | null | undefined): string {
  if (!id || !isCastAgentId(id) || !manifest) return "Nef";
  return agentById(manifest, id).shortName;
}

export function vrmUrl(agent: CastAgent): string {
  return `/vrm/${encodeURIComponent(agent.file)}`;
}
