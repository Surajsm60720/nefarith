import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "vitest";
import { createMemoryStore, ftsQuery } from "./memory-store.ts";
import { chunkNote } from "./notes.ts";
import { friendshipLevel, turnContext } from "./turn-context.ts";

describe("memory store", () => {
  it("recalls matching facts first, then recent ones, without duplicates", () => {
    const store = createMemoryStore(new DatabaseSync(":memory:"));
    store.add({ content: "The owner takes oat milk in coffee.", now: "2026-11-01T00:00:00Z" });
    store.add({ content: "The owner's sister is called Meera.", now: "2026-11-02T00:00:00Z" });
    store.add({ content: "The owner's sister is called Meera.", now: "2026-11-03T00:00:00Z" });
    store.add({ content: "猫が好き。", now: "2026-11-04T00:00:00Z" });
    const recalled = store.recall("should I get coffee", { matches: 5, recent: 1 });
    assert.equal(recalled[0]?.content, "The owner takes oat milk in coffee.");
    assert.equal(recalled.length, 2);
    assert.equal(store.list().length, 3);
    assert.equal(store.recall("猫が好きです", { recent: 0 })[0]?.content, "猫が好き。");
  });

  it("builds safe FTS queries", () => {
    assert.equal(ftsQuery("hey, what's up?"), null);
    assert.equal(ftsQuery('my "sister" Meera'), '"sister" OR "meera"');
  });

  it("caps friendship gains per day and resets", () => {
    const store = createMemoryStore(new DatabaseSync(":memory:"));
    for (let i = 0; i < 7; i++) store.friendship.bump("2026-11-29", 5);
    assert.equal(store.friendship.get().points, 5);
    assert.equal(store.friendship.bump("2026-11-30", 5).points, 6);
    assert.equal(store.friendship.reset().points, 0);
  });

  it("searches note chunks", () => {
    const store = createMemoryStore(new DatabaseSync(":memory:"));
    store.notes.replace("notes/trip.md", 1, chunkNote("# Kyoto\n\nFlight lands at 9am on the 12th.\n\nHotel near Gion."));
    assert.match(store.notes.search("when does my flight land")[0]?.body ?? "", /Flight lands/);
  });
});

describe("turn context", () => {
  it("adds friendship tone only for Capella", () => {
    const base = { memories: [], notes: [], friendshipPoints: 12 };
    assert.match(turnContext({ ...base, speakerId: "capella" }) ?? "", /warming/);
    assert.doesNotMatch(turnContext({ ...base, speakerId: "nef" }) ?? "", /friendship/);
    assert.equal(friendshipLevel(0).next, 10);
    assert.equal(friendshipLevel(60).next, null);
  });

  it("reminds the speaker of her lane, except when she's just walked on", () => {
    const base = { memories: [], notes: [] };
    assert.match(turnContext({ ...base, speakerId: "sonora" }) ?? "", /Yours: quick, light asks.*summon line/);
    assert.match(turnContext({ ...base, speakerId: "nef" }) ?? "", /checking whether something is really done are yours.*any other actual job/);
    const arriving = turnContext({ ...base, speakerId: "amethyst", arrival: "Sunny just brought you on stage." }) ?? "";
    assert.doesNotMatch(arriving, /Yours:/);
  });
});

describe("reply language", () => {
  it("follows the toggle or the owner's Japanese", async () => {
    const { replyLanguage, isMostlyJapanese } = await import("./turn-context.ts");
    assert.equal(replyLanguage("jp", "how you doing"), "jp");
    assert.equal(replyLanguage("en", "元気？"), "jp");
    assert.equal(replyLanguage("en", "hello"), "en");
    assert.equal(isMostlyJapanese("えっ、あの…ありがとうございます。"), true);
    assert.equal(isMostlyJapanese("Okay, 了解 then"), false);
  });
});
