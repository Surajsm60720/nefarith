import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, it } from "vitest";
import { loadConfig } from "./config.ts";
import { openDb, type Db } from "./db.ts";
import { asksToChange, correctionConsent, correctionCount, ownerAskedToRemember, statedObjects } from "./memory-intent.ts";
import { isListKey } from "./memory-store.ts";
import { fixClaim, memoryClaim } from "./memory-tools.ts";

/*
 * The owner's chat of 3 Dec: memory 6 said "The owner really loves chicken",
 * and four asks to change it to beef were all refused by the consent gate.
 */

describe("asks to edit a memory count as corrections (owner, 3 Dec)", () => {
  const asks = [
    "Yeah, and okay, I think we can edit it by saying that instead of chicken, just put it as beef, probably.",
    "Hey, silly, that's wrong note. But you have remembered, I love beef, not chicken.",
    "Yes, ah, instead of chicken, make it as beef.",
    "That's wrong. I love beef, not chicken.",
    "Can you change it to beef?",
    "Please update that note.",
    "Let's change it to beef.",
    "You should edit what you saved.",
    "I want you to change it to beef",
    "Replace chicken with beef.",
    "Make it beef instead of chicken.",
    "Beef instead of chicken.",
    "Not chicken, beef.",
    "I love beef, not chicken.",
    "Update the memory.",
    "Change it.",
    "fix the note",
    "Let me update the memory line where it says \"I love chicken\" to \"I love beef.\"",
    "I want to change the note about chicken.",
  ];
  it.each(asks)("hears %j", (text) => assert.ok(correctionCount(text) > 0));

  const notAsks = [
    "Don't change it.",
    "Don't edit that.",
    "No need to update it.",
    "let me change that",
    "I have to change it",
    "I'll change it later myself",
    "fix it",
    "help me fix this",
    "I changed that already.",
    "Change that file name to notes.md",
    "I had chicken instead of beef today because the shop ran out", // a story, not a short ask
    "Can you update me on the build?",
    "Replace the battery with a new one",
    "I walked instead of driving",
    "I said hi to her, not him",
    "Not sure, it's late.",
    "Let me update the app first.",
    "let me change my shirt",
    "I love you, not him lol",
  ];
  it.each(notAsks)("leaves %j alone", (text) => assert.equal(correctionCount(text), 0));
});

describe("loose shapes count only about a memory in front of her (review, 3 Dec)", () => {
  const memories = ["The owner really loves chicken.", "The owner's sister is called Meera."];
  const ownersAsks = [
    "Yeah, and okay, I think we can edit it by saying that instead of chicken, just put it as beef, probably.",
    "Hey, silly, that's wrong note. But you have remembered, I love beef, not chicken.",
    "Yes, ah, instead of chicken, make it as beef.",
    "That's wrong. I love beef, not chicken.",
  ];
  it.each(ownersAsks)("the owner's real ask %j still counts", (text) => assert.ok(correctionConsent(text, {}, memories) > 0));
  const everyday = [
    "instead of going out, let's make dinner",
    "I'll make pasta instead.",
    "I love rain, not snow",
    "can you switch it to dark mode",
    "swap shifts with Raj",
    "Not tonight, tomorrow.",
  ];
  it.each(everyday)("%j isn't consent", (text) => {
    assert.equal(correctionConsent(text, {}, memories), 0);
    assert.equal(correctionConsent(text, {}, []), 0);
  });
  it("\"did you eat?\" after a correction isn't checking on it", () => {
    const previousOwner = "That's wrong. I love beef, not chicken.";
    assert.equal(correctionConsent("did you eat?", { previousOwner }, memories), 0);
    assert.equal(correctionConsent("have you seen my keys?", { previousOwner }, memories), 0);
    assert.equal(correctionConsent("did you change it?", { previousOwner }, memories), 1);
  });
  it("3 Dec 13:24: \"Yep, go ahead.\" after \"Want me to try it again…?\" about the chicken note", () => {
    const lastReply = "I already tried to fix that chicken note, and it didn't take.\nUgh, it didn't change. Want me to try it again with exactly the wording you want?";
    for (const yes of ["Yep, go ahead.", "yes", "do it", "go ahead"]) assert.equal(correctionConsent(yes, { lastReply }, memories), 1, yes);
    assert.equal(correctionConsent("Yep, go ahead.", { lastReply: "Want me to try the other recipe?" }, memories), 0);
    // Her offer names no change, but they had just asked for one.
    const previousOwner = "Let me update the memory line where it says \"I love chicken\" to \"I love beef.\"";
    assert.equal(correctionConsent("Yep, go ahead.", { lastReply: "Let me try with your plain words.\nWant me to try it again?", previousOwner }, memories), 1);
    assert.equal(correctionConsent("Yep, go ahead.", { lastReply: "Want me to order pizza?", previousOwner: "I'll make pasta instead." }, memories), 0);
  });
  it("a yes to switching the playlist isn't a yes to changing a memory", () => {
    assert.equal(asksToChange("Want me to switch the playlist?"), false);
    assert.equal(correctionConsent("Yes.", { lastReply: "Want me to switch the playlist?" }, memories), 0);
    assert.equal(asksToChange("Want me to change it to beef?", memories), false);
    assert.equal(asksToChange("Want me to change chicken to beef?", memories), true);
  });
});

