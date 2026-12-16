import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { failureFor, isTalkError, LIMIT_LINE, talkLine, type TalkView } from "./talk.ts";

const base: TalkView = {
  phase: "idle",
  mode: "conversation",
  transcribing: false,
  notice: null,
  conversation: false,
  thinking: false,
  speaking: false,
  speakerName: "Ellie",
};

describe("talkLine", () => {
  it("says nothing when the mic is idle and nothing happened", () => {
    assert.equal(talkLine(base), "");
  });

  it("tells you how to finish, per way of talking", () => {
    assert.match(talkLine({ ...base, phase: "listening", mode: "hold" }), /Let go of Space/);
    assert.match(talkLine({ ...base, phase: "listening", mode: "conversation" }), /Pause when you're done/);
  });

  it("keeps 'didn't catch that' up while conversation mode listens again", () => {
    assert.equal(
      talkLine({ ...base, phase: "listening", mode: "conversation", notice: "silence" }),
      "Didn't catch that. Go ahead.",
    );
  });

  it("explains why it can't hear you, and marks those as errors", () => {
    assert.match(talkLine({ ...base, notice: "denied" }), /blocked/);
    assert.match(talkLine({ ...base, notice: "loading" }), /still loading/);
    assert.match(talkLine({ ...base, notice: "down" }), /voice server isn't running/);
    // The hub being unreachable isn't blamed on the voice server.
    assert.match(talkLine({ ...base, notice: "offline" }), /Can't reach the hub/);
    assert.match(talkLine({ ...base, notice: "gone" }), /chat isn't there/);
    assert.ok(isTalkError("down"));
    assert.ok(!isTalkError("silence"));
  });

  it("shows the hub's own words when its turn limits say no (any 429)", () => {
    // Matched on the status, whatever reason the hub gives.
    assert.equal(failureFor(429, "limit"), "limit");
    assert.equal(failureFor(429, "busy"), "limit");
    assert.equal(failureFor(429, undefined), "limit");
    assert.equal(failureFor(409, "busy"), "busy");
    const message = "Too many messages in a short time. Wait a moment and try again.";
    assert.equal(talkLine({ ...base, notice: "limit", noticeMessage: message }), message);
    assert.equal(talkLine({ ...base, notice: "limit" }), LIMIT_LINE);
    assert.equal(talkLine({ ...base, notice: "limit", noticeMessage: "  " }), LIMIT_LINE);
    assert.ok(isTalkError("limit"));
  });

  it("says when the mic will reopen in conversation mode", () => {
    assert.match(talkLine({ ...base, conversation: true, thinking: true }), /Ellie is thinking. Listening resumes/);
    assert.match(talkLine({ ...base, conversation: true, speaking: true }), /Listening resumes when Ellie is done/);
    assert.equal(talkLine({ ...base, speaking: true }), "");
  });

  it("says listening is paused while the owner types in conversation mode", () => {
    assert.match(talkLine({ ...base, conversation: true, typing: true }), /paused while you type/);
    assert.equal(talkLine({ ...base, typing: true }), "");
  });
});
