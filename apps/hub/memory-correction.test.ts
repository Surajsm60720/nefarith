import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { loadAgents, parseHandoffDirective } from "./agents.ts";
import type { createAnthropic } from "./anthropic.ts";
import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { openDb, type Db } from "./db.ts";
import { createDirectiveGate, isDirective } from "./directive-gate.ts";
import { correctionCount, fixFits, ownerCorrects, plausibleMemory } from "./memory-intent.ts";
import { parseReply } from "./sentences.ts";
import { createSpeechCache } from "./speech-cache.ts";
import { createVoice } from "./voice.ts";

/** The owner says a memory is wrong: a `fix #id` line may apply. */
const CORRECTIONS = [
  "That's wrong.",
  "that's wrong, it's April",
  "No, that's not right.",
  "That is incorrect.",
  "It's not true anymore",
  "that's not quite right — it's April",
  "You got it wrong",
  "you've got that wrong — her name is Meera",
  "You remembered it wrong.",
  "you got my sister's name wrong",
  "You misremembered, it's oat milk",
  "you mixed it up",
  "You're wrong about my birthday.",
  "Not March, it's April.",
  "No, not Tuesday — it's Thursday",
  "not coffee; it's tea",
  "It's not Mira, it's Meera.",
  "It's April, not March.",
  "Actually it's April not March",
  "No, it's April.",
  "No no, April.",
  "I said Thursday, not Tuesday.",
  "I meant Meera, not Mira",
  "That’s not what I said.",
  "I never said that.",
  "Change that.",
  "Please correct that.",
  "update it to oat milk",
  "Can you change that?",
  "could you update that please?",
  "fix that in your memory",
  "Wrong.",
  "Nope, wrong!",
  "change that to April",
  "Great chat. But that's wrong: I moved to Osaka.",
  "違う",
  "違うよ、4月だよ",
  "いや違う。",
  "それ間違ってる",
  "間違っています",
  "覚え間違えてるよ",
  "それは間違いだよ",
  "そうじゃないよ",
  "訂正して",
];

/** Not corrections. These matter most: a false alarm silently rewrites memory. */
const NOT_CORRECTIONS = [
  "What's wrong?",
  "Something went wrong with my build.",
  "Nothing's wrong.",
  "I took the wrong train.",
  "Is that wrong?",
  "Am I wrong?",
  "Don't get me wrong, I love it.",
  "You can't go wrong with jazz.",
  "What did I do wrong?",
  "That's not wrong.",
  "You're not wrong.",
  "You didn't get it wrong.",
  "Don't change that.",
  "No need to change that.",
  "I wouldn't change that.",
  "Not sure, it's late.",
  "Not really, it's fine.",
  "No, it's fine.",
  "No, it's okay.",
  "Nope, it's all good",
  "no, it's nothing",
  "Not bad, it's fun",
  "He said that's wrong.",
  "My teacher thinks that's wrong",
  "Fix that bug in the parser.",
  "Can you fix the build?",
  "Change that file name to notes.md",
  "remember my sister is Meera",
  "I'm not tired, it's just late.",
  "it's not working, it's broken",
  "That's right.",
  "That's correct.",
  "Correct!",
  "Exactly.",
  "yes",
  "It's wrong to skip breakfast?",
  "Wrong number again today, ugh, it's annoying",
  "You're wrong, pizza is great.",
  "Is it wrong if I skip the gym?",
  "I changed that already.",
  "It's updated, thanks",
  "Update: the build passed.",
  // From review: everyday lines that must never open a correction.
  "間違えて電車に乗った",
  "間違えてコーヒーこぼした",
  "No, I'm tired",
  "no i'm tired",
  "No, my day was fine",
  "No it was great",
  "No, it was a long day",
  "No, my sister came over",
  "no it's my turn",
  "no its whatever",
  "no it's not",
  "nope, my bad",
  "it's wrong to lie",
  "that's wrong of him",
  "Maybe that's wrong",
  "if that's wrong tell me",
  "I wonder if that's wrong",
  "that's incorrect lol jk",
  "fix it",
  "fix that",
  "help me fix this",
  "my code is broken, fix it please",
  "let me change that",
  "I have to change it",
  "Not gonna lie, it's nice",
  "not a fan, it's too sweet",
  "Not me, my brother did it",
  "I meant it, not joking",
  "I told you so, not my fault",
  "I said hi to her, not him",
  "That is not correct grammar is it",
  "that's not right... is it",
  "you misheard the song lyrics",
  "It's fine, not great.",
  "No, it's I who should thank you.",
  "違う店に行った",
  "違うの？",
  "間違いない",
  "間違ってないよ",
  "間違いなく美味しい",
  "そうじゃない？",
  "違わないよ",
  "間違えた！",
  "直してくれてありがとう",
];

