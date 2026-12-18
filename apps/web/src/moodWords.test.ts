import { describe, expect, it } from "vitest";
import { chatTheme, moodBubble, moodFamily, moodRuns, moodRunsLabel, moodTurns } from "./moodWords.ts";

describe("mood words in a chat", () => {
  it("puts a word above her line when her mood word changes, not before a calm first reply", () => {
    const turns = moodTurns([
      { id: "a", role: "assistant", agent_id: "nef", mood: "neutral" },
      { id: "u", role: "user", mood: null },
      { id: "b", role: "assistant", agent_id: "nef", mood: "happy" },
      { id: "c", role: "assistant", agent_id: "nef", mood: "happy" },
      { id: "d", role: "assistant", agent_id: "nef", mood: "laughing" },
      { id: "e", role: "assistant", agent_id: "nef", mood: null },
    ]);
    expect([...turns.entries()].map(([id, word]) => `${id}:${word.en}`)).toEqual(["b:Happy", "d:Laughing"]);
  });

  it("follows each companion on her own at a table", () => {
    const turns = moodTurns([
      { id: "a", role: "assistant", agent_id: "nef", mood: "happy" },
      { id: "b", role: "assistant", agent_id: "yuri", mood: "happy" },
      { id: "c", role: "assistant", agent_id: "nef", mood: "happy" },
    ]);
    expect([...turns.keys()]).toEqual(["a", "b"]);
  });

  it("tints her bubble by mood family, her own colour otherwise", () => {
    const nef = chatTheme("nef");
    expect(moodBubble(nef, "happy")).toBe(nef.bubble);
    expect(moodBubble(nef, "flustered")).toBe("#FFE1EA");
    expect(chatTheme("nobody")).toBe(nef);
  });
});

describe("the Chats mood strip", () => {
  it("merges replies in a row in one family, and counts no mood as calm", () => {
    expect(moodRuns(["neutral", null, "happy", "laughing", "tsundere", "scared", "angry"])).toEqual([
      { family: "calm", weight: 2 },
      { family: "happy", weight: 2 },
      { family: "flustered", weight: 1 },
      { family: "hurt", weight: 2 },
    ]);
    expect(moodRuns([])).toEqual([]);
    expect(moodFamily("whisper")).toBe("whisper");
    expect(moodFamily("something new")).toBe("calm");
  });

  it("reads the strip out in words", () => {
    expect(moodRunsLabel(moodRuns(["neutral", "happy", "flustered"]))).toBe("Calm, then happy, then flustered");
    expect(moodRunsLabel([])).toBe("");
  });
});
