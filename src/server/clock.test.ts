import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { daySlot, presenceFor, withClockNote } from "./clock.ts";
import { buildModelMessages } from "./turn.ts";

describe("day slot", () => {
  it("splits the day at 5, 12, 17, and 22", () => {
    assert.equal(daySlot(4), "night");
    assert.equal(daySlot(5), "morning");
    assert.equal(daySlot(11), "morning");
    assert.equal(daySlot(12), "afternoon");
    assert.equal(daySlot(16), "afternoon");
    assert.equal(daySlot(17), "evening");
    assert.equal(daySlot(21), "evening");
    assert.equal(daySlot(22), "night");
    assert.equal(daySlot(0), "night");
  });

  it("reads the hub clock, not UTC", () => {
    const morning = presenceFor(new Date("2026-01-15T04:30:00.000Z"), "Asia/Kolkata");
    const afternoon = presenceFor(new Date("2026-01-15T06:30:00.000Z"), "Asia/Kolkata");
    const evening = presenceFor(new Date("2026-01-15T11:30:00.000Z"), "Asia/Kolkata");
    const night = presenceFor(new Date("2026-01-15T16:30:00.000Z"), "Asia/Kolkata");
    assert.equal(morning.slot, "morning");
    assert.equal(afternoon.slot, "afternoon");
    assert.equal(evening.slot, "evening");
    assert.equal(night.slot, "night");
    assert.match(morning.modelNote, /Do not mention this clock/);
    assert.notEqual(morning.line, morning.modelNote);
  });
});

describe("buildModelMessages", () => {
  it("adds the clock only to the latest user message", () => {
    const history = [
      { role: "user" as const, content: "Earlier." },
      { role: "assistant" as const, content: "Noted." },
      { role: "user" as const, content: "Now." },
    ];
    const built = buildModelMessages(
      history,
      new Date("2026-01-15T04:30:00.000Z"),
      "Asia/Kolkata",
    );
    assert.equal(history[2]?.content, "Now.");
    assert.equal(built[0]?.content, "Earlier.");
    assert.match(built[2]?.content ?? "", /^Now\.\n\n\[context\] Local morning/);
    assert.equal(built[1]?.content, "Noted.");
  });

  it("does not invent a clock note when the turn has no user message", () => {
    const built = withClockNote(
      [{ role: "assistant" as const, content: "Hello." }],
      "Local morning.",
    );
    assert.equal(built[0]?.content, "Hello.");
  });
});
