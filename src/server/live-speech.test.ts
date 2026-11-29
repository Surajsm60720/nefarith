import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { createLiveSpeech, followClip, splitAtClause, type RenderClip } from "./live-speech.ts";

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
    const session = live.start("s2", async (text, emotion, onStart, onChunk) => {
      calls += 1;
      if (calls === 1) throw new Error("voice down");
      return fake(text, emotion, onStart, onChunk);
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