describe("correctionConsent: a yes to her question, or checking on an edit already asked for", () => {
  it("a yes right after she asked whether to change it", () => {
    const lastReply = "Hmm, the note didn't change. You're saying the chicken note is wrong, right? Should I write that you love beef?";
    assert.equal(asksToChange(lastReply), true);
    assert.equal(correctionConsent("Yes.", { lastReply }), 1);
    assert.equal(correctionConsent("yeah, do it", { lastReply }), 1);
  });
  it("a yes to a question about keeping something is not a correction", () => {
    const lastReply = "Want me to keep that one, so I remember you really love chicken?";
    assert.equal(asksToChange(lastReply), false);
    assert.equal(correctionConsent("Yes.", { lastReply }), 0);
  });
  it("\"is it updated?\" after asking for the change", () => {
    assert.equal(correctionConsent("Uh, is it updated? I don't see it though.", { previousOwner: "That's wrong. I love beef, not chicken." }), 1);
    assert.equal(correctionConsent("Uh, is it updated? I don't see it though.", { previousOwner: "I had a nice lunch." }), 0);
    assert.equal(correctionConsent("Is the app updated?", {}), 0);
  });
  it("nothing before, nothing said: no consent", () => {
    assert.equal(correctionConsent("Yes.", {}), 0);
    assert.equal(correctionConsent("I love chicken.", { lastReply: "Ooh, nice!" }), 0);
  });
});

describe("stated preferences: every one in the message (owner, 3 Dec)", () => {
  it("reads the food list the owner gave", () => {
    const text =
      "Ah, that's so nice of you, Sunny. So, if I had to be really specific, ah, I really love, ah, you know, I don't really like fish meat, but anything like chicken, mutton, beef, or pork is right up my alley.";
    assert.deepEqual(statedObjects(text), ["fish meat", "chicken, mutton, beef, or pork"]);
  });
  it("\"X is my jam\" only for a thing to eat, hear, play or watch", () => {
    assert.deepEqual(statedObjects("Spicy food is my jam."), ["spicy food"]);
    assert.deepEqual(statedObjects("City pop is my favourite."), ["city pop"]);
    assert.deepEqual(statedObjects("The new job is my jam."), []);
    assert.deepEqual(statedObjects("Sunday is my favourite."), []);
  });
  it("hears \"remember me telling you that I love chicken\" as a statement", () => {
    assert.deepEqual(statedObjects("Remember me telling you that I really love chicken."), ["chicken"]);
  });
  it("a passive ask to keep it is an ask", () => {
    assert.equal(ownerAskedToRemember("Yo, Nef. I guess you heard Sunny's menu items, and I hope my preferences are also remembered somehow."), true);
    assert.equal(ownerAskedToRemember("I hope I remembered my keys."), false);
    assert.equal(ownerAskedToRemember("I don't want that saved."), false);
  });
});

describe("claims without a call", () => {
  it("\"the one thing I actually saved\" and \"that's on record now\" claim a save", () => {
    assert.equal(memoryClaim("Your preferences are the one thing I actually saved."), "claim");
    assert.equal(memoryClaim("Chicken, mutton, beef, pork, no fish. That's on record now, so nobody brings salmon."), "claim");
    assert.equal(memoryClaim("Fine, fine. Non-vegetarian food, noted for the whole house."), "claim");
  });
  it("correcting herself isn't a claim about a memory (review, 3 Dec)", () => {
    const none = { consent: 0, memories: ["The owner really loves chicken."] };
    for (const text of ["Let me fix that, I meant Tuesday.", "Oops, I'll change that, it's 7 not 6.", "I'm switching it over to the jazz playlist.", "I changed it up a bit today."]) {
      assert.equal(fixClaim(text, none), false, text);
    }
    assert.equal(fixClaim("Fine, I'm fixing it: you love beef, not chicken.", none), true);
    assert.equal(fixClaim("So I'll swap it over to beef.", { consent: 1, memories: [] }), true);
  });
  it("\"I'm fixing it\" claims a change; a question, a condition or a can't doesn't", () => {
    assert.equal(fixClaim("Fine, I'm fixing it: you love beef, not chicken."), true);
    assert.equal(fixClaim("So I'll swap it over to beef and keep the rest as it is."), true);
    assert.equal(fixClaim("I'll correct the saved note now: you love beef."), true);
    assert.equal(fixClaim("Should I change it?"), false);
    assert.equal(fixClaim("If you want, I'll change it."), false);
    assert.equal(fixClaim("I can't change it right now."), false);
    assert.equal(fixClaim("I changed my mind about the movie."), false);
  });
});

