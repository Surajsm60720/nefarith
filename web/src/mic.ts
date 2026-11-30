import { concat, downsample, encodeWav, rms, SPEECH_RATE } from "./wav.ts";

/** Why the mic couldn't open, in the owner's terms. */
export type MicFailure = "denied" | "no-mic" | "unsupported" | "failed";

export class MicError extends Error {
  constructor(readonly kind: MicFailure, message: string) {
    super(message);
  }
}

/** Longest clip the voice server takes. */
const MAX_SECONDS = 60;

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
 * Open the mic and start recording. `onChunk` gets each chunk's loudness and
 * length in ms (for the level meter and end-of-speech detection). Every
 * capture opens its own stream and closes it when done, so the browser's mic
 * light is off whenever we aren't listening.
 */
export async function openMic(onChunk: (level: number, ms: number) => void): Promise<MicCapture> {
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
  try {
    if (ctx.state === "suspended") await ctx.resume();
    const capture = new MicCapture(stream, ctx, onChunk);
    await capture.connect();
    return capture;
  } catch (error) {
    stream.getTracks().forEach((track) => track.stop());
    void ctx.close();
    throw failureFor(error);
  }
}

export class MicCapture {
  private readonly chunks: Float32Array[] = [];
  private samples = 0;
  private closed = false;
  private nodes: AudioNode[] = [];

  constructor(
    private readonly stream: MediaStream,
    private readonly ctx: AudioContext,
    private readonly onChunk: (level: number, ms: number) => void,
  ) {}

  /** Seconds recorded so far. */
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

  private take(chunk: Float32Array) {
    if (this.closed) return;
    // Past the voice server's limit, keep the meter moving but stop recording.
    if (this.samples < this.ctx.sampleRate * MAX_SECONDS) {
      this.chunks.push(chunk);
      this.samples += chunk.length;
    }
    this.onChunk(rms(chunk), (chunk.length / this.ctx.sampleRate) * 1000);
  }

  private close() {
    if (this.closed) return;
    this.closed = true;
    for (const node of this.nodes) node.disconnect();
    this.stream.getTracks().forEach((track) => track.stop());
    void this.ctx.close();
  }

  /** Stop and return what was said as a 16 kHz mono WAV. */
  finish(): Blob {
    const rate = this.ctx.sampleRate;
    this.close();
    const audio = downsample(concat(this.chunks).subarray(0, rate * MAX_SECONDS), rate, SPEECH_RATE);
    return new Blob([encodeWav(audio, SPEECH_RATE)], { type: "audio/wav" });
  }

  /** Stop and throw the recording away. */
  cancel() {
    this.close();
    this.chunks.length = 0;
  }
}
