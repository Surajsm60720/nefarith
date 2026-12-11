import { concat, downsample, encodeWav, MAX_CLIP_SECONDS, rms, SPEECH_RATE } from "./wav.ts";

/** Why the mic couldn't open, in the owner's terms. */
export type MicFailure = "denied" | "no-mic" | "unsupported" | "failed";

export class MicError extends Error {
  constructor(readonly kind: MicFailure, message: string) {
    super(message);
  }
}

/** Longest wait for audio setup once the browser has handed over the mic. */
const SETUP_TIMEOUT_MS = 5000;

// Posts ~1024-sample chunks (about 21 ms at 48 kHz) to the page.
const WORKLET = `
class Capture extends AudioWorkletProcessor {
  constructor() { super(); this.buf = new Float32Array(1024); this.n = 0; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) {
      for (let i = 0; i < ch.length; i++) {
        this.buf[this.n++] = ch[i];
        if (this.n === this.buf.length) { this.port.postMessage(this.buf); this.buf = new Float32Array(1024); this.n = 0; }
      }
    }
    return true;
  }
}
registerProcessor("nef-capture", Capture);
`;

function failureFor(error: unknown): MicError {
  const name = error && typeof error === "object" && "name" in error ? String(error.name) : "";
  if (name === "NotAllowedError" || name === "SecurityError") return new MicError("denied", "Mic blocked");
  if (name === "NotFoundError" || name === "OverconstrainedError" || name === "NotReadableError") {
    return new MicError("no-mic", "No mic");
  }
  return new MicError("failed", error instanceof Error ? error.message : String(error));
}

/**
 * Open the mic. Nothing is recorded until `begin`. Tap and hold open a
 * session per capture and close it after, so the mic light is off between
 * them; conversation mode keeps one session open and gates recording on and
 * off, so the mic is ready the moment a companion stops speaking.
 */
export async function openMic(): Promise<MicSession> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new MicError("unsupported", "This browser can't use the mic here");
  }
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    });
  } catch (error) {
    throw failureFor(error);
  }
  const Ctx = window.AudioContext || (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  const ctx = new Ctx();
  let timer = 0;
  // Audio setup can stall (a suspended context, a worklet that never loads);
  // give up and let go of the mic rather than leave it on with nothing listening.
  const stalled = new Promise<never>((_, reject) => {
    timer = window.setTimeout(() => reject(new MicError("failed", "The mic didn't start")), SETUP_TIMEOUT_MS);
  });
  const setup = (async () => {
    if (ctx.state === "suspended") await ctx.resume();
    const session = new MicSession(stream, ctx);
    await session.connect();
    return session;
  })();
  try {
    return await Promise.race([setup, stalled]);
  } catch (error) {
    stream.getTracks().forEach((track) => track.stop());
    void ctx.close().catch(() => undefined);
    // A setup that finishes after we gave up has nothing left to hold.
    void setup.then((late) => late.close(), () => undefined);
    throw error instanceof MicError ? error : failureFor(error);
  } finally {
    window.clearTimeout(timer);
  }
}

type OnChunk = (level: number, ms: number) => void;

export class MicSession {
  private chunks: Float32Array[] = [];
  private samples = 0;
  private onChunk: OnChunk | null = null;
  private nodes: AudioNode[] = [];
  closed = false;

  constructor(
    private readonly stream: MediaStream,
    private readonly ctx: AudioContext,
  ) {}

  /** Is something being recorded right now? */
  get recording(): boolean {
    return this.onChunk !== null;
  }

  /** Seconds recorded since `begin`. */
  get seconds(): number {
    return this.samples / this.ctx.sampleRate;
  }

  async connect() {
    const source = this.ctx.createMediaStreamSource(this.stream);
    // Capture nodes only run when wired to the output; a muted gain keeps the mic out of the speakers.
    const mute = this.ctx.createGain();
    mute.gain.value = 0;
    mute.connect(this.ctx.destination);
    this.nodes = [source, mute];
    if (this.ctx.audioWorklet && typeof AudioWorkletNode !== "undefined") {
      const url = URL.createObjectURL(new Blob([WORKLET], { type: "text/javascript" }));
      try {
        await this.ctx.audioWorklet.addModule(url);
      } finally {
        URL.revokeObjectURL(url);
      }
      const node = new AudioWorkletNode(this.ctx, "nef-capture", { numberOfInputs: 1, numberOfOutputs: 1 });
      node.port.onmessage = (event: MessageEvent<Float32Array>) => this.take(event.data);
      source.connect(node).connect(mute);
      this.nodes.push(node);
      return;
    }
    // Older browsers: the deprecated ScriptProcessor still works everywhere.
    const node = this.ctx.createScriptProcessor(2048, 1, 1);
    node.onaudioprocess = (event) => this.take(new Float32Array(event.inputBuffer.getChannelData(0)));
    source.connect(node).connect(mute);
    this.nodes.push(node);
  }

  /**
   * Start recording. `onChunk` gets each chunk's loudness and length in ms. With `keepMs`, only the last
   * that much is kept (watching for the owner to talk over her); `continueWith` then keeps the rest.
   */
  begin(onChunk: OnChunk, options: { keepMs?: number } = {}) {
    this.chunks = [];
    this.samples = 0;
    this.keepSamples = options.keepMs ? Math.ceil((options.keepMs / 1000) * this.ctx.sampleRate) : null;
    this.onChunk = onChunk;
  }

  /** Keep recording everything from here, with what the rolling window holds as its start. */
  continueWith(onChunk: OnChunk) {
    if (this.closed) return;
    this.keepSamples = null;
    this.onChunk = onChunk;
  }

  private keepSamples: number | null = null;

  private take(chunk: Float32Array) {
    const onChunk = this.onChunk;
    if (this.closed || !onChunk) return;
    // Past the voice server's limit, keep the meter moving but stop recording.
    if (this.samples < this.ctx.sampleRate * MAX_CLIP_SECONDS) {
      this.chunks.push(chunk);
      this.samples += chunk.length;
    }
    if (this.keepSamples !== null) {
      while (this.chunks.length > 1 && this.samples - this.chunks[0]!.length >= this.keepSamples) this.samples -= this.chunks.shift()!.length;
    }
    onChunk(rms(chunk), (chunk.length / this.ctx.sampleRate) * 1000);
  }

  /** Stop recording and return what was said as a 16 kHz mono WAV. The mic stays open. */
  finish(): Blob {
    const rate = this.ctx.sampleRate;
    const chunks = this.chunks;
    this.drop();
    const audio = downsample(concat(chunks).subarray(0, rate * MAX_CLIP_SECONDS), rate, SPEECH_RATE);
    return new Blob([encodeWav(audio, SPEECH_RATE)], { type: "audio/wav" });
  }

  /** Stop recording and throw it away. The mic stays open. */
  drop() {
    this.onChunk = null;
    this.keepSamples = null;
    this.chunks = [];
    this.samples = 0;
  }

  /** Release the mic: the browser's mic light goes off. */
  close() {
    if (this.closed) return;
    this.drop();
    this.closed = true;
    for (const node of this.nodes) node.disconnect();
    this.stream.getTracks().forEach((track) => track.stop());
    void this.ctx.close().catch(() => undefined);
  }
}
