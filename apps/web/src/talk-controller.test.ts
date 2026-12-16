import assert from "node:assert/strict";
import { describe, it } from "vitest";
import type { SubmitResult } from "./talk.ts";
import { REOPEN_MS, TalkController, type Mic, type TalkDeps } from "./talk-controller.ts";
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
  let interrupted = 0;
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
    beforeListen: () => {
      interrupted += 1;
    },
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
  controller.setContext({ canTalk: true, busy: false, paused: false, visible: true, typing: false });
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
  return { controller, mics, submitted, advance, state: () => controller.getState(), beforeListenCalls: () => interrupted };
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

  it("tells the hub a held clip was held, and a hands-free one wasn't (the camera takes only the first)", async () => {
    const held: (boolean | undefined)[] = [];
    const { controller, mics, advance } = setup({
      submit: async (_clip, heard, _signal, wasHeld) => {
        held.push(wasHeld);
        heard();
        return "replied";
      },
    });
    controller.holdStart();
    await tick();
    mics[0]!.feed(0.08, 1000);
    controller.holdEnd();
    await tick();
    controller.tap();
    await tick();
    speak(mics[1]!);
    await advance(3000);
    assert.deepEqual(held, [true, false]);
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
    controller.tap();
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
    speak(mics[0]!); // a pause sends it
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

  it("a turn limit (429) ends conversation mode with the hub's words, and doesn't try again", async () => {
    let sends = 0;
    const message = "Too many messages in a short time. Wait a moment and try again.";
    const { controller, mics, state, advance } = setup({
      submit: async () => {
        sends += 1;
        return { reason: "limit", message };
      },
    });
    controller.tap();
    await tick();
    speak(mics[0]!);
    await tick();
    await advance(60_000);
    assert.equal(sends, 1);
    assert.equal(state().phase, "idle");
    assert.equal(state().conversation, false);
    assert.equal(state().notice, "limit");
    assert.equal(state().noticeMessage, message);
    assert.equal(mics.length, 1);
  });

  it("tapping the mic while a Space clip is transcribed cancels it", async () => {
    let signal: AbortSignal | null = null;
    const { controller, mics, state } = setup({
      submit: (_clip, _h, s) => {
        signal = s;
        return deferred<SubmitResult>().promise;
      },
    });
    controller.holdStart();
    await tick();
    mics[0]!.feed(0.08, 600);
    controller.holdEnd();
    await tick();
    assert.equal(state().transcribing, true);
    controller.tap();
    assert.equal(signal!.aborted, true);
    assert.equal(state().phase, "idle");
    assert.equal(state().conversation, false);
  });

  it("once a Space clip's reply is under way, tapping the mic turns conversation on for after it", async () => {
    let heard: () => void = () => undefined;
    let signal: AbortSignal | null = null;
    const pending = deferred<SubmitResult>();
    const { controller, mics, advance, state } = setup({
      submit: (_clip, h, s) => {
        heard = h;
        signal = s;
        return pending.promise;
      },
    });
    controller.holdStart();
    await tick();
    mics[0]!.feed(0.08, 600);
    controller.holdEnd();
    await tick();
    heard(); // words are back; the turn is running
    controller.setContext({ busy: true });
    controller.tap();
    assert.equal(signal!.aborted, false);
    assert.equal(state().conversation, true);
    assert.equal(state().phase, "sending");
    pending.resolve("replied");
    await tick();
    controller.setContext({ busy: false });
    await advance(REOPEN_MS);
    assert.equal(state().phase, "listening");
  });

  it("hiding the tab stops everything", async () => {
    const { controller, mics, advance, state } = setup();
    controller.tap();
    await advance(REOPEN_MS);
    assert.equal(state().phase, "listening");
    controller.hidden();
    assert.equal(state().conversation, false);
    assert.equal(state().micHeld, false);
    assert.equal(mics[0]!.closed, true);
  });
});

