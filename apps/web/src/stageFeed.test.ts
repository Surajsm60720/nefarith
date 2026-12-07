import { describe, expect, it } from "vitest";
import { capFrameRate, decodePcm16, FEED_RATE, MouthFeed } from "./stageFeed.ts";

function pcm16Base64(values: number[]): string {
  const bytes = new Uint8Array(values.length * 2);
  values.forEach((value, i) => {
    const int = Math.max(-32768, Math.min(32767, Math.round(value * 32768)));
    bytes[i * 2] = int & 0xff;
    bytes[i * 2 + 1] = (int >> 8) & 0xff;
  });
  return btoa(String.fromCharCode(...bytes));
}

/** A voiced-ish tone: a 220 Hz buzz with an "ah"-like resonance around 800 Hz. */
function voice(count: number, gain = 0.3): Float32Array {
  const out = new Float32Array(count);
  for (let i = 0; i < count; i += 1) {
    const t = i / FEED_RATE;
    out[i] = gain * (0.6 * Math.sin(2 * Math.PI * 220 * t) + 0.4 * Math.sin(2 * Math.PI * 880 * t));
  }
  return out;
}

describe("decodePcm16", () => {
  it("reads little-endian signed samples", () => {
    const decoded = decodePcm16(pcm16Base64([0, 0.5, -0.5, -1]));
    expect(decoded.length).toBe(4);
    expect(decoded[0]).toBe(0);
    expect(decoded[1]).toBeCloseTo(0.5, 3);
    expect(decoded[2]).toBeCloseTo(-0.5, 3);
    expect(decoded[3]).toBe(-1);
  });

  it("is empty for anything malformed", () => {
    expect(decodePcm16("not base64 !!").length).toBe(0);
    expect(decodePcm16("").length).toBe(0);
  });
});

describe("MouthFeed", () => {
  it("is silent before any audio and when too little arrived", () => {
    const feed = new MouthFeed();
    expect(feed.frame(0)).toEqual({ amp: 0 });
    feed.push(voice(100), 0);
    expect(feed.frame(10)).toEqual({ amp: 0 });
  });

  it("opens the mouth while voice arrives", () => {
    const feed = new MouthFeed();
    feed.push(voice(640), 0);
    feed.push(voice(640), 40);
    const frame = feed.frame(50);
    expect(frame.amp).toBeGreaterThan(0.3);
    expect(frame.mouth?.open).toBeGreaterThan(0.5);
  });

  it("closes when the audio stops", () => {
    const feed = new MouthFeed();
    feed.push(voice(1280), 0);
    expect(feed.frame(20).mouth?.open).toBeGreaterThan(0);
    expect(feed.frame(400)).toEqual({ amp: 0 });
  });

  it("stays closed through quiet audio", () => {
    const feed = new MouthFeed();
    feed.push(new Float32Array(1280), 0);
    const frame = feed.frame(20);
    expect(frame.amp).toBe(0);
    expect(frame.mouth?.open ?? 0).toBe(0);
  });

  it("keeps only the last half second", () => {
    const feed = new MouthFeed();
    // Two seconds at once: loud then quiet. Only the quiet end is kept, so the mouth stays shut.
    const long = new Float32Array(FEED_RATE * 2);
    long.set(voice(FEED_RATE), 0);
    feed.push(long, 0);
    expect(feed.frame(5).mouth?.open ?? 0).toBe(0);
  });

  it("reads close behind the newest audio, not from the start", () => {
    const feed = new MouthFeed();
    // Loud for a while, then a steady stream of silence: the mouth follows the silence soon.
    feed.push(voice(1600), 0);
    feed.frame(0);
    for (let t = 40; t <= 200; t += 40) feed.push(new Float32Array(640), t);
    expect(feed.frame(200).mouth?.open ?? 0).toBe(0);
  });

  it("clear forgets everything", () => {
    const feed = new MouthFeed();
    feed.push(voice(1280), 0);
    feed.clear();
    expect(feed.frame(10)).toEqual({ amp: 0 });
  });
});

describe("capFrameRate", () => {
  function fakeWindow() {
    let id = 0;
    const queue = new Map<number, FrameRequestCallback>();
    const win = {
      requestAnimationFrame: (cb: FrameRequestCallback) => {
        id += 1;
        queue.set(id, cb);
        return id;
      },
      cancelAnimationFrame: (n: number) => {
        queue.delete(n);
      },
    };
    const vsync = (time: number) => {
      const due = [...queue.values()];
      queue.clear();
      for (const cb of due) cb(time);
    };
    return { win, vsync };
  }

  it("runs at most `fps` frames a second on a faster display", () => {
    const { win, vsync } = fakeWindow();
    capFrameRate(win, 30);
    let frames = 0;
    const loop = () => {
      frames += 1;
      win.requestAnimationFrame(loop);
    };
    win.requestAnimationFrame(loop);
    for (let t = 0; t < 1000; t += 1000 / 60) vsync(t);
    expect(frames).toBeGreaterThanOrEqual(29);
    expect(frames).toBeLessThanOrEqual(31);
  });

  it("runs every caller on the same frame", () => {
    const { win, vsync } = fakeWindow();
    capFrameRate(win, 30);
    const seen: number[] = [];
    win.requestAnimationFrame((t) => seen.push(t));
    win.requestAnimationFrame((t) => seen.push(t));
    vsync(100);
    expect(seen).toEqual([100, 100]);
  });

  it("cancels with the ids it hands out, even after deferring", () => {
    const { win, vsync } = fakeWindow();
    capFrameRate(win, 30);
    let ran = 0;
    win.requestAnimationFrame(() => (ran += 1));
    vsync(0);
    const id = win.requestAnimationFrame(() => (ran += 1));
    vsync(16); // too soon: deferred
    win.cancelAnimationFrame(id);
    vsync(40);
    expect(ran).toBe(1);
  });
});
