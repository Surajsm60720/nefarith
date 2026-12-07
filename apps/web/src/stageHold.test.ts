import { describe, expect, it } from "vitest";
import * as web from "./stageHold.ts";
// The iPhone app keeps its own copy (no shared package); both must follow the same rule.
import * as ios from "../../ios/src/components/stage/stageHold.ts";

type Step =
  | { type: "agent"; id: string; voice: boolean } // the hub's `agent` event: her reply starts (with voice coming or not)
  | { type: "done"; activeAgentId: string } // the hub's `done` event names the thread's active companion
  | { type: "clip"; id: string } // her clip starts sounding
  | { type: "reply-ended" } // her last clip finished; more voice may be queued
  | { type: "turn-ended" }; // the stream is over and nothing more will play

/**
 * Plays a turn through the rule the way the clients do: every event updates
 * what they know, and the stage is recomputed from the one shown a moment ago.
 */
function run(stageAgentFor: typeof web.stageAgentFor, start: string, steps: Step[]): string[] {
  let active = start;
  let held = start;
  let speaking: string | null = null;
  let voiceComing = false;
  const shown: string[] = [];
  for (const step of steps) {
    switch (step.type) {
      case "agent":
        active = step.id;
        if (step.voice) voiceComing = true;
        break;
      case "done":
        active = step.activeAgentId;
        break;
      case "clip":
        speaking = step.id;
        voiceComing = true;
        break;
      case "reply-ended":
        speaking = null;
        break;
      case "turn-ended":
        speaking = null;
        voiceComing = false;
        break;
    }
    held = stageAgentFor({ active, held, speaking, voiceComing });
    shown.push(held);
  }
  return shown;
}

describe.each([
  ["web", web.stageAgentFor],
  ["ios", ios.stageAgentFor],
])("stage hold (%s)", (_name, stageAgentFor) => {
  it("keeps the first companion on stage until the second one's voice starts", () => {
    const shown = run(stageAgentFor, "nef", [
      { type: "agent", id: "nef", voice: true },
      { type: "clip", id: "nef" },
      { type: "done", activeAgentId: "yuri" }, // Nef handed off: Yuri is active while Nef still speaks
      { type: "agent", id: "yuri", voice: true }, // Yuri's text and mood arrive while Nef still speaks
      { type: "done", activeAgentId: "yuri" },
      { type: "reply-ended" }, // Nef's voice ends; Yuri's first clip is still rendering
      { type: "clip", id: "yuri" },
      { type: "turn-ended" },
    ]);
    expect(shown).toEqual(["nef", "nef", "nef", "nef", "nef", "nef", "yuri", "yuri"]);
  });

  it("holds her before her own first clip, even when the next companion's text arrives first", () => {
    const shown = run(stageAgentFor, "capella", [
      { type: "agent", id: "capella", voice: true },
      { type: "done", activeAgentId: "amethyst" },
      { type: "agent", id: "amethyst", voice: true },
      { type: "clip", id: "capella" },
      { type: "reply-ended" },
      { type: "clip", id: "amethyst" },
      { type: "turn-ended" },
    ]);
    expect(shown).toEqual(["capella", "capella", "capella", "capella", "capella", "amethyst", "amethyst"]);
  });

  it("switches as soon as her text shows when no voice is coming (typed, voice off)", () => {
    const shown = run(stageAgentFor, "nef", [
      { type: "agent", id: "nef", voice: false },
      { type: "done", activeAgentId: "yuri" },
      { type: "agent", id: "yuri", voice: false },
      { type: "turn-ended" },
    ]);
    expect(shown).toEqual(["nef", "yuri", "yuri", "yuri"]);
  });

  it("follows the active companion once the voice never came", () => {
    // Voice was expected (a speech id) but no clip ever played: the turn ends on the active companion.
    const shown = run(stageAgentFor, "nef", [
      { type: "agent", id: "sonora", voice: true },
      { type: "turn-ended" },
    ]);
    expect(shown).toEqual(["nef", "sonora"]);
  });

  it("a three-way reply hands the stage on clip by clip", () => {
    const shown = run(stageAgentFor, "nef", [
      { type: "agent", id: "nef", voice: true },
      { type: "agent", id: "yuri", voice: true },
      { type: "agent", id: "sonora", voice: true },
      { type: "clip", id: "nef" },
      { type: "reply-ended" },
      { type: "clip", id: "yuri" },
      { type: "reply-ended" },
      { type: "clip", id: "sonora" },
      { type: "turn-ended" },
    ]);
    expect(shown).toEqual(["nef", "nef", "nef", "nef", "nef", "yuri", "yuri", "sonora", "sonora"]);
  });
});
