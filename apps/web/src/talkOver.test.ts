import assert from "node:assert/strict";
import { describe, it } from "vitest";
import type { InterruptPayload } from "./bargeIn.ts";
import type { SubmitResult } from "./talk.ts";
import { TalkController, type Mic } from "./talk-controller.ts";
import { createVad } from "./vad.ts";

/** A mic driven by hand, with mic.ts's rolling window and continueWith. */
class FakeMic implements Mic {
  closed = false;
  seconds = 0;
  keepMs: number | null = null;
  continued = 0;
  private onChunk: ((level: number, ms: number) => void) | null = null;
  begin(onChunk: (level: number, ms: number) => void, options: { keepMs?: number } = {}) {
    this.onChunk = onChunk;
    this.seconds = 0;
    this.keepMs = options.keepMs ?? null;
  }
  continueWith(onChunk: (level: number, ms: number) => void) {
    this.keepMs = null;
    this.continued += 1;
    this.onChunk = onChunk;
  }
  get listening() {
    return this.onChunk !== null;
  }
  feed(level: number, ms: number) {
    for (let t = 0; t < ms; t += 20) {
      if (!this.onChunk) return;
      this.seconds = this.keepMs ? Math.min(this.keepMs / 1000, this.seconds + 0.02) : this.seconds + 0.02;
      this.onChunk(level, 20);
    }
  }
  finish() {
    this.onChunk = null;
    return new Blob(["wav"]);
  }
  drop() {
    this.onChunk = null;
    this.keepMs = null;
  }
  close() {
    this.onChunk = null;
    this.closed = true;
  }
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function setup({ enabled = true } = {}) {
  const mic = new FakeMic();
  const ducks: boolean[] = [];
  let holds = 0;
  const sent: { interrupted: InterruptPayload | null | undefined }[] = [];
  let cuts = 0;
  const releases: ((result: SubmitResult) => void)[] = [];
  const controller = new TalkController({
    openMic: async () => mic,
    submit: (_clip, heard, _signal, _held, interrupted) => {
      sent.push({ interrupted });
      heard();
      return new Promise<SubmitResult>((resolve) => releases.push(resolve));
    },
    beforeListen: () => undefined,
    meter: () => undefined,
    createVad: () => createVad({ waitMs: 5000 }),
    cutOff: () => {
      cuts += 1;
      return { speechIds: ["s1", "s2"], heardText: "So the thing is" };
    },
    bargeIn: { enabled: () => enabled, duck: (on) => ducks.push(on), hold: () => (holds += 1), outputLevel: () => 0 },
    setTimer: () => 0,
    clearTimer: () => undefined,
  });
  controller.setContext({ canTalk: true, busy: false, paused: false, visible: true, typing: false });
  return { controller, mic, ducks, sent, cuts: () => cuts, holds: () => holds, release: (r: SubmitResult, index = 0) => releases[index]?.(r) };
}

/** Conversation mode on, one thing said and sent; the reply is streaming and she has started speaking. */
async function replying(t: ReturnType<typeof setup>) {
  t.controller.tap();
  await tick();
  t.mic.feed(0.002, 300);
  t.mic.feed(0.08, 1000);
  t.mic.feed(0.002, 900);
  await tick();
  assert.equal(t.controller.getState().phase, "sending");
  t.controller.setContext({ canTalk: false, busy: true, speaking: true });
}

describe("talking over her", () => {
  it("watches the held mic while she speaks, turns her down, then cuts her off and records the owner", async () => {
    const t = setup();
    await replying(t);
    assert.equal(t.mic.listening, true, "the held mic listens while she speaks");
    assert.ok(t.mic.keepMs && t.mic.keepMs >= 1400, "keeps a rolling window for the pre-roll");
    t.mic.feed(0.002, 300);
    t.mic.feed(0.09, 320);
    assert.deepEqual(t.ducks, [true]);
    assert.equal(t.controller.getState().ducked, true);
    t.mic.feed(0.09, 280);
    assert.equal(t.holds(), 1, "silenced while the mic checks without her voice");
    assert.equal(t.cuts(), 0);
    t.mic.feed(0.09, 380);
    assert.equal(t.cuts(), 1, "cut off once they go on without her");
    assert.equal(t.mic.continued, 1, "what was heard before the cut is kept");
    assert.equal(t.controller.getState().phase, "listening");
    assert.equal(t.controller.getState().ducked, false);
    // The owner finishes their sentence: it goes with what she was cut off from.
    t.mic.feed(0.08, 800);
    t.mic.feed(0.002, 900);
    await tick();
    assert.equal(t.sent.length, 2);
    assert.equal(t.sent[0]!.interrupted, null);
    assert.deepEqual(t.sent[1]!.interrupted, { speechIds: ["s1", "s2"], heardText: "So the thing is" });
    // The first reply's late answer doesn't knock the new one off.
    t.release("replied");
    await tick();
    assert.equal(t.controller.getState().phase, "sending");
  });

  it("her own echo holds her, then she comes back at full when the mic goes quiet without her", async () => {
    const t = setup();
    await replying(t);
    t.mic.feed(0.002, 300);
    t.mic.feed(0.09, 620);
    assert.equal(t.holds(), 1);
    // Her voice is off and the echo with it: quiet.
    t.mic.feed(0.002, 620);
    assert.deepEqual(t.ducks, [true, false]);
    assert.equal(t.cuts(), 0);
    assert.equal(t.controller.getState().ducked, false);
  });

  it("a cough turns her down and back up, without cutting her off", async () => {
    const t = setup();
    await replying(t);
    t.mic.feed(0.002, 300);
    t.mic.feed(0.09, 320);
    t.mic.feed(0.002, 600);
    assert.deepEqual(t.ducks, [true, false]);
    assert.equal(t.cuts(), 0);
  });

  it("she stops speaking: watching stops, and she's never left turned down", async () => {
    const t = setup();
    await replying(t);
    t.mic.feed(0.002, 300);
    t.mic.feed(0.09, 320);
    t.controller.setContext({ speaking: false });
    assert.deepEqual(t.ducks, [true, false]);
    assert.equal(t.mic.listening, false);
  });

  it("doesn't listen over her with the setting off", async () => {
    const t = setup({ enabled: false });
    await replying(t);
    assert.equal(t.mic.listening, false);
  });

  it("a tap while she speaks still cuts in, and says what she was cut off from", async () => {
    const t = setup();
    await replying(t);
    t.release("replied");
    await tick();
    t.controller.setContext({ canTalk: true });
    assert.equal(t.controller.tapAction(), "interrupt");
    t.controller.tap();
    await tick();
    assert.equal(t.cuts(), 1);
    t.mic.feed(0.002, 300);
    t.mic.feed(0.08, 800);
    t.mic.feed(0.002, 900);
    await tick();
    assert.deepEqual(t.sent.at(-1)!.interrupted, { speechIds: ["s1", "s2"], heardText: "So the thing is" });
  });
});
