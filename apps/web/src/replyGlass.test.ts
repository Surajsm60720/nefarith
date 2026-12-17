import { describe, expect, it } from "vitest";
import { clampGlass, GLASS_DEFAULT, glassLook } from "./replyGlass.ts";

describe("reply glass", () => {
  it("reads the Mac's percent strings and clamps to the slider's range", () => {
    expect(clampGlass("60%")).toBe(60);
    expect(clampGlass("15%")).toBe(40);
    expect(clampGlass(130)).toBe(100);
    expect(clampGlass("nonsense")).toBe(GLASS_DEFAULT);
    expect(clampGlass(undefined)).toBe(GLASS_DEFAULT);
  });

  it("goes from clear to solid across the whole range, every step visible", () => {
    const min = glassLook(40);
    const mid = glassLook(60);
    const max = glassLook(100);
    expect(min.alpha).toBeLessThan(0.15);
    expect(max.alpha).toBeGreaterThan(0.9);
    // The default is light, like the iPhone's glass.
    expect(mid.alpha).toBeLessThan(0.3);
    expect(min.blur).toBeLessThan(mid.blur);
    expect(mid.blur).toBeLessThan(max.blur);
    let before = -1;
    for (let p = 40; p <= 100; p += 5) {
      const { alpha } = glassLook(p);
      expect(alpha - before).toBeGreaterThan(0.004);
      before = alpha;
    }
  });

  it("shades the words more over thinner glass", () => {
    expect(glassLook(40).textShadow).toContain("0.65");
    expect(glassLook(60).textShadow).toContain("0.53");
    expect(glassLook(100).textShadow).toContain("0.30");
    expect(glassLook(100).textShadow).toContain("/ 0.00)");
  });
});
