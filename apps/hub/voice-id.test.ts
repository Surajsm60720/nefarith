import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "vitest";
import {
  ADAPT_CAP,
  cosine,
  createIdentityTracker,
  createVoiceIdStore,
  embeddingWithin,
  identify,
  SAMPLE_CAP,
  STICKY_MS,
  type Embedding,
  type Sample,
} from "./voice-id.ts";

/** A unit vector pointing mostly along `axis`, a little along `lean`. */
export function voiceVector(axis: number, lean = 0, amount = 0, dim = 8): Float32Array {
  const vector = new Float32Array(dim);
  vector[axis] = 1;
  if (amount) vector[lean] = amount;
  const norm = Math.hypot(...vector);
  return vector.map((value) => value / norm);
}

const emb = (vector: Float32Array, speechSeconds = 3, model = "ecapa"): Embedding => ({ embedding: vector, dim: vector.length, model, seconds: speechSeconds, speechSeconds });

function memoryStore() {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON;");
  return createVoiceIdStore(db);
}

describe("voice profiles store", () => {
  it("keeps one owner, swaps roles in one go, and deletes everything on request", () => {
    const store = memoryStore();
    const owner = store.createProfile("Suraj", "owner", "2026-12-11T00:00:00Z");
    const guest = store.createProfile("Mum", "guest", "2026-12-11T00:00:00Z");
    assert.throws(() => store.createProfile("Another", "owner", "2026-12-11T00:00:00Z"));
    store.updateProfile(guest.id, { role: "owner" }, "2026-12-11T00:01:00Z");
    assert.equal(store.owner()?.id, guest.id);
    assert.equal(store.profile(owner.id)?.role, "guest");
    store.updateProfile(owner.id, { name: "S" }, "2026-12-11T00:02:00Z");
    assert.equal(store.profile(owner.id)?.name, "S");

    store.addSample({ profileId: owner.id, deviceKind: "mac", embedding: voiceVector(0), model: "ecapa", seconds: 3 }, "2026-12-11T00:03:00Z");
    store.addSample({ profileId: owner.id, deviceKind: "iphone", embedding: voiceVector(0), model: "ecapa", seconds: 3 }, "2026-12-11T00:03:00Z");
    assert.deepEqual(store.counts(owner.id), { mac: 1, iphone: 1, browser: 0 });
    // The embedding comes back as it went in.
    assert.deepEqual([...store.samples(owner.id)[0]!.embedding], [...voiceVector(0)]);

    assert.equal(store.deleteProfile(owner.id), true);
    assert.equal(store.samples(owner.id).length, 0);
    store.deleteAll();
    assert.equal(store.profiles().length, 0);
  });

  it("caps samples per device: oldest enrolled out, lowest scoring adapted out", () => {
    const store = memoryStore();
    const owner = store.createProfile("Owner", "owner", "2026-12-11T00:00:00Z");
    for (let i = 0; i < SAMPLE_CAP + 3; i += 1) {
      store.addSample({ profileId: owner.id, deviceKind: "mac", embedding: voiceVector(0, 1, i / 100), model: "ecapa", seconds: 3 }, "2026-12-11T00:00:00Z");
    }
    assert.equal(store.counts(owner.id).mac, SAMPLE_CAP);
    for (let i = 0; i < ADAPT_CAP + 2; i += 1) {
      store.addSample({ profileId: owner.id, deviceKind: "mac", embedding: voiceVector(0), model: "ecapa", seconds: 3, source: "adapted", score: 0.8 + i / 100 }, "2026-12-11T00:00:00Z");
    }
    const adapted = store.samples(owner.id).filter((sample) => sample.source === "adapted");
    assert.equal(adapted.length, ADAPT_CAP);
    assert.ok(Math.min(...adapted.map((sample) => sample.score!)) >= 0.82 - 1e-9);
  });
});

