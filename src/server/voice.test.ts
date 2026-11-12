import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { getSpeechError } from "./voice.ts";

describe("getSpeechError", () => {
  it("preserves ElevenLabs unreachable mapping", () => {
    const error = Object.assign(new Error("ElevenLabs unreachable"), {
      speech: { status: 503, message: "ElevenLabs unreachable" },
    });
    assert.deepEqual(getSpeechError(error), {
      status: 503,
      message: "ElevenLabs unreachable",
    });
  });

  it("falls back for plain errors", () => {
    assert.deepEqual(getSpeechError(new Error("boom")), {
      status: 500,
      message: "boom",
    });
  });
});
