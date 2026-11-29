import { visemesFor, type Visemes } from "./visemes.ts";

/** What a clip is: its line (for the dialogue box) and mood (for the face). */
export type ClipMeta = { text: string; emotion: string };

export type ClipOutcome = "played" | "end" | "missing" | "failed" | "stopped";

/**
 * Plays a reply's speech gaplessly while it is still rendering. Audio arrives
 * as raw 16-bit PCM pieces; each piece is scheduled to start exactly when the
 * previous one ends on the audio clock, across clip boundaries too.
 */
export class StreamPlayer {
  private readonly analyser: AnalyserNode;
  private readonly levels: Uint8Array<ArrayBuffer>;
  private readonly wave: Float32Array<ArrayBuffer>;
  private readonly sources = new Set<AudioBufferSourceNode>();
  private readonly abort = new AbortController();
  private nextStart = 0;
  private stopped = false;

  constructor(private readonly ctx: AudioContext) {
    this.analyser = ctx.createAnalyser();
    // ~43 ms at 48 kHz: long enough to find the voice's formants.
    this.analyser.fftSize = 2048;
    this.levels = new Uint8Array(new ArrayBuffer(this.analyser.fftSize));
    this.wave = new Float32Array(new ArrayBuffer(this.analyser.fftSize * 4));
    this.analyser.connect(ctx.destination);
  }

  /** Audio-clock time when everything scheduled so far finishes. */
  get endTime(): number {
    return this.nextStart;
  }

  /** Is audio sounding right now? */
  get sounding(): boolean {
    return !this.stopped && this.ctx.currentTime < this.nextStart;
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

  private schedule(buffer: AudioBuffer): number {
    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.analyser);
    // Right after the previous piece; if we ran dry, as soon as possible.
    const start = Math.max(this.nextStart, this.ctx.currentTime + 0.04);
    source.start(start);
    this.nextStart = start + buffer.duration;
    this.sources.add(source);
    source.onended = () => this.sources.delete(source);
    return start;
  }

  /**
   * Fetch one clip and schedule its audio as it streams in. `onStart` gets
   * the audio-clock time the clip will begin and its line and mood.
   */
  async playClip(url: string, onStart: (at: number, meta: ClipMeta) => void): Promise<ClipOutcome> {
    if (this.stopped) return "stopped";
    let res: Response;
    try {
      res = await fetch(url, { cache: "no-store", signal: this.abort.signal });
    } catch {
      return this.stopped ? "stopped" : "failed";
    }
    if (res.status === 404) return "missing";
    if (res.status === 204) return "end";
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
      let carry: Uint8Array | null = null;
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
        announce(this.schedule(buffer));
      }
      return announced ? "played" : "failed";
    } catch {
      return this.stopped ? "stopped" : announced ? "played" : "failed";
    }
  }

  /** Resolve once everything scheduled has finished playing (or playback stops). */
  async finished(): Promise<void> {
    while (!this.stopped && this.ctx.currentTime < this.nextStart) {
      const left = (this.nextStart - this.ctx.currentTime) * 1000;
      await new Promise((resolve) => setTimeout(resolve, Math.min(Math.max(left, 20), 250)));
    }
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
    this.analyser.disconnect();
  }
}
