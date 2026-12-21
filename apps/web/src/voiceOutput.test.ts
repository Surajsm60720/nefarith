import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CHECK_EVERY_MS,
  ClockWatch,
  MAX_TICK_GAP_MS,
  RETIRE_UNUSED_MS,
  STALL_AFTER_MS,
  VOICE_OUTPUT_LINE,
  VOICE_TAP_LINE,
  VoiceOutput,
  clipToReplay,
  contextPlan,
  failureLine,
  watchClock,
  parseAudioRoute,
  replayOffset,
  shouldRetire,
  staleFromStateChange,
  stallReason,
  type ClockSample,
  type ContextState,
} from "./voiceOutput.ts";

/** Ticks every CHECK_EVERY_MS from `from` for `ms`, the audio clock moving at `rate`; the last verdict that wasn't ok, or ok. */
function run(watch: ClockWatch, opts: { ms: number; rate: number; state?: ContextState; sounding?: boolean; from?: number; ctxFrom?: number }) {
  const from = opts.from ?? 0;
  const ctxFrom = opts.ctxFrom ?? 0;
  const verdicts: string[] = [];
  for (let t = 0; t <= opts.ms; t += CHECK_EVERY_MS) {
    const sample: ClockSample = { state: opts.state ?? "running", ctxTime: ctxFrom + (t / 1000) * opts.rate, wallMs: from + t, sounding: opts.sounding ?? true };
    verdicts.push(watch.step(sample));
  }
  return verdicts.find((verdict) => verdict !== "ok") ?? "ok";
}

describe("her voice's context: use, resume or make again", () => {
  it("makes one when there's none or it was closed", () => {
    expect(contextPlan(null, null)).toBe("create");
    expect(contextPlan("closed", null)).toBe("create");
    expect(contextPlan("closed", "woke")).toBe("create");
  });

  it("replaces one that left running on its own, or after the output changed or the Mac woke", () => {
    expect(contextPlan("interrupted", null)).toBe("replace");
    // The 21 Dec miss: WebKit brought it back "running" after sleep, but it only ever played silence.
    expect(contextPlan("running", "interrupted")).toBe("replace");
    expect(contextPlan("running", "output changed")).toBe("replace");
    expect(contextPlan("running", "woke")).toBe("replace");
    expect(contextPlan("suspended", "stalled")).toBe("replace");
  });

  it("in a browser resumes an interrupted one instead (a new one there may need a tap)", () => {
    expect(contextPlan("interrupted", null, false)).toBe("resume");
    expect(contextPlan("suspended", "interrupted", false)).toBe("resume");
    expect(contextPlan("running", "suspended", false)).toBe("resume");
    expect(contextPlan("running", null, false)).toBe("use");
    // An output change or a stall still gets a fresh one, if it will start.
    expect(contextPlan("running", "output changed", false)).toBe("replace");
    expect(contextPlan("running", "stalled", false)).toBe("replace");
  });

  it("resumes a suspended one nothing went wrong with, and uses a running one", () => {
    expect(contextPlan("suspended", null)).toBe("resume");
    expect(contextPlan("running", null)).toBe("use");
  });

  it("stops trusting a context that leaves running on its own", () => {
    expect(staleFromStateChange("running", "interrupted")).toBe("interrupted");
    expect(staleFromStateChange("running", "suspended")).toBe("suspended");
    expect(staleFromStateChange("running", "closed")).toBe("closed");
    // Starting up isn't trouble.
    expect(staleFromStateChange("suspended", "running")).toBeNull();
    expect(staleFromStateChange(null, "running")).toBeNull();
    expect(staleFromStateChange("suspended", "suspended")).toBeNull();
  });

  it("closes an unused one only in the Mac app (a browser would want a tap for a new one)", () => {
    expect(shouldRetire({ native: true, playing: false, unusedMs: RETIRE_UNUSED_MS })).toBe(true);
    expect(shouldRetire({ native: true, playing: false, unusedMs: RETIRE_UNUSED_MS - 1 })).toBe(false);
    expect(shouldRetire({ native: true, playing: true, unusedMs: RETIRE_UNUSED_MS * 10 })).toBe(false);
    expect(shouldRetire({ native: false, playing: false, unusedMs: RETIRE_UNUSED_MS * 10 })).toBe(false);
  });
});

