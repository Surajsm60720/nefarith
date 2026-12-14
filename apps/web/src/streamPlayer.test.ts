import assert from "node:assert/strict";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FADE, MAX_REBUFFER, MIN_REBUFFER, rebufferLead, START_LEAD, StreamPlayer } from "./streamPlayer.ts";

const RATE = 24_000;

type Event = { kind: "set" | "ramp"; value: number; time: number };

/** An AudioParam that keeps its automation, so tests can read the gain at any time. */
class FakeParam {
  value = 1;
  events: Event[] = [];
  setValueAtTime(value: number, time: number) {
    this.add({ kind: "set", value, time });
  }
  linearRampToValueAtTime(value: number, time: number) {
    this.add({ kind: "ramp", value, time });
  }
  cancelScheduledValues(time: number) {
    this.events = this.events.filter((event) => event.time < time);
  }
  private add(event: Event) {
    this.events.push(event);
    this.events.sort((a, b) => a.time - b.time);
  }
  /** The automated value at `time`, as Web Audio computes it. */
  at(time: number): number {
    let value = this.value;
    let from = { value, time: 0 };
    for (const event of this.events) {
      if (event.time <= time) {
        value = event.value;
        from = event;
        continue;
      }
      if (event.kind === "ramp") return from.value + ((event.value - from.value) * (time - from.time)) / (event.time - from.time);
      break;
    }
    return value;
  }
}

class FakeNode {
  connect() {}
  disconnect() {}
}

class FakeBuffer {
  readonly data: Float32Array;
  constructor(
    count: number,
    readonly sampleRate: number,
  ) {
    this.data = new Float32Array(count);
  }
  get duration() {
    return this.data.length / this.sampleRate;
  }
  getChannelData() {
    return this.data;
  }
}

class FakeSource extends FakeNode {
  buffer: FakeBuffer | null = null;
  startedAt = -1;
  onended: (() => void) | null = null;
  constructor(private readonly ctx: FakeContext) {
    super();
  }
  start(at: number) {
    this.startedAt = at;
    this.ctx.played.push({ start: at, end: at + this.buffer!.duration });
  }
  stop() {}
}

class FakeContext {
  currentTime = 0;
  readonly sampleRate = 48_000;
  readonly destination = new FakeNode();
  readonly played: { start: number; end: number }[] = [];
  gain: FakeParam | null = null;
  createAnalyser() {
    return Object.assign(new FakeNode(), { fftSize: 2048, getByteTimeDomainData() {}, getFloatTimeDomainData() {} });
  }
  createGain() {
    const gain = new FakeParam();
    this.gain = gain;
    return Object.assign(new FakeNode(), { gain });
  }
  createBufferSource() {
    return new FakeSource(this);
  }
  createBuffer(_channels: number, count: number, rate: number) {
    return new FakeBuffer(count, rate);
  }
}

/** A clip response whose PCM the test hands over piece by piece. */
function streamingClip(text: string) {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start: (c) => void (controller = c) });
  const response = new Response(body, {
    status: 200,
    headers: { "content-type": "audio/pcm", "X-Nef-Sample-Rate": String(RATE), "X-Nef-Clip-Text": encodeURIComponent(text) },
  });
  return {
    response,
    /** `seconds` of audio arrives. */
    push(seconds: number) {
      controller.enqueue(new Uint8Array(Math.round(seconds * RATE) * 2).fill(1));
    },
    end() {
      controller.close();
    },
  };
}

