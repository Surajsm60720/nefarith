import { describe, expect, it } from "vitest";
import type { CastAgent } from "./cast.ts";
import { checkShortName, shortNameKey, shortNameMemory } from "./shortNames.ts";

const cast: CastAgent[] = [
  { id: "nef", displayName: "Nefarith", shortName: "Nef", defaultShortName: "Nef", accent: "#0a5c5c" },
  { id: "yuri", displayName: "Yuri", shortName: "Yuri", defaultShortName: "Yuri", accent: "#5a4a7a" },
  { id: "capella", displayName: "Capella", shortName: "Ellie", defaultShortName: "Ellie", accent: "#8a3a4a" },
  { id: "amethyst", displayName: "Amethyst", shortName: "Bea", defaultShortName: "Amy", accent: "#4a3a8a" },
  { id: "sonora", displayName: "Sonora", shortName: "Sunny", defaultShortName: "Sunny", accent: "#c47820" },
];
const capella = cast[2]!;

describe("what you call them", () => {
  it("saves a name as a name.<id> memory the hub reads", () => {
    expect(shortNameKey("capella")).toBe("name.capella");
    expect(shortNameMemory({ displayName: "Capella" }, "Elle")).toBe("Calls Capella “Elle”");
  });

  it("takes a word or three, and her default when emptied", () => {
    expect(checkShortName(capella, "  Elle ", cast)).toEqual({ ok: true, name: "Elle" });
    expect(checkShortName(capella, "big   sis", cast)).toEqual({ ok: true, name: "big sis" });
    expect(checkShortName(capella, "ソラ", cast)).toEqual({ ok: true, name: "ソラ" });
    expect(checkShortName(capella, "", cast)).toEqual({ ok: true, name: "Ellie" });
    const shape = { ok: false, why: "Use a short name: up to three words, letters first." };
    expect(checkShortName(capella, "Elle!", cast)).toEqual(shape);
    expect(checkShortName(capella, "E", cast)).toEqual(shape);
    expect(checkShortName(capella, "x".repeat(25), cast)).toEqual(shape);
    expect(checkShortName(capella, "one two three four", cast)).toEqual(shape);
  });

  it("refuses a name someone else goes by, in any case or accent", () => {
    expect(checkShortName(capella, "amy", cast)).toEqual({ ok: false, why: "Amethyst already goes by Amy." });
    expect(checkShortName(capella, "BEA", cast)).toEqual({ ok: false, why: "Amethyst already goes by Bea." });
    expect(checkShortName(capella, "Sonóra", cast)).toEqual({ ok: false, why: "Sonora already goes by Sonora." });
    expect(checkShortName(capella, "Sonny", cast)).toEqual({ ok: false, why: "Sonora already goes by Sonny." });
  });

  it("refuses words that would be heard as part of a sentence", () => {
    expect(checkShortName(capella, "Will", cast)).toEqual({ ok: false, why: "“Will” would be heard as part of a sentence. Pick another." });
    expect(checkShortName(capella, "hey", cast).ok).toBe(false);
    expect(checkShortName(capella, "Oh hey", cast).ok).toBe(false);
  });
});
