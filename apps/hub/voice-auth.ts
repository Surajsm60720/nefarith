/**
 * What every request to the local voice server carries (services/voice/request_gate.py): the Mac app's
 * per-launch NEF_VOICE_TOKEN, read at call time. Nothing when it isn't set (a voice server started by hand).
 */
export function voiceAuthHeaders(): Record<string, string> {
  const token = process.env.NEF_VOICE_TOKEN?.trim();
  return token ? { "x-nef-voice-token": token } : {};
}
