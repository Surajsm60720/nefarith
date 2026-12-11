import assert from "node:assert/strict";
import { describe, it } from "vitest";
import {
  canSkip,
  currentLine,
  enrolmentDone,
  enrolmentHeader,
  enrolmentTarget,
  GUEST_LINES,
  MORE_LINES,
  keptCount,
  lineKept,
  lineSkipped,
  lineTooShort,
  modelProblem,
  OWNER_LINES,
  readVoiceId,
  sampleResultFrom,
  samplesText,
  startEnrolment,
  voiceApi,
} from "./voiceId.ts";

const japanese = (line: { text: string }) => /[぀-ヿ一-鿿]/.test(line.text);

describe("the lines", () => {
  it("the owner reads three in English and three in Japanese; a guest two of each", () => {
    assert.equal(OWNER_LINES.length, 6);
    assert.equal(OWNER_LINES.filter(japanese).length, 3);
    assert.equal(GUEST_LINES.length, 4);
    assert.equal(GUEST_LINES.filter(japanese).length, 2);
  });

  it("every Japanese line has its romaji, and no English one does", () => {
    for (const line of [...OWNER_LINES, ...GUEST_LINES, ...MORE_LINES]) {
      if (japanese(line)) assert.ok(line.reading && /^[\x20-\x7e\u00c0-\u017f]+$/.test(line.reading), line.text);
      else assert.equal(line.reading, undefined, line.text);
    }
  });
});

describe("reading lines to set up a voice", () => {
  it("goes line by line, sending the rest to the voice the first one made", () => {
    let e = startEnrolment({ kind: "owner" });
    assert.equal(enrolmentTarget(e), "new-owner");
    assert.equal(enrolmentHeader(e), "Line 1 of 6");
    e = lineTooShort(e, "That was too short. Read the whole line.");
    assert.equal(e.index, 0, "too short: the same line again");
    e = lineKept(e, 7);
    assert.equal(enrolmentTarget(e), "7");
    assert.equal(currentLine(e), OWNER_LINES[1]);
    for (let i = 1; i < 6; i += 1) e = lineKept(e, 7);
    assert.equal(enrolmentDone(e), true);
    assert.equal(keptCount(e), 6);
    assert.equal(enrolmentHeader(e), "Your voice");
  });

  it("a guest's name goes in the header URL-encoded, and they may skip lines but not all of them", () => {
    let e = startEnrolment({ kind: "guest", name: "Aoi 葵" });
    assert.equal(decodeURIComponent(enrolmentTarget(e)), "new-guest:Aoi 葵");
    assert.ok(/^[\x20-\x7e]+$/.test(enrolmentTarget(e)));
    e = lineSkipped(e);
    e = lineSkipped(e);
    e = lineSkipped(e);
    // The last line, nothing kept yet: it can't be skipped.
    assert.equal(canSkip(e), false);
    e = lineKept(e, 3);
    assert.equal(enrolmentDone(e), true);
    // The owner reads every line.
    assert.equal(canSkip(startEnrolment({ kind: "owner" })), false);
    assert.equal(lineSkipped(startEnrolment({ kind: "owner" })).index, 0);
  });

  it("more lines go to the owner's own voice", () => {
    assert.equal(enrolmentTarget(startEnrolment({ kind: "more", profileId: 2, name: "Suraj" })), "2");
  });
});

describe("what the hub said", () => {
  it("reads the voices and how many recordings each has, per kind of device", () => {
    const view = readVoiceId({
      enabled: true,
      model: { status: "ready", ready: true },
      profiles: [{ id: 1, name: "Suraj", role: "owner", samples: { mac: 5, iphone: 0, browser: 3 }, updated: "x" }, { id: 2, name: "Aoi", role: "guest", samples: {} }],
      session: { kind: "browser", deviceKind: "browser" },
    });
    assert.ok(view);
    assert.equal(samplesText(view.profiles[0]!), "Recordings: Mac 5 · Browser 3");
    assert.equal(samplesText(view.profiles[1]!), "No recordings yet");
    assert.equal(modelProblem(view.model), null);
    assert.match(modelProblem({ status: "loading", ready: false }) ?? "", /loading/);
  });

  it("knows a kept line, a short one, and a locked device", () => {
    assert.deepEqual(sampleResultFrom(200, { profileId: 4, samples: 1, quality: { ok: true } }), { kind: "kept", profileId: 4 });
    assert.deepEqual(sampleResultFrom(422, { quality: { note: "Only 1.2 s of speech." } }), { kind: "too-short", note: "Only 1.2 s of speech." });
    assert.deepEqual(sampleResultFrom(423, { reason: "unlock-needed" }), { kind: "unlock" });
    assert.deepEqual(sampleResultFrom(409, { reason: "owner-exists" }), { kind: "owner-exists" });
    assert.equal(sampleResultFrom(503, { reason: "loading" }).kind, "not-ready");
    assert.equal(sampleResultFrom(0, {}).kind, "failed");
  });

  it("sends a recording as this browser's, with the voice it's for", async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const api = voiceApi((async (url: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      return new Response(JSON.stringify({ profileId: 9 }), { status: 200 });
    }) as typeof fetch);
    assert.deepEqual(await api.sample(new Blob(["RIFF"]), "new-owner"), { kind: "kept", profileId: 9 });
    const headers = calls[0]!.init?.headers as Record<string, string>;
    assert.equal(calls[0]!.url, "/api/voice-id/samples");
    assert.equal(headers["content-type"], "audio/wav");
    assert.equal(headers["x-nef-device-kind"], "browser");
    assert.equal(headers["x-nef-profile"], "new-owner");
  });
});