describe("the mic button is conversation mode", () => {
  it("a tap while she speaks cuts her off and listens, and the mode stays on", async () => {
    const { controller, mics, submitted, advance, state, beforeListenCalls } = setup();
    controller.tap();
    await tick();
    speak(mics[0]!);
    await tick();
    assert.equal(submitted.length, 1);
    controller.setContext({ busy: true }); // her words are in; she's speaking
    await advance(REOPEN_MS * 2);
    assert.equal(controller.tapAction(), "interrupt");
    const before = beforeListenCalls();
    controller.tap();
    await tick();
    assert.equal(beforeListenCalls(), before + 1); // her speech is stopped inside the tap
    assert.equal(state().phase, "listening");
    assert.equal(state().conversation, true);
  });

  it("a tap while she's still thinking turns it off", async () => {
    const { controller, mics, state } = setup();
    controller.tap();
    await tick();
    speak(mics[0]!);
    await tick();
    controller.setContext({ busy: true, canTalk: false });
    assert.equal(controller.tapAction(), "off");
    controller.tap();
    assert.equal(state().conversation, false);
  });

  it("a tap while what you said is being caught calls that clip off and keeps listening", async () => {
    let signal: AbortSignal | null = null;
    const { controller, mics, advance, state } = setup({
      submit: (_clip, _heard, s) => {
        signal = s;
        return deferred<SubmitResult>().promise;
      },
    });
    controller.tap();
    await tick();
    speak(mics[0]!);
    await tick();
    assert.equal(state().transcribing, true);
    assert.equal(controller.tapAction(), "cancel-clip");
    controller.tap();
    assert.equal(signal!.aborted, true);
    assert.equal(state().conversation, true);
    await advance(REOPEN_MS);
    assert.equal(state().phase, "listening");
  });

  it("says what a tap does in each state", async () => {
    const { controller, state } = setup();
    assert.equal(controller.tapAction(), "on");
    controller.tap();
    await tick();
    assert.equal(state().phase, "listening");
    assert.equal(controller.tapAction(), "off");
  });

  it("one tap turns it on and listens straight away; another turns it off and lets go of the mic", async () => {
    const { controller, mics, submitted, state } = setup();
    controller.tap();
    await tick();
    assert.equal(state().conversation, true);
    assert.equal(state().phase, "listening");
    assert.equal(state().micHeld, true);
    controller.tap();
    assert.equal(state().conversation, false);
    assert.equal(state().phase, "idle");
    assert.equal(state().micHeld, false);
    assert.equal(mics[0]!.closed, true);
    assert.equal(submitted.length, 0);
  });

  it("turned on while she's speaking, it cuts in and listens", async () => {
    const { controller, state, beforeListenCalls } = setup();
    controller.setContext({ busy: true });
    controller.tap();
    await tick();
    assert.equal(beforeListenCalls(), 1);
    assert.equal(state().phase, "listening");
  });

  it("turned on while she's thinking, it listens once she's done", async () => {
    const { controller, advance, state } = setup();
    controller.setContext({ busy: true, canTalk: false });
    controller.tap();
    await advance(REOPEN_MS * 3);
    assert.equal(state().conversation, true);
    assert.equal(state().phase, "idle");
    controller.setContext({ busy: false, canTalk: true });
    await advance(REOPEN_MS);
    assert.equal(state().phase, "listening");
  });

  it("turned off while a clip is out, the clip is still answered but listening doesn't come back", async () => {
    let signal: AbortSignal | null = null;
    const pending = deferred<SubmitResult>();
    const { controller, mics, advance, state } = setup({
      submit: (_clip, heard, s) => {
        signal = s;
        heard();
        return pending.promise;
      },
    });
    controller.tap();
    await tick();
    speak(mics[0]!);
    await tick();
    assert.equal(state().phase, "sending");
    controller.tap();
    assert.equal(signal!.aborted, false);
    assert.equal(state().conversation, false);
    assert.equal(mics[0]!.closed, true);
    pending.resolve("replied");
    await advance(REOPEN_MS * 2);
    assert.equal(state().phase, "idle");
  });

  it("Space doesn't talk while it's on", async () => {
    const { controller, mics, state } = setup();
    controller.tap();
    await tick();
    speak(mics[0]!);
    await tick();
    controller.holdStart();
    assert.equal(controller.isHolding, false);
    assert.equal(controller.inConversation, true);
    assert.equal(state().mode, "conversation");
  });

  it("typing pauses listening, without sending, until the message is sent or cleared", async () => {
    const { controller, mics, submitted, advance, state } = setup();
    controller.tap();
    await tick();
    mics[0]!.feed(0.08, 400); // half a word when they start typing instead
    controller.setContext({ typing: true });
    assert.equal(state().phase, "idle");
    assert.equal(state().conversation, true);
    assert.equal(mics[0]!.closed, false); // held, for a quick return
    await advance(REOPEN_MS * 4);
    assert.equal(state().phase, "idle");
    assert.equal(submitted.length, 0);
    controller.setContext({ typing: false });
    await advance(REOPEN_MS);
    assert.equal(state().phase, "listening");
    assert.equal(mics.length, 1);
  });

  it("Escape turns it off", async () => {
    const { controller, state } = setup();
    controller.tap();
    await tick();
    assert.equal(controller.escape(), true);
    assert.equal(state().conversation, false);
    assert.equal(state().micHeld, false);
  });
});

