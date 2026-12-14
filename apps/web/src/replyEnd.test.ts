import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { clipCountMismatch, createReplyEnd, GIVE_UP_MS, MAX_FAILED_IN_A_ROW, RETRY_MS } from "./replyEnd.ts";

describe("the end of her reply", () => {
  it("is the hub's end marker, however long the gaps between clips", () => {
    const end = createReplyEnd(0);
    // Japanese: each clip takes seconds to render; the page asks, waits, plays.
    assert.equal(end.step("played", 4_000, true), "next");
    assert.equal(end.overdue(10_000, false), false, "a 6 s render gap is a wait");
    assert.equal(end.step("played", 10_000, false), "next");
    assert.equal(end.step("end", 10_500, false), "end");
    assert.equal(end.reason, "end");
  });

  it("skips a clip the hub couldn't voice, keeps going, and still waits for the end", () => {
    const end = createReplyEnd(0);
    assert.equal(end.step("played", 1_000, false), "next");
    assert.equal(end.step("failed", 2_000, false), "next");
    assert.equal(end.reason, null);
    assert.equal(end.step("played", 3_000, false), "next");
    assert.equal(end.step("end", 3_100, false), "end");
  });

  it("gives up after several clips in a row couldn't be voiced", () => {
    const end = createReplyEnd(0);
    for (let i = 1; i < MAX_FAILED_IN_A_ROW; i += 1) assert.equal(end.step("failed", i, false), "next");
    assert.equal(end.step("failed", 10, false), "end");
    assert.match(end.reason ?? "", /in a row/);
  });

  it("asks again when the hub isn't ready or can't be reached, then gives up and says why", () => {
    const end = createReplyEnd(0);
    assert.equal(end.step("played", 1_000, false), "next");
    assert.equal(end.step("unreachable", 1_000 + RETRY_MS, false), "retry");
    assert.equal(end.step("pending", 5_000, false), "retry");
    assert.equal(end.step("pending", 1_000 + GIVE_UP_MS, false), "end");
    assert.match(end.reason ?? "", /no end of speech/);
  });

  it("waits as long as her words are still being written (a long tool call), then counts from when they were", () => {
    const end = createReplyEnd(0);
    assert.equal(end.step("played", 1_000, true), "next");
    assert.equal(end.overdue(60_000, true), false);
    assert.equal(end.step("pending", 90_000, true), "retry");
    end.progress(95_000); // her words are all written
    assert.equal(end.overdue(95_000 + GIVE_UP_MS - 1, false), false);
    assert.equal(end.overdue(95_000 + GIVE_UP_MS, false), true);
  });

  it("an unreachable hub is given up even mid-turn, counted from the first failed request", () => {
    const end = createReplyEnd(0);
    assert.equal(end.step("played", 1_000, true), "next");
    // A 40 s tool call: one failed request well after the last clip is asked again, not the end.
    assert.equal(end.step("unreachable", 41_000, true), "retry");
    assert.equal(end.step("unreachable", 41_000 + GIVE_UP_MS - 1, true), "retry");
    assert.equal(end.step("unreachable", 41_000 + GIVE_UP_MS, true), "end");
    assert.match(end.reason ?? "", /out of reach for 30 s/);
  });

  it("an answer from the hub starts the out-of-reach count again", () => {
    const end = createReplyEnd(0);
    assert.equal(end.step("unreachable", 1_000, true), "retry");
    assert.equal(end.step("pending", 20_000, true), "retry");
    assert.equal(end.step("unreachable", 25_000, true), "retry");
    assert.equal(end.step("unreachable", 25_000 + GIVE_UP_MS - 1, true), "retry");
    assert.equal(end.step("unreachable", 25_000 + GIVE_UP_MS, true), "end");
  });

  it("a stop is a stop; a reply the hub never knew falls back, one it forgot mid-way plays out and ends", () => {
    assert.equal(createReplyEnd(0).step("stopped", 1, false), "stop");
    assert.equal(createReplyEnd(0).step("missing", 1, false), "fallback");
    const forgotten = createReplyEnd(0);
    assert.equal(forgotten.step("played", 1, true), "next");
    assert.equal(forgotten.step("missing", 2, true), "end");
    assert.match(forgotten.reason ?? "", /no longer knows/);
  });

  it("warns when the hub's clip count differs from the clips asked for", () => {
    assert.equal(clipCountMismatch(3, 3), null);
    assert.equal(clipCountMismatch(3, null), null);
    assert.match(clipCountMismatch(2, 3) ?? "", /hub said 3 clips, the page asked for 2/);
  });
});