describe("ownerCorrects", () => {
  for (const text of CORRECTIONS) {
    it(`hears a correction: ${text}`, () => assert.equal(ownerCorrects(text), true));
  }
  for (const text of NOT_CORRECTIONS) {
    it(`ignores: ${text}`, () => assert.equal(ownerCorrects(text), false));
  }
});

describe("fix lines", () => {
  it("parses `fix #id text` and hides it", () => {
    const parsed = parseHandoffDirective("Sorry — April, then.\nfix #12 The owner's birthday is 14 April.\nremember fact The owner likes oat milk.");
    assert.equal(parsed.cleanText, "Sorry — April, then.");
    assert.deepEqual(parsed.fixes, [{ id: 12, content: "The owner's birthday is 14 April." }]);
    assert.equal(parsed.memories.length, 1);
    assert.equal(isDirective("fix #3 The owner is vegetarian."), true);
  });

  it("leaves speech that only starts with “fix” alone", () => {
    assert.equal(isDirective("Fix the bug first."), false);
    assert.equal(isDirective("fix 3 things before lunch"), false);
    const parsed = parseHandoffDirective("Let's go.\nFix 3 things first.");
    assert.deepEqual(parsed.fixes, []);
    assert.equal(parsed.cleanText, "Let's go.\nFix 3 things first.");
  });

  it("caps corrections at two per reply", () => {
    const parsed = parseHandoffDirective("Got it.\nfix #1 A.\nfix #2 B.\nfix #3 C.");
    assert.equal(parsed.fixes.length, 2);
  });

  it("the gate never streams a fix line, and releases a sentence that starts with Fix", () => {
    const gate = createDirectiveGate();
    let shown = "";
    for (const piece of ["April, sorry.", "\nfi", "x #4", " The owner's birthday is 14 April."]) shown += gate.push(piece);
    shown += gate.finish();
    assert.equal(shown.includes("fix"), false);
    assert.equal(shown.trim(), "April, sorry.");

    const speech = createDirectiveGate();
    let said = "";
    for (const piece of ["Right.", "\nFix the", " bug first."]) said += speech.push(piece);
    assert.equal(said.includes("Fix the bug"), true, "plain speech isn't held while streaming");
    said += speech.finish();
    assert.equal(said, "Right.\nFix the bug first.");
  });
});

describe("fix fits what was corrected", () => {
  const before = "The owner's sister Meera's birthday is 14 March.";
  it("accepts a fix about what the owner just said", () => {
    assert.equal(
      fixFits({ before, after: "The owner's sister Meera's birthday is 14 April.", ownerText: "No, Meera's is in April.", recentText: "" }),
      true,
    );
    // The owner only said "that's wrong"; the memory was what she just said.
    assert.equal(
      fixFits({ before, after: "The owner's sister Meera's birthday is 14 April.", ownerText: "That's wrong.", recentText: "Meera's birthday is 14 March!" }),
      true,
    );
  });
  it("refuses a memory nobody was talking about", () => {
    assert.equal(
      fixFits({ before: "The owner's car is a blue Corolla.", after: "The owner's car is red.", ownerText: "That's wrong, it's April.", recentText: "Meera's birthday is 14 March!" }),
      false,
    );
  });
  it("refuses new words unrelated to the old memory and the owner's message", () => {
    assert.equal(fixFits({ before, after: "The owner enjoys skiing in winter.", ownerText: "That's wrong.", recentText: "Meera's birthday is 14 March!" }), false);
  });
  it("refuses fragments", () => {
    assert.equal(plausibleMemory("is the one I'd pick."), false);
    assert.equal(plausibleMemory("April."), false);
    assert.equal(plausibleMemory("The owner likes funk."), true);
    assert.equal(plausibleMemory("妹の誕生日は4月14日。"), true);
  });
  it("counts each correcting sentence", () => {
    assert.equal(correctionCount("That's wrong. And you got my sister's name wrong."), 2);
    assert.equal(correctionCount("That's wrong."), 1);
  });
  it("never reads “Fix #2 is the one I'd pick.” as a fix line", () => {
    assert.deepEqual(parseHandoffDirective("Both work.\nFix #2 is the one I'd pick.").fixes, []);
    assert.equal(isDirective("Fix #2 is the one I'd pick."), false);
    const gate = createDirectiveGate();
    let shown = gate.push("Both work.\nFix #2 is the one I'd pick.");
    shown += gate.finish();
    assert.equal(shown, "Both work.\nFix #2 is the one I'd pick.");
  });
});

type Anthropic = ReturnType<typeof createAnthropic>;

