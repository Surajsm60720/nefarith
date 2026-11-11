import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseReply } from "./emotion.ts";

describe("parseReply", () => {
  it("strips a known emotion tag and keeps the words", () => {
    const parsed = parseReply("[emotion:bright] Good morning. Coffee is still hot.");
    assert.equal(parsed.emotion, "bright");
    assert.equal(parsed.text, "Good morning. Coffee is still hot.");
  });

  it("defaults when there is no tag", () => {
    const parsed = parseReply("Plain answer.");
    assert.equal(parsed.emotion, "default");
    assert.equal(parsed.text, "Plain answer.");
  });

  it("falls back to default for an unknown tag name left in the text", () => {
    const parsed = parseReply("[emotion:fear] Not a day-one tag.");
    assert.equal(parsed.emotion, "default");
    assert.equal(parsed.text, "[emotion:fear] Not a day-one tag.");
  });
});
