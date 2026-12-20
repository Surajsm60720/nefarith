import { describe, expect, it } from "vitest";
import { parseVoiceStatusEvent, voiceStatusLine } from "./voiceStatus.ts";

describe("voice status on stage", () => {
  it("reads the hub's voice_status event", () => {
    expect(parseVoiceStatusEvent('{"state":"down","since":"2026-12-20T10:00:00Z"}')).toBe("down");
    expect(parseVoiceStatusEvent('{"state":"up"}')).toBe("up");
    expect(parseVoiceStatusEvent('{"state":"sideways"}')).toBeNull();
    expect(parseVoiceStatusEvent("not json")).toBeNull();
  });

  it("says she's gone quiet, and that she's back only after it was down", () => {
    expect(voiceStatusLine("down", false)).toMatch(/voice dropped out/);
    expect(voiceStatusLine("up", true)).toBe("There, my voice is back.");
    expect(voiceStatusLine("up", false)).toBeNull();
  });
});
