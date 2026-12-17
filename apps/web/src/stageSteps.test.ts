import { describe, expect, it } from "vitest";
import { dialogueView, isToolStep, replyWords, thinksOnSentence } from "./stageSteps.ts";

describe("isToolStep: which hub status shows as a step", () => {
  it("shows connector, MCP and look steps", () => {
    expect(isToolStep("connector:googlecalendar")).toBe(true);
    expect(isToolStep("connector:lifeos")).toBe(true);
    // An MCP server is reached through connector_invoke, tagged with its id.
    expect(isToolStep("connector:mcp-grafana")).toBe(true);
    expect(isToolStep("connector_invoke")).toBe(true);
    expect(isToolStep("connector_confirm")).toBe(true);
    expect(isToolStep("capture:screen")).toBe(true);
    expect(isToolStep("capture:camera")).toBe(true);
    expect(isToolStep("list_connectors")).toBe(true);
  });

  it("keeps a plain turn quiet: Thinking and her own quick tools", () => {
    // "Thinking…" at the start of every turn has no tool.
    expect(isToolStep(undefined)).toBe(false);
    expect(isToolStep(null)).toBe(false);
    expect(isToolStep("")).toBe(false);
    for (const tool of ["save_memory", "propose_memory", "set_reminder", "add_note", "open_view", "copy_to_clipboard", "fill_fields"]) {
      expect(isToolStep(tool)).toBe(false);
    }
    expect(isToolStep(42)).toBe(false);
  });
});

describe("replyWords: her reply never flips back to waiting", () => {
  it("waits before this turn's reply starts, not showing the last turn's", () => {
    expect(replyWords({ live: "", last: "Earlier answer.", idle: false, replied: false })).toBe("");
  });

  it("streams her words as they come", () => {
    expect(replyWords({ live: "Sure, ", last: "Earlier answer.", idle: false, replied: true })).toBe("Sure, ");
  });

  it("keeps her reply up between sentences once it started (thinking or speaking again)", () => {
    // Her words are done streaming and the next clip is being made: still her reply, never "…".
    expect(replyWords({ live: "", last: "Sure, here you go.", idle: false, replied: true })).toBe("Sure, here you go.");
  });

  it("shows her last line at rest", () => {
    expect(replyWords({ live: "", last: "Good night.", idle: true, replied: false })).toBe("Good night.");
  });
});

describe("dialogueView", () => {
  it("plain turn (EN): quiet waiting, then her reply, no step", () => {
    const before = dialogueView({ words: "", step: null, thinking: true, rest: "Evening." });
    expect(before).toEqual({ text: "…", mode: "waiting" });
    const after = dialogueView({ words: "Hi! How was your day?", step: null, thinking: true, rest: "Evening." });
    expect(after).toEqual({ text: "Hi! How was your day?", mode: "line" });
  });

  it("plain turn (JA): the same", () => {
    expect(dialogueView({ words: "", step: null, thinking: true, rest: "" }).mode).toBe("waiting");
    expect(dialogueView({ words: "うん、元気だよ。", step: null, thinking: true, rest: "" })).toEqual({ text: "うん、元気だよ。", mode: "line" });
  });

  it("a connector step shows while it runs, also after her first words", () => {
    expect(dialogueView({ words: "", step: "Checking your calendar…", thinking: true, rest: "" })).toEqual({ text: "Checking your calendar…", mode: "step" });
    expect(dialogueView({ words: "Let me look.", step: "Checking LifeOS…", thinking: true, rest: "" }).mode).toBe("step");
  });

  it("at rest: her resting line", () => {
    expect(dialogueView({ words: "", step: null, thinking: false, rest: "Evening." })).toEqual({ text: "Evening.", mode: "line" });
  });
});

describe("thinksOnSentence", () => {
  it("doesn't pull her out of speaking between clips", () => {
    expect(thinksOnSentence("speaking")).toBe(false);
    expect(thinksOnSentence("thinking")).toBe(true);
    expect(thinksOnSentence("idle")).toBe(true);
  });
});
