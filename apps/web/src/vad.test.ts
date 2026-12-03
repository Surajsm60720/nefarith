import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { createVad, type VadEvent } from "./vad.ts";

const CHUNK = 20;

/** Feed `ms` of a steady level; return the events that came out. */
function feed(vad: ReturnType<typeof createVad>, level: number, ms: number): VadEvent[] {
  const out: VadEvent[] = [];
  for (let t = 0; t < ms; t += CHUNK) {
    const event = vad.push(level, CHUNK);
    if (event) out.push(event);
  }
  return out;
}

describe("createVad", () => {
  it("hears speech, then ends after ~800 ms of trailing quiet", () => {
    const vad = createVad();
    assert.deepEqual(feed(vad, 0.002, 1000), []);
    assert.deepEqual(feed(vad, 0.08, 1500), ["speech"]);
    assert.deepEqual(feed(vad, 0.002, 700), []);
    assert.deepEqual(feed(vad, 0.002, 200), ["end"]);
    // Done: nothing more comes out.
    assert.deepEqual(feed(vad, 0.08, 500), []);
  });

  it("doesn't end on a short pause between words", () => {
    const vad = createVad();
    feed(vad, 0.002, 300);
    feed(vad, 0.08, 600);
    assert.deepEqual(feed(vad, 0.002, 500), []);
    assert.deepEqual(feed(vad, 0.08, 400), []);
    assert.deepEqual(feed(vad, 0.002, 820), ["end"]);
  });

  it("ignores a click shorter than the start time", () => {
    const vad = createVad();
    assert.deepEqual(feed(vad, 0.3, 60), []);
    assert.deepEqual(feed(vad, 0.002, 2000), []);
    assert.equal(vad.heard, false);
  });

  it("adapts to a noisy room so steady hum isn't speech", () => {
    // A fan louder than the minimum speech level, there from the moment the mic opens.
    const vad = createVad();
    assert.deepEqual(feed(vad, 0.02, 3000), []);
    assert.equal(vad.heard, false);
    // Speech well over the hum still counts.
    assert.deepEqual(feed(vad, 0.1, 300), ["speech"]);
  });

  it("hears speech that starts the moment the mic opens", () => {
    const vad = createVad();
    assert.deepEqual(feed(vad, 0.08, 400), ["speech"]);
    assert.deepEqual(feed(vad, 0.002, 820), ["end"]);
  });

  it("cuts a very long utterance off at the max length", () => {
    const vad = createVad({ maxMs: 2000 });
    feed(vad, 0.002, 300);
    assert.deepEqual(feed(vad, 0.08, 2200), ["speech", "max"]);
  });

  it("gives up when nothing is said", () => {
    const vad = createVad({ waitMs: 1000 });
    assert.deepEqual(feed(vad, 0.001, 1200), ["idle"]);
  });
});