describe("the watch while she should be sounding", () => {
  it("is quiet while the audio clock keeps time", () => {
    expect(run(new ClockWatch(), { ms: 10_000, rate: 1 })).toBe("ok");
    // A slow device start or a hiccup is still time moving.
    expect(run(new ClockWatch(), { ms: 10_000, rate: 0.5 })).toBe("ok");
  });

  it("calls a clock that stands still a stall, after STALL_AFTER_MS and not before", () => {
    expect(run(new ClockWatch(), { ms: STALL_AFTER_MS - CHECK_EVERY_MS, rate: 0 })).toBe("ok");
    expect(run(new ClockWatch(), { ms: STALL_AFTER_MS + CHECK_EVERY_MS, rate: 0 })).toBe("stalled");
    expect(run(new ClockWatch(), { ms: STALL_AFTER_MS + CHECK_EVERY_MS, rate: 0.1 })).toBe("stalled");
  });

  it("calls a context that isn't running for that long not running", () => {
    expect(run(new ClockWatch(), { ms: STALL_AFTER_MS + CHECK_EVERY_MS, rate: 0, state: "suspended" })).toBe("not running");
    expect(run(new ClockWatch(), { ms: STALL_AFTER_MS + CHECK_EVERY_MS, rate: 0, state: "interrupted" })).toBe("not running");
  });

  it("judges nothing while she isn't meant to be sounding (between clips, after the end)", () => {
    expect(run(new ClockWatch(), { ms: 10_000, rate: 0, sounding: false })).toBe("ok");
  });

  it("starts again after a gap in sounding, so time before it never counts", () => {
    const watch = new ClockWatch();
    expect(run(watch, { ms: STALL_AFTER_MS - CHECK_EVERY_MS, rate: 0 })).toBe("ok");
    watch.step({ state: "running", ctxTime: 0, wallMs: STALL_AFTER_MS, sounding: false });
    expect(run(watch, { ms: STALL_AFTER_MS - CHECK_EVERY_MS, rate: 0, from: STALL_AFTER_MS + CHECK_EVERY_MS })).toBe("ok");
  });

  it("starts again after a late tick (the page itself was held), never blaming the voice for it", () => {
    const watch = new ClockWatch();
    watch.step({ state: "running", ctxTime: 0, wallMs: 0, sounding: true });
    // Ten seconds with no tick and no clock: the page was suspended, not her sound.
    expect(watch.step({ state: "running", ctxTime: 0, wallMs: MAX_TICK_GAP_MS + 10_000, sounding: true })).toBe("ok");
    expect(run(watch, { ms: 4000, rate: 1, from: MAX_TICK_GAP_MS + 10_000 + CHECK_EVERY_MS })).toBe("ok");
  });

  it("keeps judging after good stretches: a clock that stops later is caught too", () => {
    const watch = new ClockWatch();
    expect(run(watch, { ms: 6000, rate: 1 })).toBe("ok");
    expect(run(watch, { ms: STALL_AFTER_MS * 2, rate: 0, from: 6000 + CHECK_EVERY_MS, ctxFrom: 6 })).toBe("stalled");
  });
});

describe("starting a line again from where it was", () => {
  const starts = [
    { index: 0, at: 0.04 },
    { index: 1, at: 3.2 },
    { index: 2, at: 7.9 },
  ];

  it("goes back to the clip that was sounding", () => {
    expect(clipToReplay(starts, 5, 0)).toBe(1);
    expect(clipToReplay(starts, 9, 0)).toBe(2);
  });

  it("goes back to the first clip scheduled when nothing had sounded (the clock never moved)", () => {
    expect(clipToReplay(starts, 0, 0)).toBe(0);
    expect(clipToReplay([{ index: 3, at: 1.04 }], 1, 3)).toBe(3);
  });

  it("falls back to where it started when nothing was scheduled", () => {
    expect(clipToReplay([], 2, 4)).toBe(4);
  });

  it("starts a whole clip again a moment before what was heard, or from the top", () => {
    expect(replayOffset(0, 5)).toBe(0);
    expect(replayOffset(Number.NaN, 5)).toBe(0);
    expect(replayOffset(2, 5)).toBeCloseTo(1.7);
    // Heard nearly all of it: say it again whole rather than its last syllable.
    expect(replayOffset(4.98, 5)).toBe(0);
  });
});

