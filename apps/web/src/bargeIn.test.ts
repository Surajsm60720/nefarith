import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { createBargeIn, headphonesIn, interruptHeader, interruptPayload, type BargeInEvent } from "./bargeIn.ts";

const FRAME = 20;

/** Feed `ms` of frames at a steady mic level (and her voice going out at `out`); the events that came out, with when. */
function feed(detector: ReturnType<typeof createBargeIn>, level: number, ms: number, out = 0, clock = { t: 0 }) {
  const events: { event: BargeInEvent; at: number }[] = [];
  for (let t = 0; t < ms; t += FRAME) {
    clock.t += FRAME;
    const event = detector.push(level, FRAME, out);
    if (event) events.push({ event, at: clock.t });
  }
  return events;
}

describe("talking over her: when to duck, cut and restore", () => {
  it("ducks after 300 ms of speech and cuts once 450 ms of the last second is speech", () => {
    const clock = { t: 0 };
    const detector = createBargeIn();
    assert.deepEqual(feed(detector, 0.002, 400, 0, clock), []);
    const events = feed(detector, 0.08, 600, 0, clock);
    assert.deepEqual(events.map((e) => e.event), ["duck", "cut"]);
    assert.equal(events[0]!.at - 400, 300);
    assert.equal(events[1]!.at - 400, 460);
    // Done: nothing more.
    assert.deepEqual(feed(detector, 0.08, 500, 0, clock), []);
  });

  it("bridges gaps of up to 300 ms between words, but counts only the words toward a cut", () => {
    const detector = createBargeIn();
    feed(detector, 0.002, 400);
    // 200 ms of words, a 200 ms gap, 120 ms of words: one run of 320 ms of speech, so she's turned down.
    assert.deepEqual(feed(detector, 0.08, 200), []);
    assert.deepEqual(feed(detector, 0.002, 200), []);
    assert.deepEqual(feed(detector, 0.08, 120).map((e) => e.event), ["duck"]);
    // 320 ms of speech in the last second: not yet a cut. Then 140 ms more: 460, cut.
    assert.deepEqual(feed(detector, 0.08, 120).map((e) => e.event), []);
    assert.deepEqual(feed(detector, 0.08, 40).map((e) => e.event), ["cut"]);
  });

  it("a gap over 300 ms starts the run again, and 500 ms of quiet turns her back up", () => {
    const detector = createBargeIn();
    feed(detector, 0.002, 400);
    assert.deepEqual(feed(detector, 0.08, 200), []);
    assert.deepEqual(feed(detector, 0.002, 700), []);
    // The run restarted: 200 ms isn't enough to duck.
    assert.deepEqual(feed(detector, 0.08, 200), []);
    assert.deepEqual(feed(detector, 0.08, 100).map((e) => e.event), ["duck"]);
    // A cough: quiet after it, so she comes back up without being cut.
    assert.deepEqual(feed(detector, 0.002, 480), []);
    assert.deepEqual(feed(detector, 0.002, 20).map((e) => e.event), ["restore"]);
  });

  it("speech spread thinly over more than a second never cuts", () => {
    const detector = createBargeIn();
    feed(detector, 0.002, 400);
    const events: string[] = [];
    for (let i = 0; i < 10; i += 1) {
      events.push(...feed(detector, 0.08, 100).map((e) => e.event));
      events.push(...feed(detector, 0.002, 400).map((e) => e.event));
    }
    assert.ok(!events.includes("cut"));
  });

  it("doesn't take her own voice leaking back for the owner", () => {
    const detector = createBargeIn();
    feed(detector, 0.002, 400, 0.2);
    // Echo at 0.025 while she plays at 0.2 RMS: under 0.15 of her level, so not speech.
    assert.deepEqual(feed(detector, 0.025, 2000, 0.2), []);
    // The owner, much louder than what's left of her: speech.
    assert.deepEqual(feed(detector, 0.09, 500, 0.2).map((e) => e.event), ["duck", "cut"]);
  });

  it("a click or a bump isn't speech", () => {
    const detector = createBargeIn();
    feed(detector, 0.002, 400);
    assert.deepEqual(feed(detector, 0.3, 60), []);
    assert.deepEqual(feed(detector, 0.002, 600), []);
  });
});

describe("what an interruption says", () => {
  it("names the reply that was cut first, then the ones queued after it, with the words heard of it", () => {
    const heard = new Map([
      ["a", ["First line.", "Second line."]],
      ["b", ["Third, cut here."]],
    ]);
    const payload = interruptPayload({ queued: ["a", "b", "c"], playing: "b", heard });
    assert.deepEqual(payload, { speechIds: ["b", "c"], heardText: "Third, cut here." });
  });

  it("with nothing sounding yet, names what's queued and says nothing was heard", () => {
    assert.deepEqual(interruptPayload({ queued: ["a", "b"], playing: null, heard: new Map() }), { speechIds: ["a", "b"], heardText: "" });
    // Played to the end already: nothing to cut.
    assert.equal(interruptPayload({ queued: ["a"], playing: null, heard: new Map([["a", ["Done."]]]) }), null);
    assert.equal(interruptPayload({ queued: [], playing: null, heard: new Map() }), null);
  });

  it("builds the x-nef-interrupted header the hub reads", () => {
    const header = interruptHeader({ speechIds: ["s1"], heardText: "Café, 今日は" });
    assert.ok(/^[\x20-\x7e]+$/.test(header), "header-safe characters only");
    assert.deepEqual(JSON.parse(decodeURIComponent(header)), { speechIds: ["s1"], heardText: "Café, 今日は" });
  });
});

describe("the talk-over default", () => {
  it("is on only when the browser names headphones", () => {
    assert.equal(headphonesIn(["Default - AirPods Pro"]), true);
    assert.equal(headphonesIn(["External Headphones"]), true);
    assert.equal(headphonesIn(["MacBook Pro Speakers"]), false);
    assert.equal(headphonesIn([""]), false);
  });
});
