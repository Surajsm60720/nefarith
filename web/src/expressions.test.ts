import { describe, expect, it } from "vitest";
import { expressionForEmotion } from "./expressions.ts";

describe("expressionForEmotion", () => {
  it("maps hub emotions to VRM presets", () => {
    expect(expressionForEmotion("bright")).toBe("happy");
    expect(expressionForEmotion("quiet")).toBe("relaxed");
    expect(expressionForEmotion("concerned")).toBe("sad");
    expect(expressionForEmotion("default")).toBeNull();
    expect(expressionForEmotion("unknown")).toBeNull();
  });
});
