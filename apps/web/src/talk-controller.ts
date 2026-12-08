import { MicError } from "./mic.ts";
import type { SubmitResult, TalkMode, TalkNotice, TalkPhase } from "./talk.ts";
import { createVad, type Vad } from "./vad.ts";
import { MAX_CLIP_SECONDS } from "./wav.ts";

/** Shorter than this is a slip of the finger, not speech. */
const MIN_SECONDS = 0.3;
/** Pause after a companion stops before listening resumes, so her last word isn't caught. */
export const REOPEN_MS = 350;

/** The part of a mic session the controller uses (see mic.ts). */
export type Mic = {
  readonly closed: boolean;
  readonly seconds: number;
  begin(onChunk: (level: number, ms: number) => void): void;
  finish(): Blob;
  drop(): void;
  close(): void;
};

export type TalkState = {
  phase: TalkPhase;
  mode: TalkMode;
  /** Sent, waiting for the words to come back. */
  transcribing: boolean;
  notice: TalkNotice | null;
  conversation: boolean;
  /** Conversation mode is holding the mic open (its light is on). */
  micHeld: boolean;
};

/** What the page says about itself; the controller decides when the mic may open. */
/** What a tap on the mic does. */
export type TapAction = "on" | "off" | "interrupt" | "cancel-clip" | "cancel" | "send";

export type TalkContext = {
  /** A thread is open and no reply is streaming. */
  canTalk: boolean;
  /** A companion is thinking or speaking, or about to. */
  busy: boolean;
  /** Something else has the screen (the menu). */
  paused: boolean;
  visible: boolean;
  /** The owner is typing a message: conversation mode stops listening until it's sent or cleared. */
  typing: boolean;
};

export type TalkDeps = {
  openMic: () => Promise<Mic>;
  /** Send the clip; call `heard` once the words are back. Abort `signal` to call it off. `held`: said while holding Space. */
  submit: (clip: Blob, heard: () => void, signal: AbortSignal, held?: boolean) => Promise<SubmitResult>;
  /** Runs inside the owner's tap or key press: stop her speech, unlock sound for the reply. */
  beforeListen: () => void;
  /** Input level 0..1 while listening, for the meter. */
  meter: (level: number) => void;
  createVad?: () => Vad;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
};

/**
 * The mic's state machine: the mic button turns conversation mode on and off
 * (hands-free: listens, sends on a pause, listens again after the reply), and
 * outside it Space can be held to say one thing. Every way a capture can end
 * early is here. No React or DOM, so the races are testable; useTalk wires it
 * to the page.
 */
export class TalkController {
  private state: TalkState = {
    phase: "idle",
    mode: "conversation",
    transcribing: false,
    notice: null,
    conversation: false,
    micHeld: false,
  };
  private ctx: TalkContext = { canTalk: false, busy: false, paused: false, visible: true, typing: false };
  private readonly listeners = new Set<() => void>();
  /** The mic recording right now. */
  private capture: Mic | null = null;
  /** Conversation mode's mic, held open while the mode is on. */
  private session: Mic | null = null;
  /** Bumped whenever a capture ends, so late callbacks from it do nothing. */
  private gen = 0;
  private holding = false;
  private sending: AbortController | null = null;
  private reopenTimer: unknown = null;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (id: unknown) => void;

  constructor(private readonly deps: TalkDeps) {
    this.setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = deps.clearTimer ?? ((id) => clearTimeout(id as ReturnType<typeof setTimeout>));
  }

  getState = (): TalkState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Is Space being held to talk? */
  get isHolding(): boolean {
    return this.holding;
  }

  setContext(next: Partial<TalkContext>) {
    const was = this.ctx;
    this.ctx = { ...this.ctx, ...next };
    if (this.ctx.paused && !was.paused) {
      // The menu opened: stop listening and let go of the mic until it closes.
      this.holding = false;
      this.cancel();
      this.closeSession();
    } else if (this.ctx.typing && !was.typing && this.state.conversation && this.isCapturing()) {
      // Typing instead: stop listening (the mic stays held) until the message is sent or cleared.
      this.cancel();
    }
    this.sync();
  }

  /** What tapping the mic does right now; the button's tooltip says the same. */
  tapAction(): TapAction {
    const { conversation, phase, transcribing, mode } = this.state;
    if (phase === "sending" && transcribing) return conversation ? "cancel-clip" : "cancel";
    if (!conversation) {
      if (phase === "listening" && mode === "hold") return "send";
      if (phase === "opening") return "cancel";
      return "on";
    }
    // She's speaking (her words are in, so the page could talk): cut in and listen.
    if (phase === "idle" && this.ctx.busy && this.ctx.canTalk && !this.ctx.paused) return "interrupt";
    return "off";
  }

