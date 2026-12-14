import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { createLiveSpeech, followClip, speechAfterWait, splitAtClause, type RenderClip } from "./live-speech.ts";

/** Streams the text back in two pieces, like a model producing audio as it goes. */
const fake: RenderClip = async (text, _emotion, onStart, onChunk) => {
  onStart({ contentType: "audio/pcm", sampleRate: 24000 });
  const half = Math.ceil(text.length / 2);
  onChunk(Buffer.from(text.slice(0, half)));
  await new Promise((resolve) => setTimeout(resolve, 1));
  onChunk(Buffer.from(text.slice(half)));
  return { wallMs: 1, voiceId: "test", chars: text.length };
};

async function read(clip: Awaited<ReturnType<ReturnType<typeof createLiveSpeech>["get"]>>) {
  assert.ok(clip);
  const parts: Buffer[] = [];
  for await (const chunk of followClip(clip)) parts.push(chunk);
  return Buffer.concat(parts).toString();
}

describe("live speech", () => {
  it("groups sentences into clips in order, streams each, and ends cleanly", async () => {
    const live = createLiveSpeech();
    const session = live.start("s1", fake);
    const first = live.get("s1", 0);
    session.push({ text: "Hmph.", emotion: "default" });
    session.push({ text: "Fine, I'll do it, but only this once.", emotion: "quiet" });
    session.push({ text: "Three files, renamed by date and checked twice.", emotion: "default" });
    session.push({ text: "Then done.", emotion: "bright" });
    session.finish();
    const clip0 = await first;
    assert.equal(clip0?.text, "Hmph. Fine, I'll do it, but only this once.");
    assert.equal(clip0?.emotion, "default");
    assert.equal(await read(clip0), "Hmph. Fine, I'll do it, but only this once.");
    const clip1 = await live.get("s1", 1);
    assert.equal(await read(clip1), "Three files, renamed by date and checked twice. Then done.");
    assert.equal(await live.get("s1", 2), null);
    assert.equal(await live.get("nope", 0), undefined);
  });

  it("marks a failed clip without ending the reply, and replays by message id", async () => {
    const live = createLiveSpeech();
    let calls = 0;
    const session = live.start("s2", async (text, emotion, onStart, onChunk, signal) => {
      calls += 1;
      if (calls === 1) throw new Error("voice down");
      return fake(text, emotion, onStart, onChunk, signal);
    });
    session.push({ text: "First clip here, long enough to flush alone.", emotion: "default" });
    session.push({ text: "Second clip goes on for a while, honestly, really quite a long while, so that it flushes on its own at the size limit for later clips in a reply.", emotion: "default" });
    session.finish();
    live.alias("msg-1", "s2");
    const failed = await live.get("msg-1", 0);
    await assert.rejects(read(failed), /voice down/);
    assert.match(await read(await live.get("msg-1", 1)), /^Second clip/);
  });
});

/** A render that streams one piece, then waits until it is aborted (a long reply mid-render). */
function hanging(started: string[], aborted: string[]): RenderClip {
  return (text, _emotion, onStart, onChunk, signal) =>
    new Promise((_resolve, reject) => {
      started.push(text);
      onStart({ contentType: "audio/pcm", sampleRate: 24000 });
      onChunk(Buffer.from("a"));
      signal.addEventListener("abort", () => {
        aborted.push(text);
        reject(new Error("Speech was stopped"));
      });
    });
}

const LONG = "Second clip goes on for a while, honestly, really quite a long while, so that it flushes on its own at the size limit for later clips in a reply.";

describe("two replies at once", () => {
  it("renders the earlier reply's clips before the later reply's, one at a time", async () => {
    const live = createLiveSpeech();
    const log: string[] = [];
    let inFlight = 0;
    let most = 0;
    const slow: RenderClip = async (text, emotion, onStart, onChunk, signal) => {
      inFlight += 1;
      most = Math.max(most, inFlight);
      log.push(text.split(" ")[0]);
      await new Promise((resolve) => setTimeout(resolve, 3));
      inFlight -= 1;
      return fake(text, emotion, onStart, onChunk, signal);
    };
    const first = live.start("a", slow);
    const second = live.start("b", slow);
    first.push({ text: "A1 opens the first reply, long enough to flush.", emotion: "default" });
    second.push({ text: "B1 opens the second reply, long enough to flush.", emotion: "default" });
    second.push({ text: LONG.replace("Second", "B2"), emotion: "default" });
    second.finish();
    first.push({ text: LONG.replace("Second", "A2"), emotion: "default" });
    first.finish();
    await read(await live.get("b", 1));
    await read(await live.get("a", 1));
    assert.deepEqual(log, ["A1", "A2", "B1", "B2"]);
    assert.equal(most, 1);
  });
});

