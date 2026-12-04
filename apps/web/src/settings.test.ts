import { describe, expect, it } from "vitest";
import { VOICE_SETS, chatLabel, sourceNote } from "./settings.ts";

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