  /**
   * The mic button. Off: conversation mode on. On: off again, except while
   * she's speaking (interrupt her and listen, still on) or while a clip is
   * being transcribed (call it off, still on). Off lets go of the mic but
   * leaves a clip that's already being answered. Outside conversation mode it
   * also ends a Space hold's capture.
   */
  tap() {
    const action = this.tapAction();
    if (action === "off") {
      this.stopAll();
      this.set({ notice: null });
      return;
    }
    if (action === "interrupt") {
      this.deps.beforeListen(); // stops her speech, inside the tap
      this.clearReopen();
      void this.start("conversation");
      return;
    }
    if (action === "cancel-clip") {
      this.abortSending(); // still on: listening comes back
      return;
    }
    const { phase, transcribing } = this.state;
    if (phase === "listening") void this.finish();
    else if (phase === "opening") this.cancel();
    else if (phase === "sending" && transcribing) this.abortSending();
    else if (!this.ctx.paused) this.conversationOn();
  }

  /** Is conversation mode on? Space doesn't talk then: the owner just talks. */
  get inConversation(): boolean {
    return this.state.conversation;
  }

  holdStart() {
    if (this.holding || this.state.conversation) return;
    if (this.state.phase !== "idle" || !this.ctx.canTalk || this.ctx.paused) return;
    this.holding = true;
    this.deps.beforeListen();
    void this.start("hold");
  }

  holdEnd() {
    if (!this.holding) return;
    this.holding = false;
    if (this.state.mode === "hold") void this.finish();
  }

  /** The window lost focus mid-hold: the key-up may never come, so throw the hold away. */
  holdLost() {
    if (!this.holding && !(this.state.mode === "hold" && this.isCapturing())) return;
    this.holding = false;
    this.cancel();
  }

  /** Escape. Returns whether there was anything to stop. */
  escape(): boolean {
    const active =
      this.isCapturing() || this.state.conversation || (this.state.phase === "sending" && this.state.transcribing);
    if (!active) return false;
    this.abortSending();
    this.stopAll();
    this.set({ notice: null });
    return true;
  }

  /** The tab was hidden or the page is going away. */
  hidden() {
    this.ctx = { ...this.ctx, visible: false };
    this.stopAll();
  }

  private conversationOn() {
    // While she's still thinking, listening waits for her. Otherwise it starts
    // now: inside the click, stop any speech (cutting in, like a tap while
    // she speaks) and unlock sound for the reply.
    const cutIn = this.ctx.busy && this.ctx.canTalk;
    if (!this.ctx.busy || cutIn) this.deps.beforeListen();
    this.set({ notice: null, conversation: true, mode: "conversation" });
    if (this.state.phase === "idle" && (this.mayListen() || (cutIn && !this.ctx.paused && !this.ctx.typing))) {
      this.clearReopen();
      void this.start("conversation");
    }
  }

  /** Conversation mode may listen now. */
  private mayListen() {
    const { busy, paused, canTalk, visible, typing } = this.ctx;
    return !busy && !paused && canTalk && visible && !typing;
  }

  dismissNotice() {
    this.set({ notice: null });
  }

  dispose() {
    this.gen += 1;
    this.sending?.abort();
    this.sending = null;
    this.capture?.close();
    this.session?.close();
    this.capture = null;
    this.session = null;
    this.clearTimers();
  }

  // ---- internals ----

  private isCapturing() {
    return this.state.phase === "opening" || this.state.phase === "listening";
  }

  private set(patch: Partial<TalkState>) {
    this.state = { ...this.state, ...patch, micHeld: this.session !== null };
    this.sync();
    for (const listener of this.listeners) listener();
  }

  private clearReopen() {
    if (this.reopenTimer !== null) {
      this.clearTimer(this.reopenTimer);
      this.reopenTimer = null;
    }
  }

  /**
   * Reopening the mic follows from the state. Conversation mode's mic is held
   * for as long as the mode is on (the button says so), never dropped on a
   * timer: reopening it outside a tap can bring back the browser's prompt.
   */
  private sync() {
    this.clearReopen();
    const { conversation, phase } = this.state;
    if (conversation && phase === "idle" && this.mayListen()) {
      this.reopenTimer = this.setTimer(() => {
        this.reopenTimer = null;
        void this.start("conversation");
      }, REOPEN_MS);
    }
  }

  private clearTimers() {
    if (this.reopenTimer !== null) this.clearTimer(this.reopenTimer);
    this.reopenTimer = null;
  }