describe("a stuck render", () => {
  it("is given up after a while with no audio, and the next clip and reply go on", async () => {
    const live = createLiveSpeech({ stallMs: 20 });
    const started: string[] = [];
    const aborted: string[] = [];
    let first = true;
    const render: RenderClip = (text, emotion, onStart, onChunk, signal) => {
      if (!first) return fake(text, emotion, onStart, onChunk, signal);
      first = false;
      return hanging(started, aborted)(text, emotion, onStart, onChunk, signal);
    };
    const stuck = live.start("stuck", render);
    const next = live.start("next", fake);
    stuck.push({ text: "First clip here, long enough to flush alone.", emotion: "default" });
    stuck.push({ text: LONG, emotion: "default" });
    stuck.finish();
    next.push({ text: "The next reply still gets its voice.", emotion: "default" });
    next.finish();
    const stalled = await live.get("stuck", 0);
    assert.equal(await read(stalled), "a", "what came before it stalled still plays, then it ends");
    assert.match(stalled!.error ?? "", /No audio for/);
    assert.equal(aborted.length, 1, "the voice server is told to stop too");
    assert.match(await read(await live.get("stuck", 1)), /^Second clip/);
    assert.equal(await read(await live.get("next", 0)), "The next reply still gets its voice.");
  });
});

describe("old replies", () => {
  it("stops rendering a reply pushed out by newer ones", async () => {
    const live = createLiveSpeech();
    const started: string[] = [];
    const aborted: string[] = [];
    const old = live.start("old", hanging(started, aborted));
    old.push({ text: "First clip here, long enough to flush alone.", emotion: "default" });
    old.push({ text: LONG, emotion: "default" });
    old.finish();
    await new Promise((resolve) => setTimeout(resolve, 5));
    for (let i = 0; i < 40; i += 1) live.start(`new-${i}`, fake);
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(live.has("old"), false);
    assert.equal(aborted.length, 1, "its render under way stops");
    assert.equal(started.length, 1, "the rest never start");
  });
});

describe("stopping live speech", () => {
  it("aborts the render under way, never starts the rest, and forgets the reply", async () => {
    const live = createLiveSpeech();
    const started: string[] = [];
    const aborted: string[] = [];
    const session = live.start("s3", hanging(started, aborted), undefined, "chat-1");
    session.push({ text: "First clip here, long enough to flush alone.", emotion: "default" });
    session.push({ text: LONG, emotion: "default" });
    session.finish();
    live.alias("msg-3", "s3");
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(started.length, 1);
    assert.equal(live.stop(["msg-3"]), 1);
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.deepEqual(aborted, [started[0]]);
    assert.equal(started.length, 1, "the second clip never renders");
    assert.equal(live.has("msg-3"), false);
    assert.equal(await live.get("s3", 0), undefined);
  });

  it("keeps a fully rendered reply for replay, and a new turn stops only its own chat", async () => {
    const live = createLiveSpeech();
    const done = live.start("done", fake, undefined, "chat-1");
    done.push({ text: "All said already.", emotion: "default" });
    done.finish();
    await read(await live.get("done", 0));
    assert.equal(live.stop(["done"]), 0);
    assert.equal(live.has("done"), true);

    const started: string[] = [];
    const aborted: string[] = [];
    const mine = live.start("mine", hanging(started, aborted), undefined, "chat-1");
    const other = live.start("other", hanging(started, aborted), undefined, "chat-2");
    mine.push({ text: "Mine, still rendering.", emotion: "default" });
    other.push({ text: "Another chat, still rendering.", emotion: "default" });
    mine.finish();
    other.finish();
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(live.stopGroup("chat-1"), 1);
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.deepEqual(aborted, ["Mine, still rendering."]);
    assert.equal(live.has("other"), true);
    assert.equal(live.has("done"), true);
  });
});