describe("likes and avoids add up; single-valued keys replace", () => {
  const dir = mkdtempSync(join(tmpdir(), "nef-memory-keys-"));
  let db: Db;
  beforeAll(() => {
    db = openDb({ ...loadConfig(), dataDir: dir, dbPath: join(dir, "test.sqlite") });
  });
  afterAll(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const now = () => new Date().toISOString();

  it("knows which keys are lists", () => {
    for (const key of ["food.likes", "food.avoid", "music.likes", "music.avoid", "games.likes", "drinks.avoid"]) assert.equal(isListKey(key), true, key);
    for (const key of ["name", "pronouns", "schedule.sleep", "wake.nef", "language", "schedule.peak"]) assert.equal(isListKey(key), false, key);
    for (const key of ["food.like", "food.dislike", "food.dislikes", "food.hates", "music.loves", "allergies", "food.allergy", "health.allergies", "games.favorites", "anime.favourite", "drinks.avoids"]) {
      assert.equal(isListKey(key), true, key);
    }
    assert.equal(isListKey("food.likelihood"), false);
  });

  it("a second allergy never archives the first", () => {
    const nuts = db.memory.save({ content: "The owner is allergic to peanuts.", key: "allergies", now: now() });
    const shellfish = db.memory.save({ content: "The owner is allergic to shellfish.", key: "allergies", now: now() });
    assert.equal(shellfish.replaced, null);
    assert.equal(db.memory.get(nuts.memory.id)?.status, "active");
    const fav = db.memory.save({ content: "The owner's favourite game is Hades.", key: "games.favourite", now: now() });
    assert.equal(db.memory.save({ content: "The owner's favourite game is Celeste.", key: "games.favourite", now: now() }).replaced, null);
    assert.equal(db.memory.get(fav.memory.id)?.status, "active");
  });

  it("\"loves chicken\" never archives \"loves non-vegetarian food\" (owner, 3 Dec)", () => {
    const meat = db.memory.save({ content: "The owner really loves non-vegetarian food.", key: "food.likes", now: now() });
    const chicken = db.memory.save({ content: "The owner really loves chicken.", key: "food.likes", now: now() });
    assert.equal(chicken.replaced, null);
    assert.notEqual(chicken.memory.id, meat.memory.id);
    assert.equal(db.memory.get(meat.memory.id)?.status, "active");
    assert.equal(db.memory.get(meat.memory.id)?.key, "food.likes");
  });

  it("an accepted proposal under a list key joins the others", () => {
    const first = db.memory.save({ content: "The owner loves jazz.", key: "music.likes", now: now() });
    const proposal = db.memory.save({ content: "The owner loves city pop.", key: "music.likes", status: "proposed", now: now() });
    assert.equal(db.memory.accept(proposal.memory.id, now()).ok, true);
    assert.equal(db.memory.get(first.memory.id)?.status, "active");
    assert.equal(db.memory.get(proposal.memory.id)?.key, "music.likes");
  });

  it("the owner can give a second row the same list label in the panel", () => {
    const row = db.memory.save({ content: "The owner likes ramen.", kind: "fact", now: now() });
    const result = db.memory.update(row.memory.id, { kind: "preference", key: "food.likes" }, now());
    assert.equal(result.ok, true);
  });

  it("a new name still replaces the old one", () => {
    const old = db.memory.save({ content: "The owner's name is Sam.", key: "name", now: now() });
    const next = db.memory.save({ content: "The owner's name is Suraj.", key: "name", now: now() });
    assert.equal(next.replaced?.id, old.memory.id);
    assert.equal(db.memory.list({ status: "active" }).filter((m) => m.key === "name").length, 1);
  });

  it("migrates an old database's unique key index", () => {
    const oldDir = mkdtempSync(join(tmpdir(), "nef-memory-oldkeys-"));
    const path = join(oldDir, "old.sqlite");
    const raw = new DatabaseSync(path);
    raw.exec(`CREATE TABLE memories (id INTEGER PRIMARY KEY AUTOINCREMENT, content TEXT NOT NULL, agent_id TEXT, thread_id TEXT, created_at TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'fact', status TEXT NOT NULL DEFAULT 'active', key TEXT, pending_key TEXT, updated_at TEXT, message_id TEXT, previous_content TEXT, corrected_at TEXT);
      CREATE UNIQUE INDEX memories_key ON memories(key) WHERE key IS NOT NULL;
      INSERT INTO memories (content, created_at, kind, key, updated_at) VALUES ('The owner loves jazz.', '2026-12-01T00:00:00Z', 'preference', 'music.likes', '2026-12-01T00:00:00Z');`);
    raw.close();
    const migrated = openDb({ ...loadConfig(), dataDir: oldDir, dbPath: path });
    try {
      const second = migrated.memory.save({ content: "The owner loves city pop.", key: "music.likes", now: now() });
      assert.equal(second.replaced, null);
      assert.equal(migrated.memory.list({ status: "active" }).filter((m) => m.key === "music.likes").length, 2);
      migrated.memory.save({ content: "The owner's name is Sam.", key: "name", now: now() });
      // A single-valued key is still unique.
      const check = new DatabaseSync(path);
      try {
        assert.throws(() => check.exec("INSERT INTO memories (content, created_at, key) VALUES ('x', 'y', 'name')"), /UNIQUE/);
      } finally {
        check.close();
      }
    } finally {
      migrated.close();
      rmSync(oldDir, { recursive: true, force: true });
    }
  });
});
