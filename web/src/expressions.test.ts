import { describe, expect, it } from "vitest";
import { expressionForEmotion, mouthWeight } from "./expressions.ts";

describe("expressionForEmotion", () => {
  it("maps hub emotions to VRM presets", () => {
    expect(expressionForEmotion("bright")).toBe("happy");
    expect(expressionForEmotion("quiet")).toBe("relaxed");
    expect(expressionForEmotion("concerned")).toBe("sad");
    expect(expressionForEmotion("default")).toBeNull();
    expect(expressionForEmotion("unknown")).toBeNull();
  });
});

describe("mouthWeight", () => {
  it("clamps speak amplitude into a mouth open weight", () => {
    expect(mouthWeight(0)).toBe(0);
    expect(mouthWeight(-1)).toBe(0);
    expect(mouthWeight(0.4)).toBeCloseTo(0.54);
    expect(mouthWeight(1)).toBe(1);
  });
});
