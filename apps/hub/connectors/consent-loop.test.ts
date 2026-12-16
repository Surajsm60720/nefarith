import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, it } from "vitest";
import type { ToolCall } from "../memory-tools.ts";
import { createLifeosConnector } from "./builtin/lifeos.ts";
import { confirmAnswer, declines, offeredKinds, requestedKinds, sameTitle } from "./consent.ts";
import { macCalendar, scriptedHub, settled } from "./turn-harness.ts";
import type { ConnectorAdapter } from "./types.ts";

/**
 * 11 Dec, thread 5b46cd67: the owner asked for two LifeOS events and said yes eleven times; nothing was
 * ever sent. These replay that chat through whole turns and pin the owner's rule:
 * 1. a clear request plus a read-back they say yes to sends;
 * 2. a yes is any affirmative reply that doesn't change or refuse the change;
 * 3. after a yes, the same change made again with its fields fixed runs, with no second read-back;
 * 4. she asks about one change at most three times: the next yes or standing request sends it;
 * 5. a connector turning down the fields doesn't cost a new yes.
 * And the protections stay: nothing is sent on a question, a change, a no, or when nothing was asked.
 */

const FIXTURE = readFileSync(join(import.meta.dirname, "builtin", "fixtures", "lifeos-snapshot.json"), "utf8");
const base = realpathSync.native(mkdtempSync(join(tmpdir(), "nef-consent-loop-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

/** Fri 11 Dec 2026, 14:06 in Kolkata, as in the chat. */
const NOW = Date.parse("2026-12-11T08:36:00Z");

type Intent = { op: string; fields: { title: string; subCategory: string | null; eventType: string | null; start: string } };

/** A LifeOS on its own folder (a fresh one per test), optionally turning down the next sends with `fail`. */
function lifeosHub(name: string) {
  const folder = join(base, name);
  mkdirSync(folder);
  writeFileSync(join(folder, "snapshot.json"), FIXTURE);
  const real = createLifeosConnector({ now: () => NOW, timeZone: () => "Asia/Kolkata" });
  const refusals: string[] = [];
  const adapter: ConnectorAdapter = {
    ...real,
    async invoke(action, params, ctx) {
      const why = refusals.shift();
      if (why && action === "add_event") throw new Error(why);
      return real.invoke(action, params, ctx);
    },
  };
  const apple = macCalendar("applecalendar", "Apple Calendar", []);
  const hub = scriptedHub([adapter, apple.adapter], name);
  assert.ok(hub.db.connectors.patch("lifeos", { config: { folder } }, { native: true }).ok);
  const thread = hub.db.createThread(`${name}-thread`, "New chat", new Date().toISOString(), "nef");
  let tag = 0;
  const say = async (content: string, step: { calls?: ToolCall[]; words: string }) => {
    hub.script.push({ calls: step.calls ?? [], words: `mood calm 0.4\n${step.words}` });
    const before = hub.rounds.length;
    await hub.runTurn({ thread: hub.db.getThread(thread.id)!, content, source: "typed", speak: false, emit: () => {} });
    const saved = hub.db.listMessages(thread.id).filter((message) => message.role === "assistant").at(-1)!;
    return { saved, results: hub.rounds.slice(before).flatMap((round) => round.results), context: hub.trailing.at(-1) ?? "" };
  };
  const add = (params: Record<string, unknown>, connector = "lifeos"): ToolCall => ({
    id: `toolu_${connector}_${(tag += 1)}`,
    name: "connector_invoke",
    input: { connector, action: connector === "lifeos" ? "add_event" : "add", params: connector === "lifeos" ? settled(params) : params },
  });
  const sent = (): Intent[] => {
    const dir = join(folder, "intents", "pending");
    return existsSync(dir) ? readdirSync(dir).map((file) => JSON.parse(readFileSync(join(dir, file), "utf8")) as Intent) : [];
  };
  return { hub, db: hub.db, thread, say, add, sent, refuse: (why: string) => refusals.push(why), apple };
}

/** The two events as she finally sent them (calls 158 and 159 in the audit). */
const WUWA = { title: "4.0 live stream at 4:30 p.m. today", category: "game", subCategory: "Wuthering Waves", eventType: "livestream", start: "2026-12-11T16:30" };
const HSR = { title: "4.8 live stream at 5 p.m. today", category: "game", subCategory: "Honkai Star Rail", eventType: "livestream", start: "2026-12-11T17:00" };
const READ_BACK = /Add “4\.0 live stream at 4:30 p\.m\. today”, Fri 11 Dec 16:30, Wuthering Waves, livestream, one-off, no reminder, no note; LifeOS adds it when it next opens\./;

/** The owner's words from the chat, in order. */
const CHAT = {
  ask: "Can you go ahead and create two additional events for today. One is for Wundering Waves, which is at four thirty p.m. It is a live stream. The title should be four point zero live stream at four thirty p.m. today. And the second one is for Hong Kai Star Rail, which is a the three point sorry four point eight live.",
  retry: "You try again for these two, and if you have any questions for any of the fields, can you go ahead and ask me for the same.",
  lifeos: "Ah, I don't want it to be on Google Calendar, Apple Calendar. I want it to be in Life OS.",
  details:
    "Yeah, so for four point oh Wethering Wave Stream at four thirty p.m. Add the subcategory as a live stream, and the main category should be, ah games and it should be Wethering Waves. For four point eight Hongkai Star Rail Stream, it should be at five p.m. today itself, and obviously the subcategory and subcategory remains the same, and the main category should be games. The game chosen should be Hongkai Star Rail.",
  firstYes: "Yes, and give me the confirmation for the same, so that I can look in the app itself and see if the notification pops up.",
};

/** The chat up to her last read-back before the first yes: the request, Apple Calendar, LifeOS, the details. */
async function upToTheFirstYes(env: ReturnType<typeof lifeosHub>) {
  // The first clear request: "create two events" (11 Dec: the plural wasn't heard, and both adds were refused).
  const first = await env.say(CHAT.ask, {
    calls: [
      env.add({ title: "4.0 live stream at 4:30 p.m. today", date: "2026-12-11", time: "16:30", notes: "Wuthering Waves live stream" }, "applecalendar"),
      env.add({ title: "4.0 live stream at 4:30 p.m. today", start: "2026-12-11T16:30:00", end: "2026-12-11T17:30:00", notes: "Wuthering Waves live stream" }, "applecalendar"),
    ],
    words: "わかった、今日の4時半にWundering Wavesのライブ配信、カレンダーに入れるね。",
  });
  assert.deepEqual(first.results.map((result) => result.status), ["declined", "pending"]);
  assert.match(first.results[0]!.content, /That didn't fit Apple Calendar's add/);

  await env.say(CHAT.retry, { words: "Before I do, one question for you: what's the end time for each?" });

  // "I don't want it on Google Calendar, I want it in LifeOS" moves the request; it doesn't end it.
  const moved = await env.say(CHAT.lifeos, {
    calls: [env.add({ ...WUWA, subCategory: "Wuthering Waves" }), env.add({ ...HSR, title: "4.8 live stream today", start: "2026-12-11" })],
    words: "Got it, LifeOS it is. Want me to add both to LifeOS for today?",
  });
  assert.deepEqual(moved.results.map((result) => result.status), ["pending", "pending"]);

  // The details: the same two changes again, the second now at 5 p.m.
  const detailed = await env.say(CHAT.details, {
    calls: [env.add(WUWA), env.add(HSR)],
    words: "Both go into LifeOS for today, with the game and livestream type set. Want me to add both now?",
  });
  assert.deepEqual(detailed.results.map((result) => result.status), ["pending", "pending"]);
  assert.match(detailed.saved.content, READ_BACK);
  assert.deepEqual(env.sent(), []);
  return detailed;
}

describe("11 Dec, replayed: a yes sends the change", () => {
  it("sends both events on the first yes, as the owner said it", async () => {
    const env = lifeosHub("replay-first-yes");
    await upToTheFirstYes(env);
    const yes = await env.say(CHAT.firstYes, { words: "Both are on their way to LifeOS." });
    assert.match(yes.context, /They said yes, so the hub carried out the 2 changes you read back/);
    assert.deepEqual(
      env.sent().map((intent) => [intent.op, intent.fields.title, intent.fields.subCategory, intent.fields.eventType, intent.fields.start]).sort(),
      [
        ["add", "4.0 live stream at 4:30 p.m. today", "Wuthering Waves", "livestream", "2026-12-11T11:00:00Z"],
        ["add", "4.8 live stream at 5 p.m. today", "Honkai Star Rail", "livestream", "2026-12-11T11:30:00Z"],
      ],
    );
    // Nothing waits any more, and nothing was sent twice.
    assert.deepEqual(env.db.connectors.pendingChanges(), []);
  });

  it("sends them when the yes talks over her read-back (11 Dec: four yeses said over it were each cancelled)", async () => {
    const env = lifeosHub("replay-talk-over");
    const detailed = await upToTheFirstYes(env);
    // What app.ts takeThread does when the owner's message carries an interruption: the read-back is still in
    // what was kept of her reply, so it waits for this message as its answer.
    env.db.connectors.speechStopped([detailed.saved.id], { markOnly: true });
    env.db.connectors.speechStopped([detailed.saved.id], { heard: (id) => env.db.getMessage(id)?.content ?? null });
    assert.equal(env.db.connectors.pendingChanges().length, 2);
    await env.say("yes go ahead", { words: "Sent." });
    assert.equal(env.sent().length, 2);
  });

  it("still cancels a read-back they cut off before hearing it", async () => {
    const env = lifeosHub("replay-cut-off");
    const detailed = await upToTheFirstYes(env);
    env.db.connectors.speechStopped([detailed.saved.id], { heard: () => "Both go into LifeOS for today—" });
    assert.deepEqual(env.db.connectors.pendingChanges(), []);
    await env.say("yes", { words: "Okay." });
    assert.deepEqual(env.sent(), []);
  });

  it("sends them on the later yeses too, with her name, capitals, the count and the place in them", async () => {
    for (const [index, answer] of ["yes go ahead", "YES GO AHEAD NEF!!!", "YES GO AHEAD WITH BOTH NEF!!!", "please go ahead with both of them", "yes, add both", "Yes, add both to LIfeOS", "Yes, add them."].entries()) {
      const env = lifeosHub(`replay-yes-${index}`);
      await upToTheFirstYes(env);
      await env.say(answer, { words: "Sent." });
      assert.equal(env.sent().length, 2, answer);
    }
  });

  it("sends them when she names them in her own words with nothing waiting, and they say yes (08:46)", async () => {
    const env = lifeosHub("replay-own-words");
    await upToTheFirstYes(env);
    // Something else in between, so what waited is gone; then she asks about both in her own words, with no call.
    await env.say("hmm", { words: "Neither one went in yet." });
    await env.say("and the notification should be on", {
      words: "Both are waiting on your yes: the 4.0 live stream at 4:30 p.m. today and the 4.8 live stream at 5 p.m. today, as livestreams under games. Should I go ahead with both?",
    });
    assert.deepEqual(env.db.connectors.pendingChanges(), []);
    const yes = await env.say("Yes, add both to LIfeOS", { calls: [env.add(WUWA), env.add(HSR)], words: "Sent both." });
    assert.deepEqual(yes.results.map((result) => result.status), ["read", "read"]);
    assert.match(yes.results[0]!.content, /^Done now, with no read-back \(they already said yes to this change\)/);
    assert.equal(env.sent().length, 2);
    assert.deepEqual(env.db.connectors.pendingChanges(), []);
  });
});

describe("rule 2: what a yes is", () => {
  it("takes any affirmative answer that neither changes nor refuses the change", () => {
    for (const text of [
      "yes", "yeah", "go ahead", "please do", "add them", "add both", "send it", "yes add both to LifeOS", "YES GO AHEAD NEF!!!",
      "please go ahead with both of them", "はい", "お願い", "いいよ", "Yes, add them.", "yes, add both", "Yes, add both to LIfeOS",
      "yes go ahead and add them", "Go ahead Nef", "yes please, both of them", CHAT.firstYes,
    ]) {
      assert.equal(confirmAnswer(text, ["add"]), "yes", text);
    }
    assert.equal(confirmAnswer("send them", ["edit"]), "yes");
    assert.equal(confirmAnswer("delete both", ["delete"]), "yes");
  });

  it("never takes a change or a refusal as a yes", () => {
    for (const text of ["yes but at 6", "no", "wait", "don't", "Yes, add both at 6", "yes, with Sam", "yes, add both to Google Calendar instead", "yes but only the first one", "Yes, and make it 6pm", "Yes, and call it Stream night", "yes go ahead, tomorrow", "no, add both", CHAT.details]) {
      assert.notEqual(confirmAnswer(text, ["add"]), "yes", text);
    }
    assert.equal(confirmAnswer("yes but at 6", ["add"]), "no");
    assert.equal(confirmAnswer("wait", ["add"]), "no");
    assert.equal(confirmAnswer("don't", ["add"]), "no");
  });

  it("hears the chat's first request, and a move to LifeOS isn't a no", () => {
    assert.deepEqual(requestedKinds(CHAT.ask), ["add"]);
    assert.deepEqual(requestedKinds("create two events for Friday"), ["add"]);
    assert.deepEqual(requestedKinds("put both in LifeOS"), ["add"]);
    assert.equal(declines(CHAT.lifeos), false);
    assert.equal(declines("I don't want it anymore"), true);
    assert.equal(declines("I don't want it"), true);
    // "Should I go ahead with both?" after the read-back offers what it reads back.
    assert.deepEqual(offeredKinds("Add “4.0 live stream at 4:30 p.m. today”, Fri 11 Dec 16:30. Add “4.8 live stream”, Fri 11 Dec 17:00. Should I go ahead with both?"), ["add"]);
    assert.deepEqual(offeredKinds("Say yes and I'll add both."), ["add"]);
  });

  it("tells the same event near enough from another", () => {
    assert.equal(sameTitle("4.0 live stream at 4:30 p.m. today", "4.0 Wuthering Waves live stream at 4:30 p.m."), true);
    assert.equal(sameTitle("4.8 live stream today", "4.8 live stream at 5 p.m. today"), true);
    assert.equal(sameTitle("4.0 live stream at 4:30 p.m. today", "4.8 live stream at 5 p.m. today"), false);
    assert.equal(sameTitle("Dentist", "Gym"), false);
  });
});

describe("rules 3 and 5: after a yes, the same change with its fields fixed runs", () => {
  it("runs her corrected call in the turn of the yes, after LifeOS turned the first one down", async () => {
    const env = lifeosHub("rule-3");
    await env.say("add the Wuthering Waves 4.0 live stream to LifeOS today at 4:30pm", { calls: [env.add(WUWA)], words: "Shall I?" });
    env.refuse("LifeOS can't take that game name right now");
    // Her yes runs it; LifeOS turns it down; she calls again with the title worded differently: it runs.
    const fixed = { ...WUWA, title: "4.0 Wuthering Waves live stream at 4:30 p.m." };
    const yes = await env.say("yes", { calls: [env.add(fixed)], words: "Sent it." });
    assert.match(yes.context, /it didn't go through/);
    assert.equal(yes.results[0]!.status, "read");
    assert.match(yes.results[0]!.content, /they already said yes to this change/);
    assert.deepEqual(env.sent().map((intent) => intent.fields.title), ["4.0 Wuthering Waves live stream at 4:30 p.m."]);
    assert.deepEqual(env.db.connectors.pendingChanges(), []);
  });

  it("rule 5: a call LifeOS's fields turn down, then the fixed one, both after the yes: no new yes", async () => {
    const env = lifeosHub("rule-5");
    await env.say("add the Wuthering Waves 4.0 live stream to LifeOS today at 4:30pm", { calls: [env.add(WUWA)], words: "Shall I?" });
    env.refuse("LifeOS refused the event");
    const { start, ...rest } = WUWA;
    const yes = await env.say("Yes, add it.", { calls: [env.add({ ...rest, startTime: start, game: "Wuthering Waves" }), env.add(WUWA)], words: "Sent it." });
    assert.deepEqual(yes.results.map((result) => result.status), ["declined", "read"]);
    assert.match(yes.results[0]!.content, /Unrecognized key/);
    assert.equal(env.sent().length, 1);
  });

  it("doesn't run another change on that yes, or the same one a second time in that turn", async () => {
    const env = lifeosHub("rule-3-other");
    await env.say("add the Wuthering Waves 4.0 live stream to LifeOS today at 4:30pm", { calls: [env.add(WUWA)], words: "Shall I?" });
    const yes = await env.say("yes", { calls: [env.add(WUWA), env.add(HSR)], words: "Done." });
    // The yes ran the one read back and settled the request: the same call again sends nothing twice, and a
    // different event isn't taken on that yes.
    assert.deepEqual(yes.results.map((result) => result.status), ["refused", "refused"]);
    assert.deepEqual(env.sent().map((intent) => intent.fields.title), [WUWA.title]);
  });
});

describe("rule 4: never a fourth ask", () => {
  it("sends on the next standing request after she has asked three times", async () => {
    const env = lifeosHub("rule-4");
    const ask = "add the Wuthering Waves 4.0 live stream to LifeOS today at 4:30pm";
    const statuses: string[] = [];
    for (const [index, said] of [ask, "hmm", "one sec, let me think"].entries()) {
      const turn = await env.say(said, { calls: [env.add({ ...WUWA, notes: `try ${index}` })], words: "Want me to add it?" });
      statuses.push(...turn.results.map((result) => result.status));
    }
    assert.deepEqual(statuses, ["pending", "pending", "pending"]);
    assert.deepEqual(env.sent(), []);
    const fourth = await env.say("try again", { calls: [env.add(WUWA)], words: "Sent." });
    assert.equal(fourth.results[0]!.status, "read");
    assert.match(fourth.results[0]!.content, /you've asked them about this change 3 times/);
    assert.equal(env.sent().length, 1);
  });

  it("starts counting again after a change, and a no ends it", async () => {
    const env = lifeosHub("rule-4-reset");
    const ask = "add the Wuthering Waves 4.0 live stream to LifeOS today at 4:30pm";
    await env.say(ask, { calls: [env.add(WUWA)], words: "Want me to add it?" });
    await env.say("hmm", { calls: [env.add(WUWA)], words: "Want me to add it?" });
    // A change: it's another change now, so the asks start again.
    await env.say("yes but at 5pm", { calls: [env.add({ ...WUWA, start: "2026-12-11T17:00" })], words: "Want me to add it at 5?" });
    const after = await env.say("try again", { calls: [env.add({ ...WUWA, start: "2026-12-11T17:00" })], words: "Want me to add it at 5?" });
    assert.equal(after.results[0]!.status, "pending");
    await env.say("no", { words: "Okay, not adding it." });
    assert.deepEqual(env.sent(), []);
  });
});

describe("the protections stay", () => {
  it("sends nothing on a question, even with a change held", async () => {
    const env = lifeosHub("guard-question");
    await env.say("add the Wuthering Waves 4.0 live stream to LifeOS today at 4:30pm", { calls: [env.add(WUWA)], words: "Shall I?" });
    const asked = await env.say("what's on in LifeOS today?", { calls: [env.add(WUWA)], words: "Nothing yet." });
    assert.notEqual(asked.results[0]!.status, "read");
    assert.deepEqual(env.sent(), []);
  });

  it("sends nothing when they never asked for a change, whatever they say yes to", async () => {
    const env = lifeosHub("guard-unasked");
    await env.say("tell me a joke", { words: "Want to hear another one?" });
    const yes = await env.say("yes", { calls: [env.add(WUWA)], words: "Here's one." });
    assert.equal(yes.results[0]!.status, "refused");
    assert.match(yes.results[0]!.content, /^Not done yet: they haven't asked you to add/);
    assert.deepEqual(env.sent(), []);
  });

  it("sends nothing on a yes with a change in it, or a no", async () => {
    for (const answer of ["yes but at 6", "no", "wait", "Yes, and make it 6pm"]) {
      const env = lifeosHub(`guard-${answer.replace(/\W+/g, "-")}`);
      await env.say("add the Wuthering Waves 4.0 live stream to LifeOS today at 4:30pm", { calls: [env.add(WUWA)], words: "Shall I?" });
      await env.say(answer, { words: "Okay." });
      assert.deepEqual(env.sent(), [], answer);
    }
  });
});
