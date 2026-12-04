import { describe, expect, it } from "vitest";
import { VOICE_SETS, sourceNote } from "./settings.ts";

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
});