  private setConversation(on: boolean) {
    if (!on) this.closeSession();
    this.set({ conversation: on });
  }

  /** Let go of conversation mode's mic (its light goes off). */
  private closeSession() {
    const session = this.session;
    if (!session) return;
    this.session = null;
    if (this.capture === session) {
      this.capture = null;
      this.gen += 1;
      this.deps.meter(0);
      if (this.isCapturing()) this.state = { ...this.state, phase: "idle" };
    }
    session.close();
    this.set({});
  }

  /** Done with a capture: keep conversation mode's mic open, close any other. */
  private release(mic: Mic) {
    if (mic !== this.session) mic.close();
  }

  private stopAll() {
    this.holding = false;
    this.cancel();
    this.setConversation(false);
  }

  private async start(mode: TalkMode) {
    if (this.state.phase !== "idle") return;
    const gen = ++this.gen;
    // "Didn't catch that" stays up while conversation mode listens again.
    const keep = mode === "conversation" && this.state.notice === "silence";
    this.set({ mode, phase: "opening", notice: keep ? "silence" : null });
    const vad = (this.deps.createVad ?? createVad)();
    const onChunk = (level: number, ms: number) => {
      if (gen !== this.gen) return;
      this.deps.meter(level);
      const event = vad.push(level, ms);
      if (this.capture && this.capture.seconds >= MAX_CLIP_SECONDS) {
        void this.finish();
        return;
      }
      if (this.state.mode !== "conversation") return;
      if (event === "end" || event === "max") void this.finish();
      if (event === "idle") {
        this.stopAll();
        this.set({ notice: "quiet" });
      }
    };
    try {
      // Conversation mode's open mic serves a tap or hold too.
      let mic = this.session && !this.session.closed ? this.session : null;
      if (!mic) {
        mic = await this.deps.openMic();
        if (gen !== this.gen) {
          mic.close(); // stopped while the mic was opening
          return;
        }
        if (this.state.conversation) this.session = mic;
      }
      mic.begin(onChunk);
      this.capture = mic;
      this.set({ phase: "listening" });
    } catch (error) {
      if (gen !== this.gen) return;
      this.set({ phase: "idle" });
      this.setConversation(false);
      this.set({ notice: error instanceof MicError && error.kind !== "failed" ? error.kind : "mic-failed" });
    }
  }

  /** Stop listening and throw the recording away. */
  private cancel() {
    this.gen += 1;
    const capture = this.capture;
    this.capture = null;
    if (capture) {
      capture.drop();
      this.release(capture);
    }
    this.deps.meter(0);
    if (this.isCapturing()) this.set({ phase: "idle" });
    else this.set({});
  }

  /** Call off a clip that is still being transcribed. */
  private abortSending() {
    if (this.state.phase !== "sending" || !this.state.transcribing || !this.sending) return;
    this.sending.abort();
    this.sending = null;
    this.set({ phase: "idle", transcribing: false, notice: null });
  }

  /** Stop listening and send what was said. */
  private async finish() {
    this.holding = false;
    const capture = this.capture;
    if (!capture) {
      // Released before the mic was even open.
      if (this.state.phase === "opening") {
        this.cancel();
        this.set({ notice: "too-short" });
      }
      return;
    }
    this.gen += 1;
    this.capture = null;
    this.deps.meter(0);
    const short = capture.seconds < MIN_SECONDS;
    const clip = capture.finish();
    this.release(capture);
    if (short) {
      this.set({ phase: "idle", notice: "too-short" });
      return;
    }
    const sending = new AbortController();
    this.sending = sending;
    const held = this.state.mode === "hold";
    this.set({ phase: "sending", transcribing: true });
    let result: SubmitResult;
    try {
      result = await this.deps.submit(
        clip,
        () => {
          if (this.sending === sending) this.set({ transcribing: false });
        },
        sending.signal,
        held,
      );
    } catch (error) {
      result = sending.signal.aborted
        ? "cancelled"
        : { reason: "failed", message: error instanceof Error ? error.message : String(error) };
    }
    // Called off: abortSending already put things back.
    if (sending.signal.aborted || this.sending !== sending) return;
    this.sending = null;
    this.set({ phase: "idle", transcribing: false });
    if (result === "replied" || result === "cancelled") {
      this.set({ notice: null });
    } else if (result === "silence") {
      this.set({ notice: "silence" });
    } else if (result === "turn-failed") {
      this.setConversation(false);
      this.set({ notice: null });
    } else {
      this.setConversation(false);
      this.set({ notice: result.reason });
    }
  }
}