function scripted(replies: string[], contexts: string[]): Anthropic {
  return {
    health: async () => ({ ok: true, detail: "scripted" }),
    async streamReply(args) {
      contexts.push(args.trailingContext ?? "");
      const raw = replies.shift() ?? "…";
      args.handlers.onText(raw);
      const parsed = parseReply(raw);
      args.handlers.onDone({
        text: raw,
        emotion: parsed.emotion,
        model: "claude-haiku-5-5",
        sentences: parsed.sentences,
        latencyMs: 1,
        ttftMs: 1,
        inputTokens: 1,
        outputTokens: 1,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        thinking: "off",
      });
    },
  };
}

function events(body: string) {
  return body
    .split("\n\n")
    .filter(Boolean)
    .map((chunk) => ({
      name: /event: (\w+)/.exec(chunk)?.[1] ?? "",
      data: JSON.parse(/data: (.*)/.exec(chunk)?.[1] ?? "{}"),
    }));
}

describe("fix through a turn", () => {
  const dir = mkdtempSync(join(tmpdir(), "nef-fix-"));
  const cfg = { ...loadConfig(), dataDir: dir, dbPath: join(dir, "test.sqlite"), notesDir: join(dir, "notes") };
  const replies: string[] = [];
  const contexts: string[] = [];
  let db: Db;
  let app: FastifyInstance;
  let threadId = "";

  const say = async (content: string, reply: string) => {
    replies.push(reply);
    const before = contexts.length;
    const all = events((await app.inject({ method: "POST", url: `/api/threads/${threadId}/messages`, payload: { content } })).body);
    return {
      done: all.find((e) => e.name === "done")!.data,
      context: contexts.slice(before).join("\n"),
      shown: all.filter((e) => e.name === "delta").map((e) => e.data.text).join(""),
    };
  };

  beforeAll(async () => {
    db = openDb(cfg);
    app = await createApp({
      cfg,
      db,
      anthropic: scripted(replies, contexts),
      voice: createVoice({ ...cfg, kokoroUrl: "http://127.0.0.1:59999" }),
      speechCache: createSpeechCache(),
      agents: loadAgents(cfg.root),
    });
    threadId = (await app.inject({ method: "POST", url: "/api/threads", payload: {} })).json().thread.id;
  });

  afterAll(async () => {
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("shows every recalled kind with its id", async () => {
    const now = new Date().toISOString();
    const pref = db.memory.add({ content: "The owner likes jazz.", kind: "preference", key: "music.likes", now });
    const fact = db.memory.add({ content: "The owner's sister Meera's birthday is 14 March.", kind: "fact", now });
    const seen = await say("when is Meera's birthday, and what jazz should I play?", "14 March!");
    assert.match(seen.context, new RegExp(`\\[memory preference #${pref.id}\\] The owner likes jazz\\.`));
    assert.match(seen.context, new RegExp(`\\[memory fact #${fact.id}\\] The owner's sister Meera's birthday`));
  });

  it("ignores a fix when the owner didn't say anything was wrong", async () => {
    const fact = db.memory.list({ kind: "fact" })[0]!;
    const turn = await say("Meera's birthday is coming up", `Oh nice.\nfix #${fact.id} The owner's sister Meera's birthday is 14 April.`);
    assert.deepEqual(turn.done.updated, []);
    assert.equal(turn.shown.includes("fix"), false, "still hidden");
    assert.equal(db.memory.get(fact.id)!.content, "The owner's sister Meera's birthday is 14 March.");
  });

  it("applies a fix after “that's wrong”, even when the words don't match the memory", async () => {
    const fact = db.memory.list({ kind: "fact" })[0]!;
    const turn = await say("No, that's wrong. It's April.", `April — sorry.\nfix #${fact.id} The owner's sister Meera's birthday is 14 April.`);
    assert.deepEqual(turn.done.updated, [
      { id: fact.id, before: "The owner's sister Meera's birthday is 14 March.", after: "The owner's sister Meera's birthday is 14 April." },
    ]);
    assert.equal(turn.shown.trim(), "April — sorry.");
    const row = db.memory.get(fact.id)!;
    assert.equal(row.status, "active");
    assert.equal(row.kind, "fact");
  });

  it("keeps a preference's key when its words are corrected", async () => {
    const pref = db.memory.list({ kind: "preference" }).find((m) => m.key === "music.likes")!;
    const turn = await say("you got it wrong, it's funk not jazz", `Funk. Noted.\nfix #${pref.id} The owner likes funk.`);
    assert.equal(turn.done.updated.length, 1);
    const row = db.memory.get(pref.id)!;
    assert.equal(row.content, "The owner likes funk.");
    assert.equal(row.key, "music.likes");
  });

  it("never applies a fix about something else, and only one per correction", async () => {
    const now = new Date().toISOString();
    const tea = db.memory.add({ content: "The owner drinks green tea every morning.", kind: "fact", now });
    const walk = db.memory.add({ content: "The owner walks the dog at seven.", kind: "fact", now });
    await say("what do I drink in the morning, and when do I walk the dog?", "Green tea, and the dog at seven.");
    const one = await say(
      "That's wrong, it's black tea.",
      `Black tea, got it.\nfix #${tea.id} The owner drinks black tea every morning.\nfix #${walk.id} The owner walks the dog at eight.`,
    );
    assert.deepEqual(one.done.updated.map((u: { id: number }) => u.id), [tea.id], "one correction, one fix");
    assert.equal(db.memory.get(walk.id)!.content, "The owner walks the dog at seven.");
    const unrelated = await say("That's wrong.", `Sorry.\nfix #${walk.id} The owner enjoys skiing in winter.`);
    assert.deepEqual(unrelated.done.updated, []);
  });

  it("undoes a correction until the next edit", async () => {
    const tea = db.memory.list({ kind: "fact" }).find((m) => m.content.includes("black tea"))!;
    assert.equal(tea.previous_content, "The owner drinks green tea every morning.");
    const undo = await app.inject({ method: "POST", url: `/api/memories/${tea.id}/undo-correction`, payload: {} });
    assert.equal(undo.statusCode, 200);
    assert.equal(undo.json().memory.content, "The owner drinks green tea every morning.");
    assert.equal(undo.json().memory.previous_content, null);
    const again = await app.inject({ method: "POST", url: `/api/memories/${tea.id}/undo-correction`, payload: {} });
    assert.equal(again.statusCode, 409);

    const now = new Date().toISOString();
    assert.ok(db.memory.correct(tea.id, "The owner drinks black tea every morning.", now));
    db.memory.update(tea.id, { content: "The owner drinks oolong every morning." }, now);
    assert.equal(db.memory.get(tea.id)!.previous_content, null, "an owner edit settles it");
    assert.equal((await app.inject({ method: "POST", url: `/api/memories/${tea.id}/undo-correction`, payload: {} })).statusCode, 409);
    assert.equal((await app.inject({ method: "POST", url: "/api/memories/99999/undo-correction", payload: {} })).statusCode, 404);
  });

  it("never touches proposed, archived, completed or unrecalled rows", async () => {
    const now = new Date().toISOString();
    const proposed = db.memory.add({ content: "The owner wakes at 6.", kind: "preference", status: "proposed", now });
    const archived = db.memory.add({ content: "The owner drinks cola.", kind: "fact", now });
    db.memory.update(archived.id, { status: "archived" }, now);
    const done = db.memory.add({ content: "Book the dentist.", kind: "task", now });
    db.memory.completeTask(done.id, now);
    const unrelated = db.memory.add({ content: "The owner's car is a blue Corolla.", kind: "fact", now });
    const turn = await say(
      "That's wrong.",
      [
        "Sorry.",
        `fix #${proposed.id} The owner wakes at 7.`,
        `fix #${archived.id} The owner drinks tea.`,
      ].join("\n"),
    );
    assert.deepEqual(turn.done.updated, []);
    const again = await say("That's wrong.", `Sorry.\nfix #${done.id} Book the vet.\nfix #${unrelated.id} The owner's car is red.`);
    assert.deepEqual(again.done.updated, []);
    assert.equal(db.memory.get(proposed.id)!.content, "The owner wakes at 6.");
    assert.equal(db.memory.get(proposed.id)!.status, "proposed");
    assert.equal(db.memory.get(archived.id)!.content, "The owner drinks cola.");
    assert.equal(db.memory.get(done.id)!.content, "Book the dentist.");
    assert.equal(db.memory.get(unrelated.id)!.content, "The owner's car is a blue Corolla.");
  });
});

describe("directive blocks with a stray emotion tag", () => {
  it("hides and parses directive lines followed only by an emotion tag", () => {
    const reply = "April it is.\nfix #3 The owner's sister Meera's birthday is 14 April.\n[emotion:quiet]\nremember fact The owner likes oat milk.\n[emotion:bright]";
    const parsed = parseHandoffDirective(reply);
    assert.equal(parsed.cleanText, "April it is.");
    assert.equal(parsed.fixes.length, 1);
    assert.equal(parsed.memories.length, 1);
    const gate = createDirectiveGate();
    let shown = "";
    for (const piece of reply.match(/[\s\S]{1,7}/g)!) shown += gate.push(piece);
    shown += gate.finish();
    assert.equal(shown.trim(), "April it is.");
  });
});
