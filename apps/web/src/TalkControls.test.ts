import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { markFor, micState, tapHint } from "./TalkControls.tsx";

const base = {
  phase: "idle" as const,
  transcribing: false,
  conversation: true,
  thinking: false,
  speaking: false,
  typing: false,
};

describe("the mic button's state and what a tap does", () => {
  const cases: [string, Parameters<typeof micState>[0], string, RegExp][] = [
    ["off", { ...base, conversation: false }, "off", /Turn on conversation mode/],
    ["holding Space", { ...base, conversation: false, phase: "listening" }, "holding", /Send what you said/],
    ["listening", { ...base, phase: "listening" }, "listening", /Turn off/],
    ["catching what you said", { ...base, phase: "sending", transcribing: true }, "hearing", /Drop what you just said and keep listening/],
    ["catching a Space clip", { ...base, conversation: false, phase: "sending", transcribing: true }, "hearing", /^Cancel$/],
    ["she's thinking", { ...base, phase: "sending", thinking: true }, "thinking", /Turn off/],
    ["she's speaking", { ...base, speaking: true }, "speaking", /Interrupt Ellie and talk/],
    ["typing", { ...base, typing: true, speaking: true }, "paused", /Talk instead of typing/],
    ["between turns", base, "on", /Turn off/],
  ];
  for (const [name, props, state, hint] of cases) {
    it(name, () => {
      const got = micState(props);
      assert.equal(got, state);
      assert.match(tapHint(got, props.conversation, "Ellie"), hint);
    });
  }
});

describe("the mark inside the mic button", () => {
  it("is the plain mic when off, and her presence mark otherwise", () => {
    assert.equal(markFor("off"), null);
    assert.equal(markFor("opening"), null);
    assert.equal(markFor("listening"), "listening");
    assert.equal(markFor("holding"), "listening");
    assert.equal(markFor("hearing"), "thinking");
    assert.equal(markFor("thinking"), "thinking");
    assert.equal(markFor("speaking"), "speaking");
    assert.equal(markFor("on"), "idle");
    assert.equal(markFor("paused"), "idle");
  });
});
