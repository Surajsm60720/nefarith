/**
 * Each companion's 2D colours (palettes.json, also read by
 * scripts/live2d_recolor.py), typed and checkable. Haru's mesh is shared and
 * fixed, so a companion's design is carried by which Haru regions take her
 * main and accent colours.
 */

import table from "./palettes.json";

export const PALETTE_REGIONS = ["hair", "skirt", "bodice", "bands", "collar", "sleeves", "cuffs", "ribbon", "tights"] as const;
export type PaletteRegion = (typeof PALETTE_REGIONS)[number];

/** [shadow, mid, highlight] laid over Haru's shading. */
export type Ramp = readonly [string, string, string];

export type Palette = { design: string; eyes: string } & Record<PaletteRegion, Ramp>;

export const PALETTES: Readonly<Record<string, Palette>> = Object.fromEntries(
  Object.entries(table).filter(([id]) => !id.startsWith("$")),
) as unknown as Record<string, Palette>;

const HEX = /^#[0-9a-f]{6}$/i;

/** Problems with a palette entry (empty when it's usable by the recolour script). */
export function paletteProblems(palette: unknown): string[] {
  const p = palette as Partial<Record<string, unknown>> | null;
  if (!p || typeof p !== "object") return ["not an object"];
  const problems: string[] = [];
  if (typeof p.eyes !== "string" || !HEX.test(p.eyes)) problems.push("eyes must be #rrggbb");
  for (const region of PALETTE_REGIONS) {
    const ramp = p[region];
    if (!Array.isArray(ramp) || ramp.length !== 3 || !ramp.every((c) => typeof c === "string" && HEX.test(c))) {
      problems.push(`${region} must be three #rrggbb colours`);
    } else if (lightness(ramp[0]) > lightness(ramp[1]) || lightness(ramp[1]) > lightness(ramp[2])) {
      problems.push(`${region} must run dark to light`);
    }
  }
  return problems;
}

export function rgb(hex: string): [number, number, number] {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** Perceived lightness 0..1 (Rec. 601 luma, as the recolour script uses). */
export function lightness(hex: string): number {
  const [r, g, b] = rgb(hex);
  return (r * 0.299 + g * 0.587 + b * 0.114) / 255;
}

/** Straight RGB distance 0..~441, enough to tell "clearly different" from "same family". */
export function colourDistance(a: string, b: string): number {
  const [r1, g1, b1] = rgb(a);
  const [r2, g2, b2] = rgb(b);
  return Math.hypot(r1 - r2, g1 - g2, b1 - b2);
}
