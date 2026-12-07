import { loudness, visemesFor, type Visemes } from "./visemes.ts";

/**
 * Lip sync for the stage-only page (`stage.html`), whose voice plays somewhere
 * else (the iPhone app's native player). The app sends what it plays as 16 kHz
 * mono PCM every few tens of milliseconds; the page keeps the last half second
 * and, on each of its own frames, reads a short window just behind the newest
 * sample and runs the same viseme analysis the web player does.
 */

export const FEED_RATE = 16_000;
/** Half a second of audio. */
const RING = 8_000;
/** ~40 ms, about what the web player's analyser looks at. */
const WINDOW = 640;
/** The read point never trails the newest sample by more than this (75 ms). */
const MAX_LAG = 1_200;
/** No new audio for this long: she has stopped, the mouth closes. */
const STALE_MS = 160;

export type MouthFrame = { amp: number; mouth?: { open: number; shape: Visemes } };

const SILENT: MouthFrame = { amp: 0 };

/** Base64 little-endian Int16 PCM → floats in -1..1. Anything malformed is empty. */
export function decodePcm16(base64: string): Float32Array {
  let binary: string;
  try {
    binary = atob(base64);
  } catch {
    return new Float32Array(0);
  }
  const count = binary.length >> 1;
  const out = new Float32Array(count);
  for (let i = 0; i < count; i += 1) {
    const lo = binary.charCodeAt(i * 2);
    const hi = binary.charCodeAt(i * 2 + 1);
    let value = (hi << 8) | lo;
    if (value >= 0x8000) value -= 0x10000;
    out[i] = value / 32768;
  }
  return out;
}

export class MouthFeed {
  private readonly ring = new Float32Array(RING);
  private readonly window = new Float32Array(WINDOW);
  /** Samples written since the start. */
  private written = 0;
  /** Where the mouth is reading, in the same count. */
  private head = 0;
  private lastFeed = -Infinity;
  private lastFrame = -Infinity;

  /** New audio, as it plays. `now` is in milliseconds (performance.now()). */
  push(samples: Float32Array, now: number) {
    if (!samples.length) return;
    const start = samples.length > RING ? samples.length - RING : 0;
    for (let i = start; i < samples.length; i += 1) {
      this.ring[this.written % RING] = samples[i]!;
      this.written += 1;
    }
    // After a pause, start reading this batch from its beginning.
    if (now - this.lastFeed > STALE_MS) this.head = Math.max(0, this.written - (samples.length - start));
    this.lastFeed = now;
  }

  clear() {
    this.written = 0;
    this.head = 0;
    this.lastFeed = -Infinity;
  }

  /** How open the mouth is and its vowel shape right now; silent when the audio has stopped. */
  frame(now: number): MouthFrame {
    const dt = Number.isFinite(this.lastFrame) ? Math.max(0, now - this.lastFrame) : 0;
    this.lastFrame = now;
    if (now - this.lastFeed > STALE_MS || this.written < WINDOW) return SILENT;
    // Play the buffer out in real time, never ahead of what arrived and never far behind it.
    this.head = Math.min(this.written, Math.max(this.head + (dt * FEED_RATE) / 1000, this.written - MAX_LAG));
    const end = Math.max(WINDOW, Math.floor(this.head));
    for (let i = 0; i < WINDOW; i += 1) this.window[i] = this.ring[(end - WINDOW + i) % RING]!;
    const amp = Math.min(1, loudness(this.window) * 4);
    return { amp, mouth: visemesFor(this.window, FEED_RATE) };
  }
}

/**
 * Cap `requestAnimationFrame` at `fps` (the phone runs the stage at 30 to save
 * battery). Callbacks still get the frame's timestamp; cancelling works with
 * the ids this hands out.
 */
export function capFrameRate(target: Pick<Window, "requestAnimationFrame" | "cancelAnimationFrame">, fps: number) {
  const request = target.requestAnimationFrame.bind(target);
  const cancel = target.cancelAnimationFrame.bind(target);
  const interval = 1000 / fps;
  // Half a 120 Hz frame of slack, so 60 Hz vsyncs land on every other one.
  const slack = 4;
  let last = -Infinity;
  let nextId = 1;
  const pending = new Map<number, number>();
  target.requestAnimationFrame = (callback: FrameRequestCallback) => {
    const id = nextId++;
    const step = (time: number) => {
      // Everyone who asked runs on the same vsync; the frames in between are skipped.
      if (time !== last && time - last < interval - slack) {
        pending.set(id, request(step));
        return;
      }
      pending.delete(id);
      last = time;
      callback(time);
    };
    pending.set(id, request(step));
    return id;
  };
  target.cancelAnimationFrame = (id: number) => {
    const native = pending.get(id);
    if (native !== undefined) cancel(native);
    pending.delete(id);
  };
}
