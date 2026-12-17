import assert from "node:assert/strict";
import { afterEach, describe, it } from "vitest";
import { bridgedSpeechMs, createBargeIn, headphonesIn, interruptHeader, interruptPayload, setHostTalkOver, talkOverEnabled, type BargeInEvent } from "./bargeIn.ts";
import { parseCommand } from "./nativeBridge.ts";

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

describe("talking over her: when to duck, hold, cut and restore", () => {
  it("ducks after 300 ms of speech, holds her at 600 ms, and cuts once speech goes on without her", () => {
    const clock = { t: 0 };
    const detector = createBargeIn();
    assert.deepEqual(feed(detector, 0.002, 400, 0, clock), []);
    const events = feed(detector, 0.08, 1200, 0, clock);
    assert.deepEqual(events.map((e) => e.event), ["duck", "hold", "cut"]);
    assert.equal(events[0]!.at - 400, 300);
    assert.equal(events[1]!.at - 400, 600);
    // Held: the first 200 ms don't count, then 150 ms of speech.
    assert.ok(events[2]!.at - 400 > 600 + 200 + 150 - FRAME && events[2]!.at - 400 <= 600 + 200 + 150 + FRAME, `cut at ${events[2]!.at - 400}`);
    // Done: nothing more.
    assert.deepEqual(feed(detector, 0.08, 500, 0, clock), []);
  });

  it("held, with the mic quiet once her voice is off, it was her echo: she resumes and the bar goes up", () => {
    const detector = createBargeIn();
    feed(detector, 0.002, 400);
    assert.deepEqual(feed(detector, 0.08, 600).map((e) => e.event), ["duck", "hold"]);
    assert.equal(detector.holding, true);
    // Her echo dies away within the skip; then quiet for the check.
    assert.deepEqual(feed(detector, 0.08, 100), []);
    const events = feed(detector, 0.002, 500).map((e) => e.event);
    assert.deepEqual(events, ["resume"]);
    assert.equal(detector.holding, false);
    assert.equal(detector.ducked, false);
    assert.equal(detector.raises, 1);
  });

  it("a gap over 300 ms starts the run again, and 500 ms of quiet turns her back up", () => {
    const detector = createBargeIn();
    feed(detector, 0.002, 400);
    assert.deepEqual(feed(detector, 0.08, 200), []);
    assert.deepEqual(feed(detector, 0.002, 700), []);
    // The run restarted: 200 ms isn't enough to duck.
    assert.deepEqual(feed(detector, 0.08, 200), []);
    assert.deepEqual(feed(detector, 0.08, 100).map((e) => e.event), ["duck"]);
    // A cough: quiet after it, so she comes back up without being held or cut.
    assert.deepEqual(feed(detector, 0.002, 480), []);
    assert.deepEqual(feed(detector, 0.002, 20).map((e) => e.event), ["restore"]);
  });

  it("counts gaps of 300 ms or less between speech, and never a gap before the first or after the last", () => {
    const frames = (pattern: string) => [...pattern].map((c) => ({ ms: 10, speech: c === "x" }));
    // 10 ms frames: 3 speech, 30 quiet (300 ms, bridged), 2 speech, 31 quiet (310 ms, not), 1 speech, quiet after.
    const run = `${"-".repeat(5)}xxx${"-".repeat(30)}xx${"-".repeat(31)}x${"-".repeat(10)}`;
    assert.equal(bridgedSpeechMs(frames(run), 300), 30 + 300 + 20 + 10);
    assert.equal(bridgedSpeechMs(frames("----"), 300), 0);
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
    assert.ok(!events.includes("hold"));
  });

  it("doesn't take her own voice leaking back for the owner", () => {
    const detector = createBargeIn();
    feed(detector, 0.002, 400, 0.2);
    // Echo at 0.025 while she plays at 0.2 RMS: under 0.15 of her level, so not speech.
    assert.deepEqual(feed(detector, 0.025, 2000, 0.2), []);
    // The owner, much louder than what's left of her: speech.
    assert.deepEqual(feed(detector, 0.09, 1000, 0.2).map((e) => e.event), ["duck", "hold", "cut"]);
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

describe("talking over her inside the Mac app", () => {
  const stored = (value: string | null) => {
    (globalThis as { localStorage?: unknown }).localStorage = { getItem: () => value, setItem: () => undefined };
  };
  afterEach(() => {
    delete (globalThis as { localStorage?: unknown }).localStorage;
    setHostTalkOver(true);
  });

  it("reads the app's talkOver command", () => {
    assert.deepEqual(parseCommand({ type: "talkOver", on: false }), { type: "talkOver", on: false });
    assert.deepEqual(parseCommand({ type: "talkOver", on: true }), { type: "talkOver", on: true });
    assert.equal(parseCommand({ type: "talkOver" }), null);
    assert.equal(parseCommand({ type: "talkOver", on: "yes" }), null);
  });

  it("is on until the app says otherwise, then follows the last thing it said", () => {
    stored(null);
    assert.equal(talkOverEnabled(true), true);
    setHostTalkOver(false);
    assert.equal(talkOverEnabled(true), false);
    setHostTalkOver(true);
    assert.equal(talkOverEnabled(true), true);
  });

  it("ignores the browser's own choice in the app, and the app's in a browser", () => {
    stored("off");
    assert.equal(talkOverEnabled(true), true);
    assert.equal(talkOverEnabled(false), false);
    stored("on");
    setHostTalkOver(false);
    assert.equal(talkOverEnabled(true), false);
    assert.equal(talkOverEnabled(false), true);
  });
});

/**
 * Her voice with pauses, as Irodori says a Japanese line ("……え、いきなり何それ。"): 300 ms of voice, 350 ms
 * of quiet, over and over. While she talks, echo cancelling leaves `left` of her; her echo arrives late, so
 * the tail of each phrase comes in for 300 ms after she has stopped (`echo`), and the canceller lets more of
 * it through. While she's held (muted) her voice stops, and her echo with it after `fadeMs`. `owner` adds
 * them talking at that level from `ownerFrom` ms.
 */
function herLine(
  detector: ReturnType<typeof createBargeIn>,
  ms: number,
  opts: { owner?: number; ownerFrom?: number; echo?: number; left?: number; fadeMs?: number } = {},
) {
  const events: { event: BargeInEvent; at: number }[] = [];
  const voice = 0.2;
  const echo = opts.echo ?? 0.025;
  const left = opts.left ?? 0.008;
  const fadeMs = opts.fadeMs ?? 120;
  let lastVoice = -Infinity;
  let heldSince = -Infinity;
  for (let t = 0; t < ms; t += FRAME) {
    if (detector.holding && heldSince < 0) heldSince = t;
    if (!detector.holding) heldSince = -Infinity;
    const silenced = detector.holding;
    const speaking = t % 650 < 300 && !silenced;
    if (speaking) lastVoice = t;
    const out = t % 650 < 300 ? voice : 0;
    // What's left of her while she talks; then the late tail of her last word, still coming in. Held, she's
    // silent: her echo fades out.
    const echoNow = silenced ? (t - heldSince < fadeMs ? echo : 0.002) : speaking ? left : t - lastVoice <= 300 ? echo : 0.002;
    const owner = opts.owner !== undefined && t >= (opts.ownerFrom ?? 0) ? opts.owner : 0;
    const event = detector.push(Math.max(echoNow, owner), FRAME, out);
    if (event) events.push({ event, at: t });
  }
  return events;
}

describe("talking over her: her own echo", () => {
  it("the late echo in her pauses never turns her down or cuts her off", () => {
    assert.deepEqual(herLine(createBargeIn(), 10_000), []);
  });

  it("without holding her level, those pauses turn her down, but the check without her voice keeps her talking", () => {
    const events = herLine(createBargeIn({ echoHoldMs: 0 }), 10_000).map((e) => e.event);
    assert.ok(events.includes("hold"), events.join(","));
    assert.ok(!events.includes("cut"), events.join(","));
  });

  it("her echo loud enough to pass the bar (the 17 Dec bug) never cuts her off: she resumes, and the bar rises", () => {
    // What's left of her while she talks is 0.05 against her 0.2: over the 0.15 share, so it reads as speech.
    const detector = createBargeIn();
    const events = herLine(detector, 10_000, { left: 0.05, echo: 0.05 }).map((e) => e.event);
    assert.ok(!events.includes("cut"), events.join(","));
    assert.equal(events.filter((e) => e === "resume").length, events.filter((e) => e === "hold").length);
    assert.ok(events.includes("resume"));
    // After a raise or two she isn't even turned down any more.
    assert.ok(detector.raises >= 1);
  });

  it("the owner talking over the same line still cuts her off within a second", () => {
    const events = herLine(createBargeIn(), 6000, { owner: 0.1, ownerFrom: 2000 });
    assert.deepEqual(events.map((e) => e.event), ["duck", "hold", "cut"]);
    assert.ok(events[2]!.at - 2000 <= 1000, `cut ${events[2]!.at - 2000} ms after they started`);
  });

  it("a quiet owner (0.035, her at 0.2) talking over the same line still cuts her off within 1.3 s", () => {
    for (const from of [2000, 2150, 2300, 2450]) {
      const events = herLine(createBargeIn(), 6000, { owner: 0.035, ownerFrom: from });
      assert.deepEqual(events.map((e) => e.event), ["duck", "hold", "cut"], `from ${from} ms`);
      assert.ok(events[2]!.at - from <= 1300, `cut ${events[2]!.at - from} ms after they started at ${from}`);
    }
  });

  it("once she's turned down, her level counts at her new volume: an owner who goes quieter still cuts her off", () => {
    // 0.04 is enough to turn her down; then they trail off to 0.02, under her full level's bar (0.2 x 0.15)
    // but over her ducked one. Her echo while ducked is quieter too.
    const run = (detector: ReturnType<typeof createBargeIn>) => {
      const events: BargeInEvent[] = [];
      for (let t = 0; t < 3000; t += FRAME) {
        const owner = t < 300 ? 0 : t < 700 ? 0.04 : 0.02;
        const event = detector.push(Math.max(detector.ducked ? 0.002 : 0.004, owner), FRAME, 0.2);
        if (event) events.push(event);
      }
      return events;
    };
    assert.deepEqual(run(createBargeIn()), ["duck", "hold", "cut"]);
    assert.deepEqual(run(createBargeIn({ duckLevel: 1 })), ["duck", "restore"], "read before her volume, the quieter owner is lost");
  });
});