describe("what the owner is told", () => {
  it("says it in plain words, from their side", () => {
    expect(VOICE_OUTPUT_LINE).toBe("I can't play my voice right now. Check your sound output.");
    expect(failureLine({ native: true, running: false })).toBe(VOICE_OUTPUT_LINE);
    expect(failureLine({ native: false, running: true })).toBe(VOICE_OUTPUT_LINE);
    // A browser whose sound is waiting for a tap: ask for the tap, not to check the speakers.
    expect(failureLine({ native: false, running: false })).toBe(VOICE_TAP_LINE);
  });

  it("logs why", () => {
    expect(stallReason("stalled", "running")).toBe("the audio clock stood still");
    expect(stallReason("not running", "interrupted")).toBe("sound stopped running (interrupted)");
    expect(stallReason("elsewhere", null)).toBe("her sound was on another output");
    expect(stallReason("output changed", null)).toBe("the sound output changed while she spoke");
  });

  it("reads the app's audioRoute message, checked", () => {
    expect(parseAudioRoute({ type: "audioRoute", reason: "output" })).toBe("output changed");
    expect(parseAudioRoute({ type: "audioRoute", reason: "wake" })).toBe("woke");
    expect(parseAudioRoute({ type: "audioRoute", reason: "elsewhere" })).toBe("elsewhere");
    expect(parseAudioRoute({ type: "audioRoute", reason: "silent" })).toBe("silent");
    expect(parseAudioRoute({ type: "audioRoute", reason: "nope" })).toBeNull();
    expect(parseAudioRoute({ type: "audioOutput", reason: "output" })).toBeNull();
    expect(parseAudioRoute(null)).toBeNull();
  });
});

/** A stand-in AudioContext: just enough for VoiceOutput. */
class FakeContext extends EventTarget {
  static made: FakeContext[] = [];
  static startsRunning = true;
  /** This one comes back on resume() whatever startsRunning says (an interrupted context). */
  resumable = false;
  state: ContextState = "suspended";
  sampleRate = 48000;
  currentTime = 0;
  destination = {};
  closed = false;
  constructor() {
    super();
    FakeContext.made.push(this);
    if (FakeContext.startsRunning) this.state = "running";
  }
  set(state: ContextState) {
    this.state = state;
    this.dispatchEvent(new Event("statechange"));
  }
  resume() {
    if (FakeContext.startsRunning || this.resumable) this.set("running");
    return Promise.resolve();
  }
  close() {
    this.closed = true;
    this.set("closed");
    return Promise.resolve();
  }
  createBuffer() {
    return {};
  }
  createBufferSource() {
    return { buffer: null, connect() {}, start() {} };
  }
}

function output(opts: { native?: boolean; clock?: { now: number } } = {}) {
  FakeContext.made = [];
  const clock = opts.clock ?? { now: 0 };
  return new VoiceOutput({ native: () => opts.native ?? true, now: () => clock.now, ctor: () => FakeContext as unknown as typeof AudioContext });
}

