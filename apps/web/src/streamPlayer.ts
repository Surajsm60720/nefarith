import type { ClipResult } from "./replyEnd.ts";
import { visemesFor, type Visemes } from "./visemes.ts";

/** What a clip is: its line (for the dialogue box) and mood (for the face). */
export type ClipMeta = { text: string; emotion: string };

/**
 * How a clip request came back: played; "end" (the hub said her speech is over); "pending" (the hub
 * stopped waiting while the reply was still being written: ask again); "missing" (no such reply);
 * "failed" (that clip couldn't be voiced: skip it); "unreachable" (no answer: ask again); "stopped".
 */
export type ClipOutcome = ClipResult;

/** Longest output latency counted when waiting for her last sound to leave the speakers. */
const MAX_OUTPUT_LATENCY = 0.5;

/** How far ahead a piece is scheduled when nothing is playing: quick to start. */
export const START_LEAD = 0.04;
/** After the first underrun, at least this much audio is queued before playing again. */
export const MIN_REBUFFER = 0.3;
/** ...and never more than this, so a pause stays a pause, not a hang. */
export const MAX_REBUFFER = 2;
/** Fade at any edge next to silence, so starting or stopping mid-wave doesn't click. */
export const FADE = 0.006;
/** Roughly how long the voice takes to say one character (measured ~65 ms). */
const SECONDS_PER_CHAR = 0.065;

/**
 * How much audio to queue before playing again after running dry. Rendering
 * at `rate` (audio seconds per wall second) with about `remaining` seconds of
 * the clip still to come, (1 - rate) × remaining is what keeps the rest
 * gapless; at least double the last lead, clamped to MIN..MAX_REBUFFER.
 */
export function rebufferLead(previous: number, rate: number | null, remaining: number | null): number {
  let lead = Math.max(MIN_REBUFFER, previous * 2);
  if (rate !== null && remaining !== null && rate < 1) lead = Math.max(lead, (1 - rate) * remaining);
  return Math.min(MAX_REBUFFER, lead);
}

/** Arrival of one clip's audio, to tell how fast it is rendering. */
type ClipArrival = { chars: number; first: number | null; firstSeconds: number; seconds: number };

/**
 * Plays a reply's speech gaplessly while it is still rendering. Audio arrives
 * as raw 16-bit PCM pieces; each piece is scheduled to start exactly when the
 * previous one ends on the audio clock, across clip boundaries too.
 *
 * The voice usually renders about twice as fast as it plays, so the first
 * piece starts almost at once. When it renders slower than real time (a long
 * session, an awkward sentence), a piece can arrive after the audio before it
 * has ended. The first time that happens the player stops racing: it waits
 * until a few hundred ms (up to two seconds, more the slower the render) are
 * queued, so the rest of the reply plays in long runs instead of stuttering at
 * every piece. Every edge next to silence fades over a few ms, so it never clicks.
 */
export class StreamPlayer {
  private readonly analyser: AnalyserNode;
  /** All speech passes through here, for the fades at gaps. */
  private readonly gain: GainNode;
  /** Her volume as a whole: turned down while the owner may be talking over her. After the analyser, so lip sync doesn't change. */
  private readonly volume: GainNode;
  private readonly levels: Uint8Array<ArrayBuffer>;
  private readonly wave: Float32Array<ArrayBuffer>;
  private readonly sources = new Set<AudioBufferSourceNode>();
  private readonly abort = new AbortController();
  private nextStart = 0;
  private stopped = false;
  /** Lead used when the audio has run dry: START_LEAD until the first underrun. */
  private lead = START_LEAD;
  private underruns = 0;
  /** Inside playClip: a gap now is a wait for audio, not the end of speech. */
  private streaming = false;
  /** Audio-clock time the pending fade-out at the end of what's queued begins, if any. */
  private fadeOutAt: number | null = null;
  private waiting = false;
  /** How many clips the hub said the reply had, from its end marker (null until then, or from an older hub). */
  clipCount: number | null = null;

  constructor(private readonly ctx: AudioContext) {
    this.analyser = ctx.createAnalyser();
    // ~43 ms at 48 kHz: long enough to find the voice's formants.
    this.analyser.fftSize = 2048;
    this.levels = new Uint8Array(new ArrayBuffer(this.analyser.fftSize));
    this.wave = new Float32Array(new ArrayBuffer(this.analyser.fftSize * 4));
    this.volume = ctx.createGain();
    this.volume.connect(ctx.destination);
    this.analyser.connect(this.volume);
    this.gain = ctx.createGain();
    this.gain.connect(this.analyser);
  }

  /** Underruns so far in this reply (each one queued more audio before going on). */
  get underrunCount(): number {
    return this.underruns;
  }

  /** The lead a piece gets when the audio has run dry. */
  get currentLead(): number {
    return this.lead;
  }