describe("clause splitting", () => {
  it("cuts a very long sentence at a clause, and leaves short ones alone", () => {
    const split = splitAtClause(
      "When you wake up, put your feet on the floor before you check your phone, and drink a full glass of water first.",
      60,
    );
    assert.deepEqual(split, [
      "When you wake up, put your feet on the floor before you check your phone,",
      "and drink a full glass of water first.",
    ]);
    assert.equal(splitAtClause("Short one.", 60), null);
  });
});

describe("the end of a reply's speech", () => {
  it("is known only once the reply is finished: a slow clip is a wait, never an end", async () => {
    const live = createLiveSpeech();
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    // The second clip renders slowly, like Irodori rendering a Japanese piece whole.
    const slow: RenderClip = async (text, emotion, onStart, onChunk, signal) => {
      if (text.startsWith("Second")) await gate;
      return fake(text, emotion, onStart, onChunk, signal);
    };
    const session = live.start("jp", slow);
    session.push({ text: "First clip here, long enough to flush alone.", emotion: "default" });
    assert.deepEqual(live.status("jp"), { done: false, count: 1 });
    await read(await live.get("jp", 0));
    // Clip 1 isn't written yet: asking for it waits rather than ending.
    let settled = false;
    const next = live.get("jp", 1).then((clip) => {
      settled = true;
      return clip;
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(settled, false);
    session.push({ text: LONG, emotion: "default" });
    session.finish();
    assert.deepEqual(live.status("jp"), { done: true, count: 2 });
    const clip1 = await next;
    release();
    assert.match(await read(clip1), /^Second clip/);
    assert.equal(await live.get("jp", 2), null);
    assert.equal(live.status("nope"), undefined);
  });

  it("gives up waiting after waitMs while the reply is still going, and says it isn't over", async () => {
    const live = createLiveSpeech({ waitMs: 15 });
    const session = live.start("long-tool", fake);
    session.push({ text: "First clip here, long enough to flush alone.", emotion: "default" });
    await read(await live.get("long-tool", 0));
    assert.equal(await live.get("long-tool", 1), null);
    assert.deepEqual(live.status("long-tool"), { done: false, count: 1 }, "not done: the client should ask again");
    session.finish();
    assert.deepEqual(live.status("long-tool"), { done: true, count: 1 });
  });
  it("a last clip queued just after the wait ran out is pending, never the end", async () => {
    const live = createLiveSpeech({ waitMs: 15 });
    const session = live.start("race", fake);
    session.push({ text: "First clip here, long enough to flush alone.", emotion: "default" });
    await read(await live.get("race", 0));
    assert.equal(await live.get("race", 1), null);
    // Before the route reads the status, the reply finishes with one more clip.
    session.push({ text: LONG, emotion: "default" });
    session.finish();
    assert.equal(live.afterWait("race", 1), "pending", "clip 1 exists now: asked again, it plays");
    assert.equal(live.afterWait("race", 2), "end");
    assert.equal(live.afterWait("nope", 0), undefined);
    assert.equal(speechAfterWait({ done: false, count: 0 }, 0), "pending");
    assert.equal(speechAfterWait({ done: true, count: 3 }, 2), "pending");
    assert.equal(speechAfterWait({ done: true, count: 3 }, 3), "end");
  });

  it("a shorter wait asked by the client is kept, never a longer one", async () => {
    const live = createLiveSpeech({ waitMs: 200 });
    live.start("short", fake);
    const started = Date.now();
    assert.equal(await live.get("short", 0, { waitMs: 20 }), null);
    assert.ok(Date.now() - started < 150, "gave up after the client's wait");
    const longer = Date.now();
    assert.equal(await live.get("short", 0, { waitMs: 60_000 }), null);
    assert.ok(Date.now() - longer < 1000, "capped at the hub's own wait");
  });

  it("stops waiting as soon as the asker gives up", async () => {
    const live = createLiveSpeech({ waitMs: 60_000 });
    live.start("gone", fake);
    const asker = new AbortController();
    const started = Date.now();
    const waiting = live.get("gone", 0, { signal: asker.signal });
    setTimeout(() => asker.abort(), 10);
    assert.equal(await waiting, null);
    assert.ok(Date.now() - started < 1000);
    assert.equal(await live.get("gone", 0, { signal: asker.signal }), null, "already given up: no wait");
  });
});
