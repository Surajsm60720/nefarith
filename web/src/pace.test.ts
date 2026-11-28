import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { emotionAt } from "./pace.ts";

const sentences = [
  { emotion: "quiet", text: "Hi" },
  { emotion: "bright", text: "There" },
];

describe("emotionAt", () => {
  it("stays on the sentence whose characters are still playing", () => {
    assert.equal(emotionAt(sentences, 0, 7), "quiet");
    assert.equal(emotionAt(sentences, 1.9, 7), "quiet");
    assert.equal(emotionAt(sentences, 2, 7), "bright");
    assert.equal(emotionAt(sentences, 7, 7), "bright");
  });

  it("falls back when there is no clip yet", () => {
    assert.equal(emotionAt([], 0, 1), "default");
    assert.equal(emotionAt(sentences, 0, 0), "quiet");
  });
});
