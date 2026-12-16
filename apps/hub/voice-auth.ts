import { readFileSync } from "node:fs";

/** Where the voice server keeps its token for a hub started without it (index.ts sets it; tests leave it unset). */
let tokenFile: string | null = null;

/** Reads the voice server's own copy of its token (services/voice/request_gate.py `publish_token`) when NEF_VOICE_TOKEN is unset. */
export function useVoiceTokenFile(path: string | null): void {
  tokenFile = path;
}

/**
 * What every request to the local voice server carries (services/voice/request_gate.py): the Mac app's
 * per-launch NEF_VOICE_TOKEN, read at call time; else the token the running voice server wrote to
 * data/voice-token (a hub from `npm run dev` beside a voice server the Mac app started, in either order).
 * Nothing when neither is there (a voice server started by hand asks for none).
 */
export function voiceAuthHeaders(): Record<string, string> {
  const token = process.env.NEF_VOICE_TOKEN?.trim() || fileToken();
  return token ? { "x-nef-voice-token": token } : {};
}

function fileToken(): string | null {
  if (!tokenFile) return null;
  try {
    return readFileSync(tokenFile, "utf8").trim() || null;
  } catch {
    return null;
  }
}
