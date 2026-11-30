import assert from "node:assert/strict";
import { describe, it } from "vitest";
import type { SubmitResult } from "./talk.ts";
import { REOPEN_MS, SESSION_IDLE_MS, TalkController, type Mic, type TalkDeps } from "./talk-controller.ts";
import { createVad } from "./vad.ts";

/** A mic we drive by hand: `say` feeds loud chunks, `hush` quiet ones. */
class FakeMic implements Mic {
  closed = false;
  seconds = 0;
  private onChunk: ((level: number, ms: number) => void) | null = null;
  begin(onChunk: (level: number, ms: number) => void) {
    this.onChunk = onChunk;
    this.seconds = 0;
  }
  get recording() {
    return this.onChunk !== null;
  }
  feed(level: number, ms: number) {
    for (let t = 0; t < ms; t += 20) {
      if (!this.onChunk) return;
      this.seconds += 0.02;
      this.onChunk(level, 20);
    }
  }
  finish() {
    this.onChunk = null;
    return new Blob(["wav"]);
  }
  drop() {
    this.onChunk = null;
  }
  close() {
    this.onChunk = null;
    this.closed = true;
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A controller with a fake mic, scripted hub and hand-cranked timers. */
function setup(options: { openMic?: () => Promise<Mic>; submit?: TalkDeps["submit"] } = {}) {
  const mics: FakeMic[] = [];
  const submitted: Blob[] = [];
  const timers = new Map<number, { fn: () => void; at: number }>();
  let now = 0;
  let nextId = 1;
  const controller = new TalkController({
    openMic:
      options.openMic ??
      (async () => {
        const mic = new FakeMic();
        mics.push(mic);
        return mic;
      }),
    submit:
      options.submit ??
      (async (clip, heard) => {
        submitted.push(clip);
        heard();
        return "replied" as SubmitResult;
      }),
    beforeListen: () => undefined,
    meter: () => undefined,
    // Short timings so tests don't feed minutes of audio.
    createVad: () => createVad({ waitMs: 2000 }),
    setTimer: (fn, ms) => {
      const id = nextId++;
      timers.set(id, { fn, at: now + ms });
      return id;
    },
    clearTimer: (id) => timers.delete(id as number),
  });
  controller.setContext({ canTalk: true, busy: false, paused: false, visible: true });
  /** Move the clock on, running any timers that come due. */
  const advance = async (ms: number) => {
    now += ms;
    for (const [id, timer] of [...timers]) {
      if (timer.at <= now && timers.has(id)) {
        timers.delete(id);
        timer.fn();
      }
    }
    await tick();
  };
  return { controller, mics, submitted, advance, state: () => controller.getState() };
}

/** Room quiet, a sentence, then trailing silence. */
function speak(mic: FakeMic) {
  mic.feed(0.002, 300);
  mic.feed(0.08, 1000);
  mic.feed(0.002, 900);
}

describe("hold to talk", () => {
  it("sends on key-up", async () => {
    const { controller, mics, submitted, state } = setup();
    controller.holdStart();
    await tick();
    assert.equal(state().phase, "listening");
    mics[0]!.feed(0.08, 1000);
    controller.holdEnd();
    await tick();
    assert.equal(submitted.length, 1);
    assert.equal(mics[0]!.closed, true);
    assert.equal(controller.isHolding, false);
  });

  it("throws the hold away, unsent, when the window loses focus mid-hold", async () => {
    const { controller, mics, submitted, state } = setup();
    controller.holdStart();
    await tick();
    mics[0]!.feed(0.08, 2000);
    controller.holdLost(); // Cmd-Tab: the key-up never arrives
    await tick();
    assert.equal(state().phase, "idle");
    assert.equal(controller.isHolding, false);
    assert.equal(mics[0]!.closed, true);
    // Even past the clip limit nothing is sent.
    mics[0]!.feed(0.08, 1000);
    controller.holdEnd();
    await tick();
    assert.equal(submitted.length, 0);
  });

  it("releases a mic that finishes opening after the hold was let go", async () => {
    const opening = deferred<Mic>();
    const { controller, state } = setup({ openMic: () => opening.promise });
    controller.holdStart();
    controller.holdEnd(); // let go before the mic was ready
    assert.equal(state().notice, "too-short");
    const late = new FakeMic();
    opening.resolve(late);
    await tick();
    assert.equal(late.closed, true);
    assert.equal(state().phase, "idle");
  });
});

describe("pausing and stopping", () => {
  it("opening the menu stops listening and lets go of the mic", async () => {
    const { controller, mics, submitted, state } = setup();
    controller.tap();
    await tick();
    mics[0]!.feed(0.08, 500);
    controller.setContext({ paused: true });
    assert.equal(state().phase, "idle");
    assert.equal(mics[0]!.closed, true);
    assert.equal(submitted.length, 0);
  });

  it("Escape stops conversation mode even with the menu open", async () => {
    const { controller, advance, state } = setup();
    controller.toggleConversation();
    controller.setContext({ paused: true });
    await advance(REOPEN_MS);
    assert.equal(state().phase, "idle"); // paused: doesn't listen
    assert.equal(controller.escape(), true);
    assert.equal(state().conversation, false);
    assert.equal(controller.escape(), false); // nothing left to stop
  });

  it("Escape calls off a clip that is still being transcribed", async () => {
    let signal: AbortSignal | null = null;
    const pending = deferred<SubmitResult>();
    const { controller, mics, state } = setup({
      submit: (_clip, _heard, s) => {
        signal = s;
        return pending.promise;
      },
    });
    controller.tap();
    await tick();
    mics[0]!.feed(0.08, 600);
    controller.tap(); // send
    await tick();
    assert.equal(state().phase, "sending");
    assert.equal(state().transcribing, true);
    assert.equal(controller.escape(), true);
    assert.equal(signal!.aborted, true);
    assert.equal(state().phase, "idle");
    // A late answer for the called-off clip changes nothing.
    pending.resolve({ reason: "failed" });
    await tick();
    assert.equal(state().notice, null);
  });

  it("tapping the mic while transcribing cancels too, but not once the reply is under way", async () => {
    let heard: () => void = () => undefined;
    let signal: AbortSignal | null = null;
    const pending = deferred<SubmitResult>();
    const { controller, mics, state } = setup({
      submit: (_clip, h, s) => {
        heard = h;
        signal = s;
        return pending.promise;
      },
    });
    controller.tap();
    await tick();
    mics[0]!.feed(0.08, 600);
    controller.tap();
    await tick();
    heard(); // words are back; the turn is running
    controller.tap();
    assert.equal(signal!.aborted, false);
    assert.equal(state().phase, "sending");
    pending.resolve("replied");
    await tick();
    assert.equal(state().phase, "idle");
  });

  it("hiding the tab stops everything", async () => {
    const { controller, mics, advance, state } = setup();
    controller.toggleConversation();
    await advance(REOPEN_MS);
    assert.equal(state().phase, "listening");
    controller.hidden();
    assert.equal(state().conversation, false);
    assert.equal(state().micHeld, false);
    assert.equal(mics[0]!.closed, true);
  });
});

describe("conversation mode", () => {
  it("keeps one mic open across turns, listening again only when the stage is quiet", async () => {
    const { controller, mics, submitted, advance, state } = setup();
    controller.toggleConversation();
    await advance(REOPEN_MS);
    assert.equal(state().phase, "listening");
    assert.equal(state().micHeld, true);

    speak(mics[0]!); // silence ends it; nothing is tapped
    await tick();
    assert.equal(submitted.length, 1);
    // She answers: busy, so listening waits.
    controller.setContext({ busy: true });
    await advance(REOPEN_MS * 4);
    assert.equal(state().phase, "idle");
    assert.equal(mics[0]!.recording, false);
    assert.equal(mics[0]!.closed, false); // held, not recording

    controller.setContext({ busy: false });
    await advance(REOPEN_MS);
    assert.equal(state().phase, "listening");
    speak(mics[0]!);
    await tick();
    assert.equal(submitted.length, 2);
    assert.equal(mics.length, 1); // the same mic both times
  });

  it("lets go of the mic after a long stretch without listening", async () => {
    const { controller, mics, advance, state } = setup();
    controller.toggleConversation();
    await advance(REOPEN_MS);
    speak(mics[0]!);
    await tick();
    controller.setContext({ busy: true }); // a very long reply
    await advance(SESSION_IDLE_MS);
    assert.equal(mics[0]!.closed, true);
    assert.equal(state().micHeld, false);
    assert.equal(state().conversation, true);
    // Listening resumes with a fresh mic afterwards.
    controller.setContext({ busy: false });
    await advance(REOPEN_MS);
    assert.equal(state().phase, "listening");
    assert.equal(mics.length, 2);
  });

  it("closes a mic that opens after conversation mode was turned off", async () => {
    const opening = deferred<Mic>();
    const { controller, advance, state } = setup({ openMic: () => opening.promise });
    controller.toggleConversation();
    await advance(REOPEN_MS);
    assert.equal(state().phase, "opening");
    controller.toggleConversation();
    const late = new FakeMic();
    opening.resolve(late);
    await tick();
    assert.equal(late.closed, true);
    assert.equal(state().micHeld, false);
  });

  it("stops after a failure instead of looping, and keeps going after 'didn't catch that'", async () => {
    const results: SubmitResult[] = ["silence", { reason: "down" }];
    const { controller, mics, advance, state } = setup({
      submit: async () => results.shift()!,
    });
    controller.toggleConversation();
    await advance(REOPEN_MS);
    speak(mics[0]!);
    await tick();
    assert.equal(state().notice, "silence");
    await advance(REOPEN_MS);
    assert.equal(state().phase, "listening");
    speak(mics[0]!);
    await tick();
    assert.equal(state().notice, "down");
    assert.equal(state().conversation, false);
    assert.equal(mics[0]!.closed, true);
  });

  it("gives up after a quiet stretch and says so", async () => {
    const { controller, mics, advance, state } = setup();
    controller.toggleConversation();
    await advance(REOPEN_MS);
    mics[0]!.feed(0.002, 2100);
    assert.equal(state().notice, "quiet");
    assert.equal(state().conversation, false);
    assert.equal(mics[0]!.closed, true);
  });
});
