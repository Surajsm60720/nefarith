import { describe, expect, it } from "vitest";
import { moodForEmotion } from "./expressions.ts";

describe("moodForEmotion", () => {
  it("reads old sentence emotions as moods", () => {
    expect(moodForEmotion("bright").mood).toBe("happy");
    expect(moodForEmotion("quiet").mood).toBe("whisper");
    expect(moodForEmotion("concerned").mood).toBe("heartbroken");
    expect(moodForEmotion("default")).toEqual({ mood: "neutral", intensity: 0 });
    expect(moodForEmotion("unknown").mood).toBe("neutral");
    expect(moodForEmotion(null).mood).toBe("neutral");
  });

  it("keeps a concerned line from crying", () => {
    // Tears start welling around 0.25 of recipe tears × intensity.
    expect(moodForEmotion("concerned").intensity).toBeLessThan(0.35);
  });
});
