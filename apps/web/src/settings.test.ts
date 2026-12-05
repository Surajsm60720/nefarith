import { describe, expect, it } from "vitest";
import { VOICE_SETS, chatLabel, packFor, referencesLine, sourceNote, voiceFileLine, type VoiceFile } from "./settings.ts";

describe("shared settings on the page", () => {
  it("names the voice sets the way the Mac app does, with the hub's engine ids", () => {
    expect(VOICE_SETS.map((set) => [set.id, set.title])).toEqual([
      ["qwen", "Expressive"],
      ["kokoro", "Light"],
    ]);
  });

  it("says where a value came from", () => {
    expect(sourceNote("owner")).toBe("Your choice.");
    expect(sourceNote("env")).toMatch(/\.env/);
    expect(sourceNote("default")).toMatch(/default/);
  });
  it("names the chat backend plainly", () => {
    expect(chatLabel({ provider: "anthropic" })).toBe("Claude (Anthropic)");
    expect(chatLabel({ provider: "ollama", model: "qwen3:8b" })).toBe("Ollama, on the hub's Mac · qwen3:8b");
    expect(chatLabel({ provider: "mystery" })).toBe("mystery");
  });
});

describe("voice files on the hub's machine", () => {
  const file = (over: Partial<VoiceFile>): VoiceFile => ({
    key: "k", kind: "model", title: "T", state: "installed", reason: null, bytesDone: 0, bytesTotal: 1_711_326_079, packs: ["expressive"], check: null, ...over,
  });

  it("says each file's state the way the Mac app does", () => {
    expect(voiceFileLine(file({ check: { ok: true } }))).toEqual({ text: "Installed and checked · 1.7 GB", ok: true });
    expect(voiceFileLine(file({}))).toEqual({ text: "Installed · 1.7 GB", ok: true });
    expect(voiceFileLine(file({ check: { ok: false, reason: "Didn't load" } })).ok).toBe(false);
    expect(voiceFileLine(file({ state: "partial", bytesDone: 28_200_000 })).text).toBe("Partly downloaded · 28 MB of 1.7 GB");
    expect(voiceFileLine(file({ state: "missing", bytesTotal: 355_322_783 })).text).toBe("Not downloaded · 355 MB");
    expect(voiceFileLine(file({ state: "different", reason: "Needs 0d6bb6f." })).text).toBe("Different version. Needs 0d6bb6f.");
  });

  it("maps the voice set to the download pack", () => {
    expect(packFor("qwen")).toBe("expressive");
    expect(packFor("kokoro")).toBe("light");
    expect(packFor(undefined)).toBe("expressive");
  });

  it("warns plainly when a saved voice is missing", () => {
    expect(referencesLine({ present: 5, expected: 5, missing: [] })).toMatch(/5 of 5/);
    expect(referencesLine({ present: 4, expected: 5, missing: ["capella"] })).toBe(
      "No saved voice for Ellie. The first time she speaks, a new voice is designed, and she'll sound different.",
    );
    expect(referencesLine({ present: 3, expected: 5, missing: ["yuri", "sonora"] })).toMatch(/Yuri and Sunny.*they'll sound different/);
  });
});