describe("identify", () => {
  const owner = { id: 1, name: "Suraj", role: "owner" as const, created_at: "", updated_at: "" };
  const guest = { id: 2, name: "Mum", role: "guest" as const, created_at: "", updated_at: "" };
  const sample = (profileId: number, vector: Float32Array, deviceKind: Sample["device_kind"] = "mac", model = "ecapa"): Sample => ({
    id: Math.random(),
    profile_id: profileId,
    device_kind: deviceKind,
    embedding: vector,
    model,
    seconds: 3,
    source: "enrolled",
    score: null,
    created_at: "",
  });
  const samples: Record<number, Sample[]> = {
    1: [sample(1, voiceVector(0)), sample(1, voiceVector(0, 1, 0.1))],
    2: [sample(2, voiceVector(3)), sample(2, voiceVector(3, 4, 0.1))],
  };
  const of = (id: number) => samples[id] ?? [];

  it("knows the owner and a named guest, and calls a stranger unknown", () => {
    assert.equal(identify(emb(voiceVector(0, 1, 0.05)), [owner, guest], of, "mac").kind, "owner");
    const mum = identify(emb(voiceVector(3)), [owner, guest], of, "mac");
    assert.equal(mum.kind, "guest");
    assert.equal(mum.kind === "guest" && mum.name, "Mum");
    assert.equal(identify(emb(voiceVector(6)), [owner, guest], of, "mac").kind, "unknown");
  });

  it("is unsure on short clips, middling scores, no embedding, and nobody enrolled", () => {
    const short = identify(emb(voiceVector(0), 1.2), [owner, guest], of, "mac");
    assert.deepEqual([short.kind, short.kind === "unsure" && short.why], ["unsure", "short"]);
    // Halfway between the owner and a stranger: in the band.
    const middling = identify(emb(voiceVector(0, 6, 1.2)), [owner, guest], of, "mac");
    assert.deepEqual([middling.kind, middling.kind === "unsure" && middling.why], ["unsure", "band"]);
    assert.equal(identify(null, [owner], of, "mac").kind, "unsure");
    const nobody = identify(emb(voiceVector(0)), [], of, "mac");
    assert.equal(nobody.kind === "unsure" && nobody.why, "not-enrolled");
  });

  it("prefers samples from the same kind of device, and ignores another model's", () => {
    const byDevice: Record<number, Sample[]> = { 1: [sample(1, voiceVector(0), "mac"), sample(1, voiceVector(5), "iphone")] };
    const viaPhone = identify(emb(voiceVector(5)), [owner], (id) => byDevice[id] ?? [], "iphone");
    assert.equal(viaPhone.kind, "owner");
    const viaMac = identify(emb(voiceVector(5)), [owner], (id) => byDevice[id] ?? [], "mac");
    assert.equal(viaMac.kind, "unknown");
    const otherModel = identify(emb(voiceVector(0), 3, "other"), [owner], of, "mac");
    assert.equal(otherModel.kind === "unsure" && otherModel.why, "not-enrolled");
  });

  it("needs a clear margin between two close profiles", () => {
    const twins: Record<number, Sample[]> = { 1: [sample(1, voiceVector(0))], 2: [sample(2, voiceVector(0, 1, 0.02))] };
    assert.equal(identify(emb(voiceVector(0, 1, 0.01)), [owner, guest], (id) => twins[id] ?? [], "mac").kind, "unsure");
  });

  it("cosine is NaN for mismatched vectors", () => {
    assert.ok(Number.isNaN(cosine(new Float32Array(2), new Float32Array(3))));
    assert.ok(Math.abs(cosine(voiceVector(0), voiceVector(0)) - 1) < 1e-6);
  });
});

describe("identity tracker", () => {
  it("carries a verified owner over unsure turns for a few minutes, never past, and drops it for a stranger", () => {
    let clock = 0;
    const tracker = createIdentityTracker(() => clock);
    const owner = { kind: "owner" as const, profileId: 1, name: "Suraj", score: 0.9 };
    const unsure = { kind: "unsure" as const, score: 0.6, why: "band" as const };
    assert.equal(tracker.settle("mac", owner).kind, "owner");
    clock = STICKY_MS - 1000;
    const carried = tracker.settle("mac", unsure);
    assert.equal(carried.kind, "owner");
    assert.equal(carried.kind === "owner" && carried.carried, true);
    // Carried turns don't extend it.
    clock = STICKY_MS + 1;
    assert.equal(tracker.settle("mac", unsure).kind, "unsure");
    // Per device.
    tracker.settle("mac", owner);
    assert.equal(tracker.settle("device:phone", unsure).kind, "unsure");
    // A confident non-match ends it at once.
    assert.equal(tracker.settle("mac", { kind: "unknown", score: 0.2 }).kind, "unknown");
    assert.equal(tracker.settle("mac", unsure).kind, "unsure");
  });
});

describe("embeddingWithin", () => {
  it("waits a little past the transcript, then goes on without it", async () => {
    const slow = new Promise<Embedding>((done) => setTimeout(() => done(emb(voiceVector(0))), 300));
    assert.equal(await embeddingWithin(slow, Promise.resolve(), 20), null);
    const quick = new Promise<Embedding>((done) => setTimeout(() => done(emb(voiceVector(0))), 5));
    assert.ok(await embeddingWithin(quick, Promise.resolve(), 200));
    assert.equal(await embeddingWithin(Promise.reject(new Error("down")), Promise.resolve(), 50), null);
  });
});
