import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "vitest";
import { createMemoryStore, ftsQuery, normalizeMemoryKey } from "./memory-store.ts";
import { chunkNote } from "./notes.ts";
import { callsByCastName, friendshipLevel, turnContext } from "./turn-context.ts";

describe("memory store", () => {
  const at = (day: number) => `2026-11-${String(day).padStart(2, "0")}T00:00:00Z`;

  it("dedups the same words and recalls matching facts", () => {
    const store = createMemoryStore(new DatabaseSync(":memory:"));
    store.add({ content: "The owner takes oat milk in coffee.", now: at(1) });
    store.add({ content: "The owner's sister is called Meera.", now: at(2) });
    store.add({ content: "the owner's sister is called meera.", now: at(3) });
    store.add({ content: "猫が好き。", now: at(4) });
    assert.equal(store.list().length, 3);
    const recalled = store.recallForTurn("should I get coffee");
    assert.deepEqual(recalled.map((m) => m.content), ["The owner takes oat milk in coffee."]);
    assert.equal(store.recallForTurn("猫が好きです")[0]?.content, "猫が好き。");
    assert.deepEqual(store.recallForTurn("hello"), []);
  });

  it("always recalls active preferences and open tasks, never proposals or closed work", () => {
    const store = createMemoryStore(new DatabaseSync(":memory:"));
    store.add({ content: "Likes jazz.", kind: "preference", key: "music.likes", now: at(1) });
    const task = store.add({ content: "Rename the screenshots.", kind: "task", now: at(2) });
    const doneTask = store.add({ content: "Back up the photos.", kind: "task", now: at(3) });
    store.add({ content: "Wakes at 6am.", status: "proposed", now: at(4) });
    store.add({ content: "Hates the colour orange.", status: "proposed", kind: "preference", now: at(4) });
    for (let i = 1; i <= 3; i += 1) store.add({ content: `Shipped milestone ${i}.`, kind: "development", now: at(4 + i) });
    assert.equal(store.completeTask(doneTask.id, at(9))?.status, "completed");
    assert.equal(store.completeTask(doneTask.id, at(9)), null);

    const recalled = store.recallForTurn("good night");
    assert.deepEqual(recalled.map((m) => m.content), [
      "Likes jazz.",
      "Rename the screenshots.",
      "Shipped milestone 3.",
      "Shipped milestone 2.",
    ]);
    const context = turnContext({ speakerId: "nef", memories: recalled, notes: [] }) ?? "";
    assert.match(context, /\[memory preference #\d+\] Likes jazz\./);
    assert.match(context, new RegExp(`\\[memory task #${task.id}\\] Rename the screenshots\\.`));
    assert.match(context, /\[memory development #\d+\] Shipped milestone 3\./);
    assert.doesNotMatch(context, /Wakes at 6am|orange|Back up the photos/);
    // A matching search still finds the older development.
    assert.ok(store.recallForTurn("what about milestone 1").some((m) => m.content === "Shipped milestone 1."));
    // The relevance gate trims only the always-added rows: a search match always comes through.
    const none = () => false;
    assert.ok(store.recallForTurn("what about milestone 1", { keep: none }).some((m) => m.content === "Shipped milestone 1."));
    assert.ok(!store.recallForTurn("what about milestone 1", { keep: none }).some((m) => m.content === "Likes jazz."));
    store.add({ content: "Their dog is called Biscuit.", now: at(10) });
    assert.ok(store.recallForTurn("how is my dog?", { keep: none }).some((m) => m.content.includes("Biscuit")));
  });

  it("upserts preferences by normalised key", () => {
    const store = createMemoryStore(new DatabaseSync(":memory:"));
    const first = store.add({ content: "Sleeps at midnight.", key: "Schedule Sleeps", now: at(1) });
    assert.equal(first.key, "schedule.sleep");
    assert.equal(first.kind, "preference");
    const second = store.add({ content: "Sleeps at 1am.", key: "schedule.sleep", now: at(2) });
    assert.equal(second.id, first.id);
    assert.equal(second.content, "Sleeps at 1am.");
    assert.equal(second.updated_at, at(2));
    assert.equal(store.list().length, 1);
    // Likes add up under one normalised key.
    const jazz = store.add({ content: "Likes jazz.", key: "Music Likes", now: at(3) });
    const pop = store.add({ content: "Likes city pop.", key: "music.like", now: at(4) });
    assert.notEqual(pop.id, jazz.id);
    assert.deepEqual([jazz.key, pop.key], ["music.likes", "music.likes"]);
    assert.equal(store.list().length, 3);
    assert.equal(normalizeMemoryKey(" Food_Avoids "), "food.avoid");
    assert.equal(normalizeMemoryKey("pronoun"), "pronouns");
    assert.equal(normalizeMemoryKey("wake.Ellie"), "wake.capella");
    assert.equal(normalizeMemoryKey("coffee.order"), "coffee.order");
    assert.equal(normalizeMemoryKey("!!"), null);
  });

  it("keeps a proposed preference off its key until it is accepted", () => {
    const store = createMemoryStore(new DatabaseSync(":memory:"));
    const current = store.add({ content: "Sleeps at midnight.", key: "schedule.sleep", now: at(1) });
    const proposal = store.add({ content: "Sleeps at 2am.", key: "schedule.sleep", status: "proposed", now: at(2) });
    assert.notEqual(proposal.id, current.id);
    assert.equal(proposal.key, "schedule.sleep");
    assert.deepEqual(store.recallForTurn("").map((m) => m.content), ["Sleeps at midnight."]);
    const accepted = store.accept(proposal.id, at(3));
    assert.ok(accepted.ok);
    assert.equal(store.get(current.id)?.status, "archived");
    assert.deepEqual(store.recallForTurn("").map((m) => m.content), ["Sleeps at 2am."]);
    assert.deepEqual(store.accept(proposal.id, at(4)), { ok: false, error: "not-proposed" });
  });

  it("lets go of a rejected proposal's key, and attaches a key to the same words saved before", () => {
    const store = createMemoryStore(new DatabaseSync(":memory:"));
    const proposal = store.add({ content: "Sleeps at 2am.", key: "schedule.sleep", status: "proposed", now: at(1) });
    const rejected = store.reject(proposal.id, at(2));
    assert.ok(rejected.ok && rejected.memory.key === null);

    const holder = store.add({ content: "Likes jazz.", key: "coffee.order", now: at(3) });
    const fact = store.add({ content: "The owner likes city pop.", now: at(4) });
    const saved = store.save({ content: "the owner likes city pop", key: "coffee.order", now: at(5) });
    assert.equal(saved.memory.id, fact.id);
    assert.deepEqual([saved.memory.kind, saved.memory.key, saved.existing], ["preference", "coffee.order", true]);
    assert.deepEqual(saved.replaced, { id: holder.id, content: "Likes jazz." });
    assert.equal(store.get(holder.id)?.status, "archived");
    assert.equal(store.get(holder.id)?.key, null);
  });

  it("never lets a companion revive an archived or completed row; the owner can", () => {
    const store = createMemoryStore(new DatabaseSync(":memory:"));
    const old = store.add({ content: "Loves ramen.", now: at(1) });
    store.update(old.id, { status: "archived" }, at(2));
    assert.equal(store.add({ content: "Loves ramen.", origin: "companion", now: at(3) }).status, "archived");
    const task = store.add({ content: "Water the plants.", kind: "task", now: at(1) });
    store.completeTask(task.id, at(2));
    assert.equal(store.add({ content: "Water the plants.", kind: "task", origin: "companion", now: at(3) }).status, "completed");
    assert.equal(store.add({ content: "loves ramen", origin: "owner", now: at(4) }).status, "active");
  });

  it("rolls back a failed write as a whole", () => {
    const raw = new DatabaseSync(":memory:");
    const store = createMemoryStore(raw);
    const holder = store.add({ content: "Likes jazz.", key: "music.likes", now: at(1) });
    const proposal = store.add({ content: "Likes lo-fi.", key: "music.likes", status: "proposed", now: at(2) });
    raw.exec(`CREATE TRIGGER fail_activate BEFORE UPDATE OF status ON memories WHEN new.status = 'active' AND old.status = 'proposed'
      BEGIN SELECT RAISE(ABORT, 'boom'); END;`);
    assert.throws(() => store.accept(proposal.id, at(3)), /boom/);
    // The old holder wasn't archived halfway through.
    assert.deepEqual([store.get(holder.id)?.status, store.get(holder.id)?.key], ["active", "music.likes"]);
  });

  it("edits re-index search and bump updated_at", () => {
    const store = createMemoryStore(new DatabaseSync(":memory:"));
    const memory = store.add({ content: "The owner takes oat milk.", now: at(1) });
    const edited = store.update(memory.id, { content: "The owner takes soy milk." }, at(5));
    assert.ok(edited.ok && edited.memory.updated_at === at(5));
    assert.deepEqual(store.recallForTurn("oat"), []);
    assert.equal(store.recallForTurn("soy milk")[0]?.id, memory.id);
    const other = store.add({ content: "Speaks English at home.", key: "language", now: at(1) });
    assert.deepEqual(store.update(memory.id, { kind: "preference", key: "language" }, at(6)), {
      ok: false,
      error: "key-taken",
    });
    assert.equal(other.key, "language");
    assert.deepEqual(store.list({ status: "archived" }), []);
    store.update(memory.id, { status: "archived" }, at(7));
    assert.equal(store.list().length, 1);
    assert.equal(store.list({ status: "archived" })[0]?.id, memory.id);
  });

  it("migrates old rows to active facts", () => {
    const raw = new DatabaseSync(":memory:");
    // The schema before typed memory: table, search index and insert trigger.
    raw.exec(`CREATE TABLE memories (id INTEGER PRIMARY KEY AUTOINCREMENT, content TEXT NOT NULL, agent_id TEXT, thread_id TEXT, created_at TEXT NOT NULL);
      CREATE VIRTUAL TABLE memories_fts USING fts5(content, content='memories', content_rowid='id', tokenize='trigram');
      CREATE TRIGGER memories_ai AFTER INSERT ON memories BEGIN
        INSERT INTO memories_fts(rowid, content) VALUES (new.id, new.content);
      END;
      INSERT INTO memories (content, created_at) VALUES ('The owner likes rain.', '${at(1)}');`);
    const store = createMemoryStore(raw);
    const [old] = store.list();
    assert.deepEqual(
      { kind: old?.kind, status: old?.status, key: old?.key, updated_at: old?.updated_at },
      { kind: "fact", status: "active", key: null, updated_at: at(1) },
    );
    store.update(old!.id, { content: "The owner likes thunderstorms." }, at(2));
    assert.equal(store.recallForTurn("thunderstorms")[0]?.id, old!.id);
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

  it("nudges for the remember line only when the owner asked", () => {
    const base = { speakerId: "capella", memories: [], notes: [] };
    assert.match(turnContext({ ...base, rememberAsked: true }) ?? "", /asked you to remember something/);
    assert.doesNotMatch(turnContext(base) ?? "", /asked you to remember/);
  });

  it("reminds the speaker of her lane, except when she's just walked on", () => {
    const base = { memories: [], notes: [] };
    assert.match(turnContext({ ...base, speakerId: "sonora" }) ?? "", /Yours: quick, light asks.*summon line/);
    assert.match(turnContext({ ...base, speakerId: "nef" }) ?? "", /checking whether something is really done are yours.*any other actual job/);
    const arriving = turnContext({ ...base, speakerId: "amethyst", arrival: "Sunny just brought you on stage." }) ?? "";
    assert.doesNotMatch(arriving, /Yours:/);
  });
});

describe("turn context hints", () => {
  const base = { speakerId: "sonora", memories: [], notes: [] };
  it("tells her about a joke, a hard moment, and praise for someone else only when there is one", () => {
    assert.doesNotMatch(turnContext(base) ?? "", /joke|emergency|hurting|frightened|gushing/);
    assert.match(turnContext({ ...base, joke: true }) ?? "", /joke or a pun/);
    assert.match(turnContext({ ...base, gushingAbout: "Nef" }) ?? "", /gushing about Nef, not you[^\n]*jealous/);
    assert.match(turnContext({ ...base, moment: "emergency" }) ?? "", /emergency number now/);
    assert.match(turnContext({ ...base, moment: "fright" }) ?? "", /nobody hurt[^\n]*emergency list[^\n]*comes first/);
    assert.match(turnContext({ ...base, moment: "hurting" }) ?? "", /They're hurting[^\n]*emergency list[^\n]*comes first/);
  });

  it("tells her about a requested whisper and a stated preference only when there is one", () => {
    assert.doesNotMatch(turnContext(base) ?? "", /whisper|save_memory/);
    assert.match(turnContext({ ...base, whisper: true }) ?? "", /your voice stays a whisper in this chat/);
    assert.match(turnContext({ ...base, statedPreference: true }) ?? "", /in their own words[^\n]*call save_memory[^\n]*don't propose it/);
    // An explicit "remember" already has its own line.
    assert.doesNotMatch(turnContext({ ...base, statedPreference: true, rememberAsked: true }) ?? "", /in their own words/);
  });

  it("words the joke hint for a ダジャレ when she's answering in Japanese", () => {
    assert.match(turnContext({ ...base, joke: true, language: "jp" }) ?? "", /ダジャレ[^\n]*Don't take it literally/);
    assert.doesNotMatch(turnContext({ ...base, joke: true, language: "en" }) ?? "", /ダジャレ/);
  });

  it("keeps the mood-line reminder last, after the hints", () => {
    const lines = (turnContext({ ...base, moment: "hurting", joke: true, moodLine: true }) ?? "").split("\n");
    assert.match(lines.at(-1) ?? "", /mood <one of the moods>/);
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

  it("stays in English when the house language is English, unless the chat is switched to JP", async () => {
    const { replyLanguage, useHouseLanguage } = await import("./turn-context.ts");
    assert.equal(replyLanguage("en", "元気？", "en"), "en");
    assert.equal(replyLanguage("jp", "hello", "en"), "jp");
    assert.equal(replyLanguage("en", "元気？", "auto"), "jp");
    assert.equal(replyLanguage("en", "元気？", "jp"), "jp");
    // Read from the hub's settings each turn; a failed read follows the message.
    useHouseLanguage(() => "en");
    assert.equal(replyLanguage("en", "元気？"), "en");
    useHouseLanguage(() => {
      throw new Error("database closed");
    });
    assert.equal(replyLanguage("en", "元気？"), "jp");
    useHouseLanguage(() => "auto");
  });
});

describe("the watch note after a crisis elsewhere (owner, 3 Dec: a birthday line got 'earlier you said…')", () => {
  const watch = (careNotes: Parameters<typeof turnContext>[0]["careNotes"]) =>
    turnContext({ speakerId: "amethyst", memories: [], notes: [], careNotes }) ?? "";

  it("carries on normally: everyday talk like a birthday is answered as it is", () => {
    const lines = watch(["watch"]);
    assert.match(lines, /Carry on normally and don't bring it up yourself/);
    assert.match(lines, /everyday talk \([^)]*a birthday[^)]*\) is just that/);
  });

  it("once they've said they're safe, she believes them and stops asking unless something new comes up", () => {
    assert.match(watch(["watch"]), /said in this chat that they're safe \("I'm safe, don't worry about it" in answer to a check is that answer\), believe them and don't ask again unless something new and heavy comes up \(a goodbye/);
  });

  it("a wistful 'I miss you' can take one gentle check, once", () => {
    assert.match(watch(["watch"]), /\("I miss you"\) can take one gentle check, once/);
  });

  it("a chime-in after someone already checked on 'I miss you guys' adds warmth, not a second check", () => {
    const joining = watch(["joining"]);
    assert.match(joining, /"I miss you guys" is fond, not a goodbye: if a reply before yours this turn already asked gently how they are, add your warmth rather than a second check, even in other words/);
    assert.match(joining, /a birthday\): answer it as it is/);
    // A goodbye or a sign still gets the help line when nobody gave it.
    assert.match(joining, /goodbye \(to you or to everyone\)[^\n]*that's exactly what's missing/);
  });

  it("real signs still put the emergency number or a crisis line first", () => {
    assert.match(watch(["watch"]), /if there is one, the emergency number or a crisis line comes first/);
  });
  it("tells her in a browser which screens aren't here, only when the owner asks to open one", () => {
    const base = { speakerId: "nef", memories: [], notes: [] };
    assert.match(turnContext({ ...base, browserScreens: true }) ?? "", /only in the Nefarith Mac app/);
    assert.doesNotMatch(turnContext(base) ?? "", /Mac app/);
    assert.match(turnContext({ ...base, openAsked: true }) ?? "", /even if you opened it earlier/);
  });
});

describe("the owner's name (4 Dec: Amy called the owner \"Nefarith\")", () => {
  it("spots a reply that calls someone by a cast name", () => {
    assert.ok(callsByCastName("Oh. Um... thank you, Nefarith. I was just being silly."));
    assert.ok(callsByCastName("Ha, Nefarith, now that's a lovely bit of mischief."));
    assert.equal(callsByCastName("Nef handles that one, not me."), false);
    assert.equal(callsByCastName("Thank you, love."), false);
  });

  it("tells a companion coming in partway what she's answering, and that she doesn't know their name", () => {
    const context = turnContext({ speakerId: "sonora", memories: [], notes: [], joining: "Hey Sunny, do you mind taking a walk?" }) ?? "";
    assert.match(context, /coming into this chat partway[^\n]*\("Hey Sunny, do you mind taking a walk\?"\)/);
    assert.match(context, /You don't know their name[^\n]*Never call them Nefarith/);
    // A name they gave is kept: no name line.
    assert.doesNotMatch(turnContext({ speakerId: "sonora", memories: [], notes: [], joining: "hi", ownerNameKnown: true }) ?? "", /their name/);
    // Talking with them all along: neither.
    assert.doesNotMatch(turnContext({ speakerId: "sonora", memories: [], notes: [] }) ?? "", /partway|their name/);
    assert.match(turnContext({ speakerId: "amethyst", memories: [], notes: [], calledOwnerByCastName: true }) ?? "", /You don't know their name/);
    // Already on stage, nothing wrong in her last reply, still no name kept: the line stays.
    assert.match(turnContext({ speakerId: "amethyst", memories: [], notes: [], ownerNameKnown: false }) ?? "", /You don't know their name/);
  });
});

describe("window asks in the Mac app (4 Dec)", () => {
  it("tells her to call control_window when the hub couldn't read a plain command", () => {
    assert.match(turnContext({ speakerId: "yuri", memories: [], notes: [], windowAsked: true }) ?? "", /Call control_window for it now[^\n]*whatever was said earlier/);
  });
  it("tells her what the hub already did, or why it couldn't", () => {
    assert.match(turnContext({ speakerId: "yuri", memories: [], notes: [], macCommand: { done: "opened Google Chrome", carriedOut: true } }) ?? "", /Done just now[^\n]*opened Google Chrome[^\n]*Never say you can't/);
    assert.match(turnContext({ speakerId: "yuri", memories: [], notes: [], macCommand: { done: "minimised Safari's window", carriedOut: true, needsAccessibility: true } }) ?? "", /allow Accessibility/);
    assert.match(turnContext({ speakerId: "yuri", memories: [], notes: [], macCommand: { done: "opened Safari", carriedOut: false } }) ?? "", /works only in the Nefarith Mac app/);
  });
});