describe("VoiceOutput", () => {
  it("keeps one context while nothing goes wrong", async () => {
    FakeContext.startsRunning = true;
    const voice = output();
    const first = await voice.get();
    expect(await voice.get()).toBe(first);
    expect(FakeContext.made).toHaveLength(1);
  });

  it("makes a fresh one after it was interrupted, even when WebKit brings the old one back", async () => {
    FakeContext.startsRunning = true;
    const voice = output();
    const first = (await voice.get()) as unknown as FakeContext;
    first.set("interrupted");
    first.set("running");
    const second = (await voice.get()) as unknown as FakeContext;
    expect(second).not.toBe(first);
    expect(first.closed).toBe(true);
    expect(voice.staleReason).toBeNull();
  });

  it("makes a fresh one after the app says the output changed", async () => {
    FakeContext.startsRunning = true;
    const voice = output();
    const first = await voice.get();
    voice.markStale("output changed");
    expect(voice.wantsGesture).toBe(true);
    expect(await voice.get()).not.toBe(first);
  });

  it("gives two lines asking at once the same fresh context", async () => {
    FakeContext.startsRunning = true;
    const voice = output();
    await voice.get();
    voice.markStale("woke");
    const [a, b] = await Promise.all([voice.get(), voice.get()]);
    expect(a).toBe(b);
    expect(FakeContext.made).toHaveLength(2);
  });

  it("keeps the old one in a browser that won't start a new one without a tap", async () => {
    FakeContext.startsRunning = true;
    const voice = output({ native: false });
    const first = await voice.get();
    voice.markStale("output changed");
    FakeContext.startsRunning = false;
    const kept = await voice.get();
    expect(kept).toBe(first);
    expect(FakeContext.made.at(-1)?.closed).toBe(true);
    // Still marked: a tap later gets a fresh one.
    expect(voice.staleReason).toBe("output changed");
    FakeContext.startsRunning = true;
  });

  it("in a browser resumes an interrupted context rather than make one that needs a tap", async () => {
    FakeContext.startsRunning = true;
    const voice = output({ native: false });
    const first = (await voice.get()) as unknown as FakeContext;
    first.set("interrupted");
    FakeContext.startsRunning = false;
    first.resumable = true;
    expect(await voice.get()).toBe(first);
    expect(first.state).toBe("running");
    expect(FakeContext.made).toHaveLength(1);
    expect(voice.staleReason).toBeNull();
    FakeContext.startsRunning = true;
  });

  it("keeps and resumes the old one when a fresh one won't start and the old one can", async () => {
    FakeContext.startsRunning = true;
    const voice = output({ native: false });
    const first = (await voice.get()) as unknown as FakeContext;
    first.set("suspended");
    voice.markStale("output changed");
    FakeContext.startsRunning = false;
    first.resumable = true;
    const kept = await voice.get();
    expect(kept).toBe(first);
    expect(first.state).toBe("running");
    expect(FakeContext.made.at(-1)?.closed).toBe(true);
    FakeContext.startsRunning = true;
  });

  it("closes an unused context in the Mac app after a minute, never mid-line", async () => {
    FakeContext.startsRunning = true;
    const clock = { now: 0 };
    const voice = output({ clock });
    const ctx = (await voice.get()) as unknown as FakeContext;
    const done = voice.hold();
    clock.now = RETIRE_UNUSED_MS * 3;
    voice.retireIfUnused();
    expect(ctx.closed).toBe(false);
    done();
    clock.now += RETIRE_UNUSED_MS - 1;
    voice.retireIfUnused();
    expect(ctx.closed).toBe(false);
    clock.now += 1;
    voice.retireIfUnused();
    expect(ctx.closed).toBe(true);
    expect(voice.current).toBeNull();
    // The next line just makes a new one.
    expect(await voice.get()).not.toBe(ctx);
  });

  it("never closes one in a browser", async () => {
    FakeContext.startsRunning = true;
    const clock = { now: 0 };
    const voice = output({ native: false, clock });
    const ctx = (await voice.get()) as unknown as FakeContext;
    clock.now = RETIRE_UNUSED_MS * 10;
    voice.retireIfUnused();
    expect(ctx.closed).toBe(false);
  });
});

describe("watchClock", () => {
  afterEach(() => vi.useRealTimers());

  it("stops and reports at once when the context is closed under her", () => {
    vi.useFakeTimers();
    const ctx = { state: "running", currentTime: 0 } as unknown as AudioContext;
    const verdicts: string[] = [];
    watchClock(ctx, () => false, (verdict) => verdicts.push(verdict));
    vi.advanceTimersByTime(CHECK_EVERY_MS * 3);
    expect(verdicts).toEqual([]);
    (ctx as unknown as { state: string }).state = "closed";
    vi.advanceTimersByTime(CHECK_EVERY_MS * 10);
    expect(verdicts).toEqual(["not running"]);
    expect(vi.getTimerCount()).toBe(0);
  });
});