describe("conversation mode", () => {
  it("keeps one mic open across turns, listening again only when the stage is quiet", async () => {
    const { controller, mics, submitted, advance, state } = setup();
    controller.tap();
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

  it("holds the mic through a long reply instead of dropping it on a timer", async () => {
    const { controller, mics, advance, state } = setup();
    controller.tap();
    await tick();
    speak(mics[0]!);
    await tick();
    controller.setContext({ busy: true, canTalk: false }); // a very long reply
    await advance(10 * 60_000);
    assert.equal(mics[0]!.closed, false);
    assert.equal(state().micHeld, true);
    controller.setContext({ busy: false, canTalk: true });
    await advance(REOPEN_MS);
    assert.equal(state().phase, "listening");
    assert.equal(mics.length, 1); // the same mic, no new prompt
  });

  it("a touch line stops the listen before anything's said, and listening comes back once it's done", async () => {
    const { controller, mics, submitted, advance, state } = setup();
    controller.tap();
    await advance(REOPEN_MS);
    assert.equal(state().phase, "listening");
    mics[0]!.feed(0.002, 400); // the room, nobody talking yet
    assert.equal(controller.holdForLine(), true);
    assert.equal(state().phase, "idle");
    assert.equal(state().conversation, true);
    assert.equal(mics[0]!.recording, false);
    // Her line plays for a while: the mic stays shut, however long.
    await advance(REOPEN_MS * 20);
    assert.equal(state().phase, "idle");
    controller.lineDone();
    await advance(REOPEN_MS);
    assert.equal(state().phase, "listening");
    assert.equal(mics.length, 1); // the same held mic
    assert.equal(submitted.length, 0); // nothing of the line was sent as the owner's words
  });

  it("a touch line while the owner is talking isn't said: their words go on being heard", async () => {
    const { controller, mics, submitted, state } = setup();
    controller.tap();
    await tick();
    mics[0]!.feed(0.002, 300);
    mics[0]!.feed(0.08, 600); // they've started
    assert.equal(controller.holdForLine(), false);
    assert.equal(state().phase, "listening");
    mics[0]!.feed(0.08, 400);
    mics[0]!.feed(0.002, 900);
    await tick();
    assert.equal(submitted.length, 1);
  });

  it("a touch line as the owner starts talking (not yet heard as speech) isn't said", async () => {
    const { controller, mics, state } = setup();
    controller.tap();
    await tick();
    mics[0]!.feed(0.002, 400);
    mics[0]!.feed(0.08, 60); // a word just begun: too short to count as speech yet
    assert.equal(controller.holdForLine(), false);
    assert.equal(state().phase, "listening");
    mics[0]!.feed(0.002, 600); // half a second of quiet: the line may go
    assert.equal(controller.holdForLine(), true);
    assert.equal(state().phase, "idle");
  });

  it("a touch line outside conversation mode holds nothing open", async () => {
    const { controller, advance, state } = setup();
    assert.equal(controller.holdForLine(), true);
    await advance(REOPEN_MS * 3);
    assert.equal(state().phase, "idle");
    controller.lineDone();
    await advance(REOPEN_MS * 3);
    assert.equal(state().phase, "idle");
    assert.equal(state().conversation, false);
  });

  it("closes a mic that opens after conversation mode was turned off", async () => {
    const opening = deferred<Mic>();
    const { controller, advance, state } = setup({ openMic: () => opening.promise });
    controller.tap();
    await advance(REOPEN_MS);
    assert.equal(state().phase, "opening");
    controller.tap();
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
    controller.tap();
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
    controller.tap();
    await advance(REOPEN_MS);
    mics[0]!.feed(0.002, 2100);
    assert.equal(state().notice, "quiet");
    assert.equal(state().conversation, false);
    assert.equal(mics[0]!.closed, true);
  });
});
