import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { createLiveSpeech } from "./live-speech.ts";

const fake = async (text: string) => ({
  audio: Buffer.from(text),
  contentType: "audio/wav",
  wallMs: 1,
  voiceId: "test",
  chars: text.length,
});

describe("live speech", () => {
  it("starts with a short clip, groups the rest, and ends cleanly", async () => {
    const live = createLiveSpeech();
    const session = live.start("s1", fake);
    const first = live.get("s1", 0);
    session.push({ text: "Hmph.", emotion: "default" });
    session.push({ text: "Fine, I'll do it.", emotion: "quiet" });
    session.push({ text: "Three files.", emotion: "default" });
    session.push({ text: "Then done.", emotion: "bright" });
    session.finish();
    const clip0 = await first;
    assert.ok(clip0 && !("failed" in clip0));
    assert.equal(clip0.text, "Hmph. Fine, I'll do it.");
    assert.equal(clip0.emotion, "default");
    const clip1 = await live.get("s1", 1);
    assert.ok(clip1 && !("failed" in clip1));
    assert.equal(clip1.text, "Three files. Then done.");
    assert.equal(await live.get("s1", 2), null);
    assert.equal(await live.get("nope", 0), undefined);
  });

  it("reports a failed clip without ending the reply, and replays by message id", async () => {
    const live = createLiveSpeech();
    let calls = 0;
    const session = live.start("s2", async (text) => {
      calls += 1;
      if (calls === 1) throw new Error("voice down");
      return fake(text);
    });
    session.push({ text: "First clip here.", emotion: "default" });
    session.push({ text: "Second clip goes on for a while so it flushes on its own, honestly, really quite long.", emotion: "default" });
    session.finish();
    live.alias("msg-1", "s2");
    const failed = await live.get("msg-1", 0);
    assert.ok(failed && "failed" in failed);
    const ok = await live.get("msg-1", 1);
    assert.ok(ok && !("failed" in ok));
  });
});
