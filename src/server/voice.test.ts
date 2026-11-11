import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { getSpeechError } from "./voice.ts";

describe("getSpeechError", () => {
  it("preserves VoiceStudio app-not-running mapping", () => {
    const error = Object.assign(new Error("VoiceStudio app not running"), {
      speech: { status: 503, message: "VoiceStudio app not running" },
    });
    assert.deepEqual(getSpeechError(error), {
      status: 503,
      message: "VoiceStudio app not running",
    });
  });

  it("falls back for plain errors", () => {
    assert.deepEqual(getSpeechError(new Error("boom")), {
      status: 500,
      message: "boom",
    });
  });
});
