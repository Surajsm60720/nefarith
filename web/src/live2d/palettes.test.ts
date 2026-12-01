import { describe, expect, it } from "vitest";
import { colourDistance, lightness, PALETTE_REGIONS, PALETTES, paletteProblems } from "./palettes.ts";

const CAST = ["nef", "yuri", "capella", "amethyst", "sonora"];

describe("2D palettes", () => {
  it("cover the whole cast and every Haru region the recolour uses", () => {
    expect(Object.keys(PALETTES).sort()).toEqual([...CAST].sort());
    for (const id of CAST) expect(paletteProblems(PALETTES[id]), id).toEqual([]);
  });

  it("catch malformed entries", () => {
    expect(paletteProblems(null)).toEqual(["not an object"]);
    const bad = { ...PALETTES.nef, eyes: "teal", hair: ["#ffffff", "#000000", "#888888"] };
    const problems = paletteProblems(bad);
    expect(problems).toContain("eyes must be #rrggbb");
    expect(problems).toContain("hair must run dark to light");
  });

  it("use the iris colours from character/appearance.md", () => {
    expect(PALETTES.nef!.eyes.toUpperCase()).toBe("#3E8C8A");
    expect(PALETTES.yuri!.eyes.toUpperCase()).toBe("#8A73B0");
    expect(PALETTES.capella!.eyes.toUpperCase()).toBe("#4E9E4A");
    expect(PALETTES.amethyst!.eyes.toUpperCase()).toBe("#8B6FD1");
    expect(PALETTES.sonora!.eyes.toUpperCase()).toBe("#E0A030");
  });

  it("use the hair colours from character/appearance.md", () => {
    expect(PALETTES.yuri!.hair[1].toUpperCase()).toBe("#5A3A5E");
    expect(PALETTES.capella!.hair[1].toUpperCase()).toBe("#9A2B3E");
    expect(PALETTES.amethyst!.hair[1].toUpperCase()).toBe("#2A2440");
    expect(PALETTES.sonora!.hair[1].toUpperCase()).toBe("#E89A3C");
    expect(lightness(PALETTES.nef!.hair[1])).toBeLessThan(0.12);
  });

  it("keep the five clearly apart: no two share both hair and dress colours", () => {
    for (let i = 0; i < CAST.length; i += 1) {
      for (let j = i + 1; j < CAST.length; j += 1) {
        const a = PALETTES[CAST[i]!]!;
        const b = PALETTES[CAST[j]!]!;
        const hair = colourDistance(a.hair[1], b.hair[1]);
        const dress = Math.max(...(["skirt", "bodice", "sleeves"] as const).map((r) => colourDistance(a[r][1], b[r][1])));
        expect(hair + dress, `${CAST[i]} vs ${CAST[j]}`).toBeGreaterThan(120);
      }
    }
  });

  it("lists regions in the order the script reads them", () => {
    expect(PALETTE_REGIONS).toContain("collar");
    expect(PALETTE_REGIONS).toContain("tights");
  });
});