/** Let the player's read loop take what was pushed. */
async function settle() {
  for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

function setup(text = "A sentence that takes a while to say out loud, about six seconds or so, give or take.") {
  const ctx = new FakeContext();
  const clip = streamingClip(text);
  vi.stubGlobal("fetch", vi.fn(async () => clip.response));
  const player = new StreamPlayer(ctx as unknown as AudioContext);
  const starts: number[] = [];
  const done = player.playClip("/api/speech/x/0", (at) => starts.push(at));
  return { ctx, clip, player, starts, done };
}

/** Gaps between consecutive scheduled pieces, in seconds. */
function gaps(played: { start: number; end: number }[]) {
  return played.slice(1).map((piece, i) => piece.start - played[i]!.end);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("rebufferLead", () => {
  it("starts at the minimum, doubles, and stops at the maximum", () => {
    expect(rebufferLead(START_LEAD, null, null)).toBe(MIN_REBUFFER);
    expect(rebufferLead(MIN_REBUFFER, null, null)).toBeCloseTo(MIN_REBUFFER * 2);
    expect(rebufferLead(1.5, null, null)).toBe(MAX_REBUFFER);
  });

  it("queues enough to cover the rest of the clip at the measured rate", () => {
    // 75% of real time with 4 s left: 1 s of audio queued keeps it gapless.
    expect(rebufferLead(START_LEAD, 0.75, 4)).toBeCloseTo(1);
    // Fast enough: just the minimum.
    expect(rebufferLead(START_LEAD, 1.2, 4)).toBe(MIN_REBUFFER);
    // Very slow: capped.
    expect(rebufferLead(START_LEAD, 0.3, 20)).toBe(MAX_REBUFFER);
  });
});

describe("StreamPlayer", () => {
  it("starts as quickly as before and plays a fast render without gaps", async () => {
    const { ctx, clip, player, starts, done } = setup();
    ctx.currentTime = 1;
    clip.push(0.4);
    await settle();
    expect(starts).toEqual([1 + START_LEAD]);
    // Rendering twice as fast as it plays: each piece arrives long before it's needed.
    for (let i = 0; i < 6; i += 1) {
      ctx.currentTime += 0.2;
      clip.push(0.4);
      await settle();
    }
    clip.end();
    expect(await done).toBe("played");
    expect(player.underrunCount).toBe(0);
    for (const gap of gaps(ctx.played)) expect(gap).toBeCloseTo(0, 9);
    // Faded in at the very start, full volume in the middle, faded out at the end.
    const gain = ctx.gain!;
    expect(gain.at(1 + START_LEAD)).toBe(0);
    expect(gain.at(1 + START_LEAD + FADE)).toBe(1);
    const end = player.endTime;
    expect(gain.at(end - 1)).toBe(1);
    // No fade-out left between pieces that arrived in time.
    for (const piece of ctx.played.slice(0, -1)) expect(gain.at(piece.end - FADE / 2)).toBe(1);
    expect(gain.at(end)).toBe(0);
  });

  it("stops gapping at every piece once rendering falls behind real time", async () => {
    const { ctx, clip, player, done } = setup();
    ctx.currentTime = 1;
    clip.push(0.4);
    await settle();
    // Each 0.4 s piece now takes 0.55 s to render (~73% of real time), like the slow clips in the log.
    for (let i = 0; i < 20; i += 1) {
      ctx.currentTime += 0.55;
      clip.push(0.4);
      await settle();
    }
    clip.end();
    await done;
    const between = gaps(ctx.played);
    const silent = between.filter((gap) => gap > 1e-6);
    // Without rebuffering every one of the 20 pieces would follow a gap.
    expect(silent.length).toBeLessThanOrEqual(3);
    expect(player.underrunCount).toBe(silent.length);
    // After the first underrun, runs of pieces play back to back.
    const firstGap = between.findIndex((gap) => gap > 1e-6);
    expect(between[firstGap + 1]).toBeCloseTo(0, 9);
    expect(between[firstGap + 2]).toBeCloseTo(0, 9);
    expect(player.currentLead).toBeGreaterThanOrEqual(MIN_REBUFFER);
    expect(player.currentLead).toBeLessThanOrEqual(MAX_REBUFFER);
  });

  it("fades out before a gap and back in after it", async () => {
    const { ctx, clip, done } = setup();
    ctx.currentTime = 1;
    clip.push(0.4);
    await settle();
    // The next piece arrives after the first has finished.
    ctx.currentTime = 1.6;
    clip.push(0.4);
    await settle();
    clip.end();
    await done;
    const [first, second] = ctx.played;
    expect(second!.start).toBeGreaterThan(first!.end);
    expect(second!.start - ctx.currentTime).toBeGreaterThanOrEqual(MIN_REBUFFER - 1e-9);
    const gain = ctx.gain!;
    expect(gain.at(first!.end - FADE - 1e-4)).toBe(1);
    expect(gain.at(first!.end)).toBe(0);
    expect(gain.at(second!.start)).toBe(0);
    expect(gain.at(second!.start + FADE / 2)).toBeCloseTo(0.5);
    expect(gain.at(second!.start + FADE)).toBe(1);
  });

  it("reports the clip's real start when its first piece waits to rebuffer", async () => {
    const ctx = new FakeContext();
    const clips = [streamingClip("First line."), streamingClip("Second line.")];
    let call = 0;
    vi.stubGlobal("fetch", vi.fn(async () => clips[call++]!.response));
    const player = new StreamPlayer(ctx as unknown as AudioContext);
    const starts: number[] = [];
    ctx.currentTime = 1;
    const one = player.playClip("/a/0", (at) => starts.push(at));
    clips[0]!.push(0.3);
    await settle();
    clips[0]!.end();
    await one;
    // The next clip's audio comes after the first has played out.
    ctx.currentTime = 2;
    const two = player.playClip("/a/1", (at) => starts.push(at));
    clips[1]!.push(0.3);
    await settle();
    clips[1]!.end();
    await two;
    expect(starts[0]).toBeCloseTo(1 + START_LEAD);
    expect(starts[1]).toBeCloseTo(2 + MIN_REBUFFER);
    expect(ctx.played[1]!.start).toBeCloseTo(starts[1]!);
  });

  it("counts as speaking while it waits for more of a clip", async () => {
    const { ctx, clip, player, done } = setup();
    expect(player.sounding).toBe(false);
    ctx.currentTime = 1;
    clip.push(0.2);
    await settle();
    ctx.currentTime = 1.5; // the audio has run out, but the clip is still streaming
    expect(player.sounding).toBe(true);
    clip.end();
    await done;
    expect(player.sounding).toBe(false);
  });
});

describe("StreamPlayer: the end of her speech", () => {
  it("reads the hub's end marker and clip count, and tells a pending wait and an unreachable hub apart", async () => {
    const ctx = new FakeContext();
    const player = new StreamPlayer(ctx as unknown as AudioContext);
    const responses: (() => Promise<Response>)[] = [
      async () => new Response(null, { status: 204, headers: { "X-Nef-Speech-Pending": "1" } }),
      async () => {
        throw new TypeError("Load failed");
      },
      async () => new Response("{}", { status: 502, headers: { "X-Nef-Clip-Failed": "1" } }),
      async () => new Response(null, { status: 204, headers: { "X-Nef-Speech-End": "1", "X-Nef-Clip-Count": "3" } }),
    ];
    vi.stubGlobal("fetch", vi.fn(async () => responses.shift()!()));
    assert.equal(await player.playClip("/c/1", () => {}), "pending");
    assert.equal(await player.playClip("/c/1", () => {}), "unreachable");
    assert.equal(await player.playClip("/c/1", () => {}), "failed");
    assert.equal(player.clipCount, null);
    assert.equal(await player.playClip("/c/2", () => {}), "end");
    assert.equal(player.clipCount, 3);
  });

  it("a proxy's 502 for a hub it can't reach is an unreachable hub, not a clip to skip", async () => {
    const player = new StreamPlayer(new FakeContext() as unknown as AudioContext);
    const responses = [new Response("Bad Gateway", { status: 502 }), new Response("", { status: 504 }), new Response("{}", { status: 500 })];
    vi.stubGlobal("fetch", vi.fn(async () => responses.shift()!));
    assert.equal(await player.playClip("/c/1", () => {}), "unreachable");
    assert.equal(await player.playClip("/c/1", () => {}), "unreachable");
    assert.equal(await player.playClip("/c/1", () => {}), "failed");
  });

  it("an older hub's bare 204 is still the end", async () => {
    const player = new StreamPlayer(new FakeContext() as unknown as AudioContext);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 204 })));
    assert.equal(await player.playClip("/c/0", () => {}), "end");
    assert.equal(player.clipCount, null);
  });

  it("waits on a clip the hub is still rendering, and a caller can give up on that one request", async () => {
    const player = new StreamPlayer(new FakeContext() as unknown as AudioContext);
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise<Response>((_resolve, reject) => init.signal!.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")))),
      ),
    );
    const giveUp = new AbortController();
    const outcome = player.playClip("/c/1", () => {}, giveUp.signal);
    await settle();
    assert.equal(player.awaitingClip, true);
    giveUp.abort();
    assert.equal(await outcome, "unreachable");
    assert.equal(player.awaitingClip, false);
  });

  it("finishes only once the last audio has left the speakers (output latency counted)", async () => {
    const { ctx, clip, player, done } = setup();
    Object.assign(ctx, { outputLatency: 0.1 });
    clip.push(1);
    clip.end();
    assert.equal(await done, "played");
    const end = player.endTime;
    let finished = false;
    const waiting = player.finished().then(() => (finished = true));
    ctx.currentTime = end;
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(finished, false, "rendered, but not yet out of the speakers");
    ctx.currentTime = end + 0.1;
    await waiting;
    assert.equal(finished, true);
  });
});