  /** A clip has been asked for and the hub hasn't answered yet (it holds the request until the clip exists). */
  get awaitingClip(): boolean {
    return this.waiting;
  }

  /** Audio-clock time when everything scheduled so far finishes. */
  get endTime(): number {
    return this.nextStart;
  }

  /**
   * Is she speaking right now? Also true while waiting for more of a clip
   * mid-reply, so the mouth closes (the analyser hears silence) rather than
   * freezing on its last shape.
   */
  get sounding(): boolean {
    if (this.stopped || this.nextStart === 0) return false;
    return this.ctx.currentTime < this.nextStart || this.streaming;
  }

  /** Loudness 0..1 of what is playing, for lip sync. */
  level(): number {
    this.analyser.getByteTimeDomainData(this.levels);
    let sum = 0;
    for (const value of this.levels) {
      const centered = (value - 128) / 128;
      sum += centered * centered;
    }
    return Math.min(1, Math.sqrt(sum / this.levels.length) * 4);
  }

  /** Mouth shape for what is sounding right now (formant-based; see visemes.ts). */
  mouth(): { open: number; shape: Visemes } {
    this.analyser.getFloatTimeDomainData(this.wave);
    return visemesFor(this.wave, this.ctx.sampleRate);
  }

  private schedule(buffer: AudioBuffer, arrival?: ClipArrival): number {
    const now = this.ctx.currentTime;
    const first = this.nextStart === 0;
    let start: number;
    if (first || this.nextStart >= now + START_LEAD) {
      // Right after the previous piece (or, for the first, as soon as possible).
      start = first ? now + this.lead : this.nextStart;
    } else {
      // Ran dry: rendering is behind real time. Queue more before going on.
      this.underruns += 1;
      this.lead = rebufferLead(this.lead, arrivalRate(arrival, now, buffer.duration), remainingSeconds(arrival));
      start = now + this.lead;
    }
    const end = start + buffer.duration;
    const gain = this.gain.gain;
    if (first || start > this.nextStart + 1e-4) {
      // After silence: fade in. (The fade-out before it is already scheduled.)
      gain.cancelScheduledValues(start);
      gain.setValueAtTime(0, start);
      gain.linearRampToValueAtTime(1, start + FADE);
    } else if (this.fadeOutAt !== null) {
      // Arrived in time: the fade-out at the old end isn't needed.
      gain.cancelScheduledValues(this.fadeOutAt);
      gain.setValueAtTime(1, Math.max(now, this.fadeOutAt));
    }
    // Fade out at the end of what's queued, in case nothing follows in time;
    // the next piece cancels it if it does.
    const fadeOut = Math.max(start + FADE, end - FADE);
    if (fadeOut < end) {
      gain.setValueAtTime(1, fadeOut);
      gain.linearRampToValueAtTime(0, end);
      this.fadeOutAt = fadeOut;
    } else {
      this.fadeOutAt = null;
    }

    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.gain);
    source.start(start);
    this.nextStart = end;
    this.sources.add(source);
    source.onended = () => this.sources.delete(source);
    return start;
  }

  /**
   * Fetch one clip and schedule its audio as it streams in. `onStart` gets
   * the audio-clock time the clip will begin and its line and mood.
   */
  async playClip(url: string, onStart: (at: number, meta: ClipMeta) => void, signal?: AbortSignal): Promise<ClipOutcome> {
    if (this.stopped) return "stopped";
    let res: Response;
    // `signal` gives up on this one request (the caller stopped waiting for it); stop() gives up on all.
    const request = new AbortController();
    const abort = () => request.abort();
    this.abort.signal.addEventListener("abort", abort);
    signal?.addEventListener("abort", abort);
    this.waiting = true;
    try {
      res = await fetch(url, { cache: "no-store", signal: request.signal });
    } catch {
      return this.stopped ? "stopped" : "unreachable";
    } finally {
      this.waiting = false;
      this.abort.signal.removeEventListener("abort", abort);
      signal?.removeEventListener("abort", abort);
    }
    if (res.status === 404) return "missing";
    if (res.status === 204) {
      if (res.headers.get("X-Nef-Speech-Pending") === "1") return "pending";
      const count = Number(res.headers.get("X-Nef-Clip-Count"));
      this.clipCount = res.headers.has("X-Nef-Clip-Count") && Number.isInteger(count) ? count : null;
      return "end";
    }
    // A proxy in front of the hub (vite in development) answering for a hub it can't reach: ask again.
    if ([502, 503, 504].includes(res.status) && !res.headers.has("X-Nef-Clip-Failed")) return "unreachable";
    // A clip the hub couldn't voice (502, x-nef-clip-failed), or any other refusal: skip it.
    if (!res.ok || !res.body) return "failed";

    let text = "";
    try {
      text = decodeURIComponent(res.headers.get("X-Nef-Clip-Text") ?? "");
    } catch {
      text = "";
    }
    const meta: ClipMeta = { text, emotion: res.headers.get("X-Nef-Emotion") || "default" };
    const type = res.headers.get("content-type") ?? "";
    let announced = false;
    const announce = (at: number) => {
      if (announced) return;
      announced = true;
      onStart(at, meta);
    };

    try {
      if (!type.startsWith("audio/pcm")) {
        // Cloud voices send a whole file.
        const buffer = await this.ctx.decodeAudioData(await res.arrayBuffer());
        if (this.stopped) return "stopped";
        announce(this.schedule(buffer));
        return "played";
      }
      const rate = Number(res.headers.get("X-Nef-Sample-Rate")) || 24000;
      const reader = res.body.getReader();
      const arrival: ClipArrival = { chars: text.length, first: null, firstSeconds: 0, seconds: 0 };
      let carry: Uint8Array | null = null;
      this.streaming = true;
      for (;;) {
        const { value, done } = await reader.read();
        if (this.stopped) return "stopped";
        if (done) break;
        if (!value?.length) continue;
        // Pieces can split a 16-bit sample; carry the odd byte over.
        let bytes = value;
        if (carry) {
          bytes = new Uint8Array(carry.length + value.length);
          bytes.set(carry);
          bytes.set(value, carry.length);
          carry = null;
        }
        if (bytes.length % 2) {
          carry = bytes.slice(bytes.length - 1);
          bytes = bytes.subarray(0, bytes.length - 1);
        }
        const count = bytes.length / 2;
        if (!count) continue;
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        const buffer = this.ctx.createBuffer(1, count, rate);
        const channel = buffer.getChannelData(0);
        for (let i = 0; i < count; i += 1) channel[i] = view.getInt16(i * 2, true) / 32768;
        announce(this.schedule(buffer, arrival));
        if (arrival.first === null) {
          arrival.first = this.ctx.currentTime;
          arrival.firstSeconds = buffer.duration;
        }
        arrival.seconds += buffer.duration;
      }
      return announced ? "played" : "failed";
    } catch {
      return this.stopped ? "stopped" : announced ? "played" : "failed";
    } finally {
      this.streaming = false;
    }
  }

  /**
   * Resolve once everything scheduled has finished playing (or playback stops): out of the speakers,
   * not just rendered, so the output latency is waited out too.
   */
  async finished(): Promise<void> {
    const latency = outputLatency(this.ctx);
    while (!this.stopped && this.ctx.currentTime < this.nextStart + latency) {
      const left = (this.nextStart + latency - this.ctx.currentTime) * 1000;
      await new Promise((resolve) => setTimeout(resolve, Math.min(Math.max(left, 20), 250)));
    }
  }

  /** Turn her down to `level` (0..1) or back to full, over a moment so it doesn't click. */
  duck(level: number) {
    if (this.stopped) return;
    const now = this.ctx.currentTime;
    const param = this.volume.gain;
    param.cancelScheduledValues(now);
    param.setValueAtTime(param.value, now);
    param.linearRampToValueAtTime(Math.min(1, Math.max(0, level)), now + 0.08);
  }

  /** Stop now: silence everything scheduled and abandon downloads. */
  stop() {
    if (this.stopped) return;
    this.stopped = true;
    this.abort.abort();
    for (const source of this.sources) {
      try {
        source.stop();
      } catch {
        // already ended
      }
      source.disconnect();
    }
    this.sources.clear();
    this.gain.disconnect();
    this.analyser.disconnect();
    this.volume.disconnect();
  }
}

/**
 * Audio seconds arriving per second of wall time since the clip's first piece
 * (not counting that piece: it can come in a burst of audio rendered before it
 * was asked for), including the piece arriving `now`. Null until there's a
 * quarter second to judge by.
 */
function arrivalRate(arrival: ClipArrival | undefined, now: number, current: number): number | null {
  if (!arrival || arrival.first === null) return null;
  const elapsed = now - arrival.first;
  if (elapsed < 0.25) return null;
  return (arrival.seconds - arrival.firstSeconds + current) / elapsed;
}

/** Seconds from the audio clock to the speakers (where the browser says), capped. */
export function outputLatency(ctx: BaseAudioContext): number {
  const audio = ctx as BaseAudioContext & { outputLatency?: number; baseLatency?: number };
  const seconds = audio.outputLatency || audio.baseLatency || 0;
  return Number.isFinite(seconds) ? Math.min(MAX_OUTPUT_LATENCY, Math.max(0, seconds)) : 0;
}

/** About how much of the clip is still to come, from its text; null without text. */
function remainingSeconds(arrival: ClipArrival | undefined): number | null {
  if (!arrival || !arrival.chars) return null;
  return Math.max(0, arrival.chars * SECONDS_PER_CHAR - arrival.seconds);
}
