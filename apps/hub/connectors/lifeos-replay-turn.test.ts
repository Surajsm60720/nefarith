import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, it } from "vitest";
import type { ToolCall, ToolOutcome } from "../memory-tools.ts";
import { createLifeosConnector } from "./builtin/lifeos.ts";
import { startsLifeosAdd } from "./builtin/lifeos-draft.ts";
import type { MacEvent } from "./builtin/applecalendar.ts";
import { event, macCalendar, scriptedHub } from "./turn-harness.ts";

/**
 * 14 Dec (owner): "consent is still too strict". Their LifeOS add took four yeses and asked the repeat and the
 * reminder twice. This replays that chat word for word through whole turns, with the calls her model really made
 * (the hub's connector log for it), and then the variants around it. Dry runs on a temp folder with a made-up
 * snapshot: never the owner's real LifeOS.
 *
 * What counts as asking them again: a read-back waiting for a yes, a refusal that tells her they haven't asked
 * (she then asks "want me to add it?"), and a question about a detail they had already answered.
 */

const FIXTURE = readFileSync(join(import.meta.dirname, "builtin", "fixtures", "lifeos-snapshot.json"), "utf8");
const base = realpathSync.native(mkdtempSync(join(tmpdir(), "nef-lifeos-replay-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

/** Mon 14 Dec 2026, 14:25 in Kolkata, as in the real chat: "Wednesday" is the 16th. */
const NOW = Date.parse("2026-12-14T08:55:00Z");

function lifeosHub(name: string) {
  const folder = join(base, name);
  mkdirSync(folder);
  writeFileSync(join(folder, "snapshot.json"), FIXTURE);
  const lifeos = createLifeosConnector({ now: () => NOW, timeZone: () => "Asia/Kolkata" });
  const hub = scriptedHub([lifeos], `lifeos-replay-${name}`);
  const { db, script, rounds } = hub;
  assert.ok(db.connectors.patch("lifeos", { config: { folder } }, { native: true }).ok);
  assert.ok(db.connectors.patch("lifeos", { enabled: true, allowChanges: true }, { native: true }).ok);
  // As on the owner's Mac: "Ask me first" stays on.
  assert.equal(db.connectors.view("lifeos")?.askFirst ?? true, true);
  const thread = db.createThread(`replay-${name}`, "New chat", new Date().toISOString(), "nef");
  const sent = () => {
    const dir = join(folder, "intents", "pending");
    return existsSync(dir) ? readdirSync(dir).map((file) => JSON.parse(readFileSync(join(dir, file), "utf8"))) : [];
  };
  /** What the hub made her ask again over the whole chat. */
  const tally = { readBacks: 0, notAsked: 0, repeated: [] as string[], questions: [] as string[] };
  const answered = new Set<string>();
  const QUESTION_FIELDS: [RegExp, string][] = [
    [/Does it repeat/, "recurrence"],
    [/Want a reminder/, "notifications"],
    [/How long does it last/, "durationSeconds"],
    [/What's it called/, "title"],
    [/When does it start/, "start"],
  ];
  let tag = 0;
  const say = async (content: string, calls: Record<string, unknown>[], words: string) => {
    script.push({ calls: calls.map((params): ToolCall => ({ id: `toolu_replay_${(tag += 1)}`, name: "connector_invoke", input: { connector: "lifeos", action: "add_event", params } })), words: `mood calm 0.4\n${words}` });
    const before = rounds.length;
    await hub.runTurn({ thread: db.getThread(thread.id)!, content, source: "voice", speak: false, emit: () => {} });
    const results: ToolOutcome[] = rounds.slice(before).flatMap((round) => round.results);
    const asked = new Set<string>();
    for (const result of results) {
      if (result.status === "pending") tally.readBacks += 1;
      if (/haven't asked you to/.test(result.content)) tally.notAsked += 1;
      if (/Not read back yet\./.test(result.content)) {
        tally.questions.push(result.content);
        for (const [pattern, field] of QUESTION_FIELDS) if (pattern.test(result.content)) asked.add(field);
      }
    }
    // Asked in an earlier turn and answered since, then asked again: a repeated question.
    for (const field of asked) if (answered.has(field)) tally.repeated.push(field);
    return { results, saved: db.listMessages(thread.id).filter((message) => message.role === "assistant").at(-1)!.content, asked, answer: (...fields: string[]) => fields.forEach((field) => answered.add(field)) };
  };
  return { say, sent, tally, db, threadId: thread.id };
}

/** The event she sent on the owner's third message (the connector log, 14 Dec 08:55:48). */
const CALL_188 = { title: "7.3 Launch", category: "game", subCategory: "Genshin Impact", eventType: "updateRelease", start: "2026-12-16", isAllDay: true };

describe("14 Dec, replayed: the 7.3 launch in LifeOS", { timeout: 30_000 }, () => {
  it("sends on their go-ahead once every detail is theirs: no read-back, no repeated question, no second yes", async () => {
    const { say, sent, tally } = lifeosHub("real");
    // 1. Nef asked for the details herself, with no call.
    const t1 = await say("Hey Nef, uh, can you go ahead and add an event for me in Live OS real quick.", [], "Sure. What's the event: the title, the day, and the time? And which category, irl or a game?");
    assert.equal(t1.results.length, 0);

    // 3. Title, day, all day, game, "Gen GenImpact", and "go ahead": she sent it (and, in the same reply, again
    // with no repeat). The hub asks, in one question, a check on the game and the type she picked, which their
    // words don't say. (16 Dec review: the repeat and the reminder are never asked; the read-back says them.)
    const t3 = await say(
      "Okay, so it's the seven point three launch, on Wednesday, the sixteenth December, twenty twenty six. There is no time for it. It's a all day event. So, go ahead and put that. And obviously the category is games, and the subcategory is Gen GenImpact.",
      [CALL_188, { ...CALL_188, recurrence: null }],
      "Adding that now.\nQuick question before I add it: does it repeat, or is it a one-off?\nWant a reminder for it? Say 30 minutes before, or 9 pm that day, or no reminder.\nNothing was changed yet.",
    );
    // Her two calls join the draft in order: the first is asked everything at once.
    const first = t3.results.map((result) => result.content).join("\n");
    assert.match(first, /Ask them all of this at once, as one short question/);
    assert.match(first, /“Is that Genshin Impact\?”/);
    assert.match(first, /“Is it an update release, or another kind of event\?”/);
    assert.doesNotMatch(first, /“Does it repeat|“Want a reminder/);
    // Her second call in the same reply asks the same question, never a second one.
    for (const result of t3.results) assert.match(result.content, /“Is that Genshin Impact\?”/);
    assert.deepEqual(sent(), []);

    // 5. One-off, "no need for any reminders", "just go ahead": an answer, never a no to the event. She made no call.
    const t5 = await say(
      "Ah yeah, it's a one-off event, and there is no need for any reminders as such. So just go ahead put the event so that I can quickly see it in my Life OS application.",
      [],
      "Okay, I'll add it to LifeOS as an all-day event on Wednesday the 16th, under Games, Genshin Impact... wait, you said Gen Impact, so I'll confirm: is that Genshin Impact, and is the event type \"in-game event\"?",
    );
    t5.answer("recurrence", "notifications");

    // 7. The game and the type, in their words: every detail is filled and theirs, and they've said go ahead.
    // Her call (the log's 190) runs at once.
    const t7 = await say(
      "Ah yeah, the game is Genshin Impact, and the type of event is going to be a update release. If that is one of the subcategories present.",
      [CALL_188],
      "Done. It's waiting for LifeOS.",
    );
    assert.equal(t7.results[0]!.status, "read");
    assert.match(t7.results[0]!.content, /^Done now, with no read-back \(they already told you to go ahead\): Add “7\.3 Launch”, Wed 16 Dec \(all day\), Genshin Impact, update release/);
    assert.match(t7.saved, /Done: /);

    const intents = sent();
    assert.equal(intents.length, 1);
    assert.deepEqual(
      { ...intents[0].fields },
      // Wed 16 Dec, all day, on their clock (Kolkata).
      { title: "7.3 Launch", category: "game", subCategory: "Genshin Impact", eventType: "updateRelease", start: "2026-12-15T18:30:00Z", isAllDay: true, durationSeconds: null, notes: "", locations: [], expenses: null, recurrence: null, notifications: [] },
    );
    // Before: 4 yeses, a read-back, two "they haven't asked" refusals, and the repeat and reminder asked twice.
    // Now: no read-back, no refusal, nothing asked twice.
    assert.deepEqual({ readBacks: tally.readBacks, notAsked: tally.notAsked, repeated: tally.repeated }, { readBacks: 0, notAsked: 0, repeated: [] });
  });
});

/** Every detail settled, as she'd send it once they've answered. */
const WHOLE = { ...CALL_188, recurrence: null, notifications: [] };

describe("variants of the same add", { timeout: 30_000 }, () => {
  it("a go-ahead in the first message, with everything in it: sent with no question and no read-back", async () => {
    const { say, sent, tally } = lifeosHub("first");
    const once = await say(
      "Add the 7.3 launch to LifeOS: Genshin Impact, an update release, Wednesday the 16th, all day, one-off, no reminder. Go ahead.",
      [WHOLE],
      "Done.",
    );
    assert.equal(once.results[0]!.status, "read");
    assert.equal(sent().length, 1);
    assert.deepEqual({ readBacks: tally.readBacks, questions: tally.questions.length }, { readBacks: 0, questions: 0 });
  });

  it("details over three messages, the go-ahead with the last: one question, then sent", async () => {
    const { say, sent, tally } = lifeosHub("three");
    await say("add an event to LifeOS", [{}], "What's it called, when is it, and is it a game?");
    const two = await say("It's the 7.3 launch, a Genshin update release", [{ title: "7.3 Launch", subCategory: "Genshin Impact", eventType: "updateRelease" }], "When is it, does it repeat, and a reminder?");
    assert.match(two.results[0]!.content, /When does it start/);
    assert.doesNotMatch(two.results[0]!.content, /Is that Genshin|update release, or another/);
    const three = await say("Wednesday the 16th, all day, it doesn't repeat, no reminders. Go ahead and put it in.", [{ start: "2026-12-16", isAllDay: true }], "Done.");
    assert.equal(three.results[0]!.status, "read");
    assert.equal(sent().length, 1);
    assert.equal(sent()[0].fields.recurrence, null);
    assert.deepEqual(sent()[0].fields.notifications, []);
    assert.deepEqual({ readBacks: tally.readBacks, repeated: tally.repeated }, { readBacks: 0, repeated: [] });
  });

  it("the same, with no go-ahead: one read-back, and the first yes sends it", async () => {
    const { say, sent, tally } = lifeosHub("noahead");
    const asked = await say("add the 7.3 launch to LifeOS, a Genshin update release on Wednesday the 16th, all day, one-off, no reminder", [WHOLE], "Shall I?");
    assert.equal(asked.results[0]!.status, "pending");
    await say("yes", [], "Done.");
    assert.equal(sent().length, 1);
    assert.equal(tally.readBacks, 1);
  });

  it("a correction after the go-ahead (“actually make it the 17th”): read back once, then the yes sends it", async () => {
    const { say, sent, tally } = lifeosHub("correct");
    // 16 Dec review: nothing optional is asked, so the hub's one question here is the day she left out.
    const { start: _start, ...noDay } = CALL_188;
    await say("add the 7.3 launch to LifeOS, a Genshin update release on Wednesday the 16th, all day. Go ahead.", [noDay], "Which day is it?");
    const fixed = await say("actually make it the 17th, and it's a one-off with no reminder", [{ start: "2026-12-17", isAllDay: true }], "Shall I?");
    assert.equal(fixed.results[0]!.status, "pending");
    assert.match(fixed.results[0]!.content, /Thu 17 Dec/);
    assert.deepEqual(sent(), []);
    await say("yes", [], "Done.");
    assert.equal(sent().length, 1);
    assert.match(sent()[0].readBack, /Thu 17 Dec/);
    assert.equal(tally.readBacks, 1);
  });

  it("“no wait” after the go-ahead: nothing is sent", async () => {
    const { say, sent } = lifeosHub("wait");
    const { start: _start, ...noDay } = CALL_188;
    await say("add the 7.3 launch to LifeOS, a Genshin update release on Wednesday the 16th, all day. Go ahead.", [noDay], "Which day is it?");
    const stopped = await say("no wait", [WHOLE], "Okay, holding off.");
    assert.notEqual(stopped.results[0]!.status, "read");
    assert.deepEqual(sent(), []);
  });

  it("a Japanese yes to her offer sends it", async () => {
    const { say, sent, tally } = lifeosHub("japanese");
    await say("LifeOSに予定を追加して。7.3のリリース、原神のアップデート、16日の水曜日、終日。繰り返しなし、通知はいらない。", [], "「7.3 Launch」を16日に原神のアップデートとして追加しようか？");
    const yes = await say("うん、お願い", [WHOLE], "追加したよ。");
    assert.equal(yes.results[0]!.status, "read");
    assert.equal(sent().length, 1);
    assert.equal(tally.readBacks, 0);
  });
});

describe("the same on a calendar, with “Ask me first” on", { timeout: 30_000 }, () => {
  const lunch = { title: "Lunch with Sam", start: "2026-12-07T13:00:00", end: "2026-12-07T14:00:00" };
  const setUp = (name: string, events: MacEvent[] = []) => {
    const apple = macCalendar("applecalendar", "Apple Calendar", events);
    const hub = scriptedHub([apple.adapter], name);
    const thread = hub.db.createThread(name, "New chat", new Date().toISOString(), "nef");
    let tag = 0;
    /** Each call: the params of an add, or `{action, params}` for another action. */
    const say = async (content: string, calls: Record<string, unknown>[], words: string) => {
      const toCall = (entry: Record<string, unknown>): ToolCall => {
        const action = typeof entry.action === "string" && entry.params ? entry.action : "add";
        const params = action === "add" && !entry.params ? entry : (entry.params as Record<string, unknown>);
        return { id: `toolu_cal_${name}_${(tag += 1)}`, name: "connector_invoke", input: { connector: "applecalendar", action, params } };
      };
      hub.script.push({ calls: calls.map(toCall), words: `mood calm 0.4\n${words}` });
      const before = hub.rounds.length;
      await hub.runTurn({ thread: hub.db.getThread(thread.id)!, content, source: "typed", speak: false, emit: () => {} });
      return hub.rounds.slice(before).flatMap((round) => round.results);
    };
    return { apple, say };
  };

  it("“add lunch with Sam tomorrow at 1, go ahead” runs at once", async () => {
    const { apple, say } = setUp("cal-ahead");
    const results = await say("add lunch with Sam tomorrow at 1pm, go ahead", [lunch], "Done.");
    assert.equal(results[0]!.status, "read");
    assert.equal(apple.added.length, 1);
  });

  it("with no go-ahead it's read back once, and the yes runs it", async () => {
    const { apple, say } = setUp("cal-ask");
    const results = await say("add lunch with Sam tomorrow at 1pm", [lunch], "Shall I?");
    assert.equal(results[0]!.status, "pending");
    await say("yes", [], "Done.");
    assert.equal(apple.added.length, 1);
  });

  it("details over two messages, the go-ahead with the time: runs at once", async () => {
    const { apple, say } = setUp("cal-two");
    await say("add lunch with Sam tomorrow", [], "What time?");
    const results = await say("at 1pm, go ahead", [lunch], "Done.");
    assert.equal(results[0]!.status, "read");
    assert.equal(apple.added.length, 1);
  });

  it("a yes to her offer, with the details from the messages before, runs at once", async () => {
    const { apple, say } = setUp("cal-offer");
    await say("lunch with Sam tomorrow at 1pm, can you put it in my calendar?", [], "Want me to add it?");
    const results = await say("yeah", [lunch], "Done.");
    assert.equal(results[0]!.status, "read");
    assert.equal(apple.added.length, 1);
  });

  it("a yes to her offer about what they just told her runs at once", async () => {
    const { apple, say } = setUp("cal-told");
    await say("I've got lunch with Sam tomorrow at 1pm", [], "Want me to add it to your calendar?");
    const results = await say("yes please", [lunch], "Done.");
    assert.equal(results[0]!.status, "read");
    assert.equal(apple.added.length, 1);
  });

  it("「はい、お願い」 to her offer runs it", async () => {
    const { apple, say } = setUp("cal-jp");
    await say("明日13時にサムとランチの予定を入れて", [], "明日13時に「Lunch with Sam」を追加しようか？");
    const results = await say("はい、お願い", [lunch], "追加したよ。");
    assert.equal(results[0]!.status, "read");
    assert.equal(apple.added.length, 1);
  });

  it("a go-ahead never covers a time they didn't say", async () => {
    const { apple, say } = setUp("cal-other");
    const results = await say("add lunch with Sam tomorrow at 1pm, go ahead", [{ ...lunch, start: "2026-12-07T14:00:00", end: "2026-12-07T15:00:00" }], "Shall I?");
    assert.equal(results[0]!.status, "pending");
    assert.equal(apple.added.length, 0);
  });

  it("“can you go ahead and add…?” is a request, not a go-ahead: read back once", async () => {
    const { apple, say } = setUp("cal-polite");
    const results = await say("can you go ahead and add lunch with Sam tomorrow at 1pm?", [lunch], "Shall I?");
    assert.equal(results[0]!.status, "pending");
    assert.equal(apple.added.length, 0);
  });

  // Review of 1340e59 and 7db54a4 (14 Dec): every hole they found, through whole turns.
  it("H1: “…but I don't want you to go ahead yet” is no go-ahead", async () => {
    const { apple, say } = setUp("rev-h1");
    const results = await say("add lunch with Sam tomorrow at 1pm, but I don't want you to go ahead yet", [lunch], "Shall I?");
    assert.equal(results[0]!.status, "pending");
    assert.equal(apple.added.length, 0);
  });

  it("H2: a question with its “?” lost is no go-ahead", async () => {
    const { apple, say } = setUp("rev-h2");
    const results = await say("add lunch with Sam tomorrow at 1pm. Do you think I should go ahead, or is it too early", [lunch], "Shall I?");
    assert.equal(results[0]!.status, "pending");
    assert.equal(apple.added.length, 0);
  });

  it("H3: “go ahead no wait” is no go-ahead", async () => {
    const { apple, say } = setUp("rev-h3");
    const results = await say("add lunch with Sam tomorrow at 1pm go ahead no wait", [lunch], "Shall I?");
    assert.notEqual(results[0]?.status, "read");
    assert.equal(apple.added.length, 0);
  });

  it("H4: 「進めてはダメ」 is no go-ahead", async () => {
    const { apple, say } = setUp("rev-h4");
    const results = await say("明日13時にサムとランチの予定を入れて。進めてはダメ", [lunch], "いい？");
    assert.notEqual(results[0]?.status, "read");
    assert.equal(apple.added.length, 0);
  });

  it("H5: “not yet” after the go-ahead takes it back", async () => {
    const { apple, say } = setUp("rev-h5");
    await say("add lunch with Sam tomorrow at 1pm, go ahead", [], "Which calendar, Home?");
    const results = await say("not yet", [lunch], "Okay.");
    assert.notEqual(results[0]?.status, "read");
    assert.equal(apple.added.length, 0);
  });

  it("M1: a time she made up never runs on the go-ahead", async () => {
    const { apple, say } = setUp("rev-m1");
    const results = await say("add lunch with Sam tomorrow, go ahead", [{ ...lunch, start: "2026-12-07T22:00:00", end: "2026-12-07T23:30:00" }], "Shall I?");
    assert.equal(results[0]!.status, "pending");
    assert.equal(apple.added.length, 0);
  });

  it("M2: “cancel tomorrow's dentist, go ahead” never deletes the 8th's", async () => {
    const eighth = (clock: string) => new Date(Date.parse(`2026-12-08T${clock}:00+05:30`)).toISOString();
    const { apple, say } = setUp("rev-m2", [{ ...event("d8|1", "Dentist", "10:00", "11:00", "Home"), start: eighth("10:00"), end: eighth("11:00") }]);
    const results = await say("cancel tomorrow's dentist, go ahead", [{ action: "delete", params: { title: "Dentist", date: "2026-12-08" } }], "Shall I?");
    assert.notEqual(results[0]?.status, "read");
    assert.equal(apple.removed.length, 0);
  });

  it("M3: a calendar read this turn holds the go-ahead back", async () => {
    const { apple, say } = setUp("rev-m3-read");
    const results = await say("what's on tomorrow? and add lunch with Sam tomorrow at 1pm, go ahead", [{ action: "agenda", params: { date: "2026-12-07" } }, lunch], "Shall I?");
    assert.equal(results[1]!.status, "pending");
    assert.equal(apple.added.length, 0);
  });

  it("M3: her offer from a turn that read outside data isn't their words", async () => {
    const { apple, say } = setUp("rev-m3-offer");
    await say("what's on tomorrow?", [{ action: "agenda", params: { date: "2026-12-07" } }], "Nothing yet. Want me to add “Team offsite” tomorrow at 3pm?");
    const results = await say("yeah", [{ title: "Team offsite", start: "2026-12-07T15:00:00", end: "2026-12-07T16:00:00" }], "Shall I?");
    assert.equal(results[0]!.status, "pending");
    assert.equal(apple.added.length, 0);
  });

  it("M4: a yes to a one-detail question isn't a go-ahead for the event", async () => {
    const { apple, say } = setUp("rev-m4");
    await say("add lunch with Sam tomorrow at 1pm", [], "Should I add a reminder 30 minutes before?");
    const results = await say("yes", [lunch], "Shall I?");
    assert.equal(results[0]!.status, "pending");
    assert.equal(apple.added.length, 0);
  });

  it("M4: a bare yes to “Work calendar or Home?” takes an earlier go-ahead back", async () => {
    const { apple, say } = setUp("rev-m4-choice");
    await say("add lunch with Sam tomorrow at 1pm, go ahead", [], "Work calendar or Home?");
    const results = await say("yeah", [lunch], "Shall I?");
    assert.equal(results[0]!.status, "pending");
    assert.equal(apple.added.length, 0);
  });

  // Re-review (14 Dec): the go-ahead is an allowlist. Only safe words and the event's own may stand beside it.
  for (const text of [
    "Um, yeah, add lunch with Sam tomorrow at 1pm, go ahead",
    "add lunch with Sam tomorrow at 1pm, I think that's all, go ahead",
    "add lunch with Sam tomorrow at 1pm, go ahead, don't ask me again",
    "add lunch with Sam tomorrow at 1pm, go ahead, no need to read it back",
  ]) {
    it(`allowlist, runs: “${text}”`, async () => {
      const { apple, say } = setUp(`allow-${text.length}-${text.slice(-6).replace(/\W/g, "")}`);
      const results = await say(text, [lunch], "Done.");
      assert.equal(results[0]!.status, "read");
      assert.equal(apple.added.length, 1);
    });
  }

  it("allowlist, runs: “add gym after work tomorrow at 6pm, go ahead”", async () => {
    const { apple, say } = setUp("allow-gym");
    const results = await say("add gym after work tomorrow at 6pm, go ahead", [{ title: "Gym", start: "2026-12-07T18:00:00", end: "2026-12-07T19:00:00" }], "Done.");
    assert.equal(results[0]!.status, "read");
    assert.equal(apple.added.length, 1);
  });

  it("allowlist, runs: “sure, why not” to her offer", async () => {
    const { apple, say } = setUp("allow-why-not");
    await say("I've got lunch with Sam tomorrow at 1pm", [], "Want me to add it to your calendar?");
    const results = await say("sure, why not", [lunch], "Done.");
    assert.equal(results[0]!.status, "read");
    assert.equal(apple.added.length, 1);
  });

  it("allowlist, runs: a detail answer after the go-ahead (“Home, and remind me 30 minutes before”)", async () => {
    const { apple, say } = setUp("allow-detail");
    await say("add lunch with Sam tomorrow at 1pm, go ahead", [], "Which calendar, and want a reminder?");
    const results = await say("Home, and remind me 30 minutes before", [{ ...lunch, calendar: "Home" }], "Done.");
    assert.equal(results[0]!.status, "read");
    assert.equal(apple.added.length, 1);
  });

  it("allowlist, read back once: 「…。いや、そのまま入れて大丈夫」 (いや could be a no)", async () => {
    const { apple, say } = setUp("allow-iya");
    const results = await say("明日13時にサムとランチの予定を入れて。いや、そのまま入れて大丈夫", [lunch], "いい？");
    assert.equal(results[0]!.status, "pending");
    assert.equal(apple.added.length, 0);
    await say("はい", [], "追加したよ。");
    assert.equal(apple.added.length, 1);
  });

  for (const text of ["キャンセル", "ストップ", "保留で", "pause", "abort", "let's see", "I need to ask Sam first", "I'll ask Sam and get back to you"]) {
    it(`allowlist, holds: “${text}” after the go-ahead`, async () => {
      const { apple, say } = setUp(`hold-later-${text.length}-${encodeURIComponent(text).slice(-8)}`);
      await say("add lunch with Sam tomorrow at 1pm, go ahead", [], "Want a reminder too?");
      const results = await say(text, [lunch], "Okay.");
      assert.notEqual(results[0]?.status, "read");
      assert.equal(apple.added.length, 0);
    });
  }

  for (const text of [
    "明日13時にサムとランチの予定を入れて。そのまま入れるな",
    "明日13時にサムとランチの予定を入れて。進めてと言うまで入れるな",
    "明日13時にサムとランチの予定を入れて。そのまま入れるのは嫌",
    "明日13時にサムとランチの予定を入れて。そのまま入れるのは反対",
    "add lunch with Sam tomorrow at 1pm, go ahead but read it back to me",
    "add lunch with Sam tomorrow at 1pm, go ahead but confirm with me",
    "add lunch with Sam tomorrow at 1pm go ahead stop",
    "add lunch with Sam tomorrow at 1pm, go ahead, abort abort",
    "add lunch with Sam tomorrow at 1pm, go ahead in a bit",
  ]) {
    it(`allowlist, holds: “${text}”`, async () => {
      const { apple, say } = setUp(`hold-go-${text.length}-${encodeURIComponent(text).slice(-8)}`);
      const results = await say(text, [lunch], "Shall I?");
      assert.notEqual(results[0]?.status, "read");
      assert.equal(apple.added.length, 0);
    });
  }

  // Final review of 10eb2b5 (14 Dec): conditions dressed as details, title words after the go-ahead, a no in a detail.
  for (const [text, title] of [
    ["add lunch with Sam tomorrow at 1pm, go ahead once Sam is in", "Lunch with Sam"],
    ["add lunch with Sam tomorrow at 1pm, go ahead after Sam", "Lunch with Sam"],
    ["add hang out with Sam tomorrow at 1pm go ahead hang on", "Hang out with Sam"],
    ["add lunch with Sam tomorrow at 1pm, go ahead, Sam might bail", "Lunch with Sam (might bail)"],
    ["add lunch with Sam tomorrow at 1pm go ahead no wait reminders", "Lunch with Sam"],
  ] as const) {
    it(`final review, holds: “${text}”`, async () => {
      const { apple, say } = setUp(`final-go-${text.length}-${text.slice(-8).replace(/\W/g, "")}`);
      const results = await say(text, [{ ...lunch, title }], "Shall I?");
      assert.notEqual(results[0]?.status, "read");
      assert.equal(apple.added.length, 0);
    });
  }

  for (const text of ["Home, if Sam is in", "Home if that's ok with Sam", "Home, once Sam is in", "hang on"]) {
    it(`final review, holds: “${text}” after the go-ahead`, async () => {
      const { apple, say } = setUp(`final-later-${text.length}-${text.slice(-6).replace(/\W/g, "")}`);
      await say("add lunch with Sam tomorrow at 1pm, go ahead", [], "Which calendar?");
      const results = await say(text, [{ ...lunch, calendar: "Home" }], "Shall I?");
      assert.notEqual(results[0]?.status, "read");
      assert.equal(apple.added.length, 0);
    });
  }

  it("final review, runs: thanks and trust beside the go-ahead", async () => {
    const { apple, say } = setUp("final-thanks");
    const results = await say("add lunch with Sam tomorrow at 1pm, yep go ahead, I trust you, cheers", [lunch], "Done.");
    assert.equal(results[0]!.status, "read");
    assert.equal(apple.added.length, 1);
  });

  it("M5: a yes to “add lunch with Sam?” never borrows the board review's 4pm", async () => {
    const { apple, say } = setUp("rev-m5");
    await say("My boss moved the board review to 4pm", [], "Got it. Want me to add lunch with Sam?");
    const results = await say("yeah", [{ ...lunch, start: "2026-12-07T16:00:00", end: "2026-12-07T17:00:00" }], "Shall I?");
    assert.equal(results[0]!.status, "pending");
    assert.equal(apple.added.length, 0);
  });
});


/**
 * 16 Dec, a real-model run on a throwaway hub (tmp/e2e/logs/real-turns.jsonl, the connector log's rows 207–225): each
 * conversation that went wrong, replayed through whole turns with the calls her model really made and the words
 * it really said. Wed 16 Dec 2026, 09:57 in Kolkata: "tomorrow" is the 17th, "Saturday" the 19th.
 */
const RUN_NOW = Date.parse("2026-12-16T04:27:00Z");
/** Her first try in the real run, refused (keys LifeOS doesn't take, a reminder in no form it reads): her machinery talk follows a failed call. */
const REFUSED_TRY = { title: "Lantern Rite", start: { day: "tomorrow" } };

function realRun(name: string, agent = "nef") {
  const folder = join(base, `real-${name}`);
  mkdirSync(folder);
  writeFileSync(join(folder, "snapshot.json"), FIXTURE);
  const lifeos = createLifeosConnector({ now: () => RUN_NOW, timeZone: () => "Asia/Kolkata" });
  const hub = scriptedHub([lifeos], `lifeos-real-${name}`);
  const { db, script, rounds, trailing } = hub;
  assert.ok(db.connectors.patch("lifeos", { config: { folder } }, { native: true }).ok);
  assert.ok(db.connectors.patch("lifeos", { enabled: true, allowChanges: true }, { native: true }).ok);
  const thread = db.createThread(`real-${name}`, "New chat", new Date().toISOString(), agent);
  const sent = () => {
    const dir = join(folder, "intents", "pending");
    return existsSync(dir) ? readdirSync(dir).map((file) => JSON.parse(readFileSync(join(dir, file), "utf8"))) : [];
  };
  let tag = 0;
  /** Each call: LifeOS's add tool with these params, or "confirm" (connector_confirm on the change waiting). */
  const say = async (content: string, calls: (Record<string, unknown> | "confirm")[], words: string) => {
    const toCall = (entry: Record<string, unknown> | "confirm"): ToolCall =>
      entry === "confirm"
        ? { id: `toolu_real_${(tag += 1)}`, name: "connector_confirm", input: { pending: db.connectors.pendingChanges()[0]?.id ?? "none" } }
        : { id: `toolu_real_${(tag += 1)}`, name: "lifeos_add_event", input: entry };
    script.push({ calls: calls.map(toCall), words: `mood calm 0.4\n${words}` });
    const before = rounds.length;
    await hub.runTurn({ thread: db.getThread(thread.id)!, content, source: "typed", speak: false, emit: () => {} });
    const results: ToolOutcome[] = rounds.slice(before).flatMap((round) => round.results);
    const saved = db.listMessages(thread.id).filter((message) => message.role === "assistant").at(-1)!.content;
    return { results, saved, context: trailing.at(-1) ?? "" };
  };
  return { say, sent, db, rounds, script, thread, hub, pending: () => db.connectors.pendingChanges() };
}

describe("16 Dec, a real-model run, replayed", { timeout: 30_000 }, () => {
  it("turns 22–24: “not yet” holds the read-back, and “ok go ahead now” right after it sends it", async () => {
    const { say, sent, pending } = realRun("notyet");
    // Row 219: her guessed keys, through the add tool.
    const asked = await say(
      "add a Honkai Star Rail banner window called Firefly rerun on Saturday to LifeOS, one-off, no reminder",
      [{ title: "Firefly rerun", category: "game", game: "Honkai Star Rail", gameEventType: "bannerWindow", date: "2026-12-19", oneOff: true, reminder: false }],
      "Got it, adding that to LifeOS now.\nAdd “Firefly rerun”, Sat 19 Dec (all day), Honkai Star Rail, banner window, one-off, no reminder, no note; LifeOS adds it when it next opens. Should I go ahead?",
    );
    assert.equal(asked.results[0]!.status, "pending");
    // Her "adding that now" goes; the read-back is said once, with its one question.
    assert.equal(asked.saved, "Add “Firefly rerun”, Sat 19 Dec (all day), Honkai Star Rail, banner window, one-off, no reminder, no note; LifeOS adds it when it next opens. Should I go ahead?");

    // Row 221: on "not yet" she called connector_confirm and narrated it. The hub holds the change itself.
    const wait = await say("not yet", ["confirm"], 'The context says to confirm the pending change once, now, so I\'m calling it. The owner said "not yet", so it should cancel.\nOkay, I\'ll hold it.');
    assert.match(wait.context, /They want to wait\. The change you read back is held\. Your whole reply is this line, word for word, and nothing else: “Okay, I.ll hold it\.”/);
    assert.doesNotMatch(wait.context, /Call connector_confirm/);
    assert.equal(wait.results[0]!.status, "refused");
    // Her real words were "Okay, I'll hold it until you say go."; since the 16 Dec review the hub gives her the hold
    // line, and "go" is no longer a hold word ("Okay, I'll go ahead then." isn't a hold).
    assert.equal(wait.saved, "Okay, I'll hold it.");
    assert.equal(pending().length, 1);
    assert.deepEqual(sent(), []);

    // The yes right after her hold: the hub sends it before her reply.
    const go = await say("ok go ahead now", [], "Done, it's waiting for LifeOS to open on your phone.");
    assert.match(go.context, /They said yes, so the hub carried out the change you read back/);
    assert.equal(sent().length, 1);
    assert.equal(sent()[0].fields.title, "Firefly rerun");
    assert.equal(pending().length, 0);
  });

  it("“not yet”, then キャンセル: dropped, and a later yes sends nothing", async () => {
    const { say, sent, pending } = realRun("notyet-cancel");
    await say("add a Honkai Star Rail banner window called Firefly rerun on Saturday to LifeOS, one-off, no reminder", [{ title: "Firefly rerun", category: "game", subCategory: "Honkai Star Rail", eventType: "bannerWindow", start: "2026-12-19", recurrence: null, notifications: [] }], "Shall I?");
    await say("not yet", [], "Okay, holding it.");
    assert.equal(pending().length, 1);
    const no = await say("キャンセル", [], "わかった、やめておくね。");
    assert.match(no.context, /was dropped: nothing was sent/);
    assert.equal(pending().length, 0);
    await say("yes", [], "Okay.");
    assert.deepEqual(sent(), []);
  });

  for (const text of ["no", "don't", "never mind"]) {
    it(`“${text}” after the read-back drops it`, async () => {
      const { say, sent, pending } = realRun(`no-${text.replace(/\W/g, "")}`);
      await say("add a Honkai Star Rail banner window called Firefly rerun on Saturday to LifeOS, one-off, no reminder", [{ title: "Firefly rerun", category: "game", subCategory: "Honkai Star Rail", eventType: "bannerWindow", start: "2026-12-19", recurrence: null, notifications: [] }], "Shall I?");
      const no = await say(text, [], "Okay, I've left it.");
      assert.match(no.context, /was dropped: nothing was sent/);
      assert.equal(pending().length, 0);
      assert.deepEqual(sent(), []);
    });
  }

  it("a yes after her hold reply that asked something else sends nothing", async () => {
    const { say, sent } = realRun("notyet-asked");
    await say("add a Honkai Star Rail banner window called Firefly rerun on Saturday to LifeOS, one-off, no reminder", [{ title: "Firefly rerun", category: "game", subCategory: "Honkai Star Rail", eventType: "bannerWindow", start: "2026-12-19", recurrence: null, notifications: [] }], "Shall I?");
    await say("not yet", [], "Okay, holding it. Want me to check your Star Rail pity meanwhile?");
    await say("yes", [], "Okay.");
    assert.deepEqual(sent(), []);
  });

  it("turns 4–6: Lantern Rite asks what's missing once, reads back no reminder they never gave, and the first yes adds it", async () => {
    const { say, sent, pending } = realRun("lantern");
    // Rows 207 and 208: the same call twice in one reply. Since the 16 Dec review only what LifeOS needs is asked
    // (here the day, left out of the call); the second call isn't a second question.
    const row207 = { title: "Lantern Rite", category: "game", subCategory: "Genshin Impact", eventType: "bannerWindow" };
    const ask = await say("add a Genshin banner window called Lantern Rite to LifeOS", [row207, row207], "Adding that now.\nWhen does it start: which day, and what time?");
    // The two run side by side: whichever settles first asks, the other is told it's asked already.
    const contents = ask.results.map((result) => result.content);
    assert.equal(contents.filter((content) => /Ask them only this/.test(content)).length, 1);
    const again = contents.find((content) => /You already have this question/.test(content));
    assert.match(again ?? "", /You already have this question from another call in this reply: “When does it start/);
    assert.match(again ?? "", /don't ask it a second time/);
    assert.doesNotMatch(contents.join("\n"), /repeat|reminder/i);
    assert.equal(ask.saved, "When does it start: which day, and what time?");
    assert.equal(pending().length, 0);

    // Row 209: "tomorrow, all day" answers it; she sent a reminder they never gave, with the keys she guessed.
    const day = await say(
      "tomorrow, all day",
      [REFUSED_TRY, { title: "Lantern Rite", category: "game", game: "Genshin Impact", gameEventType: "bannerWindow", date: "2026-12-17", recurrence: "none", reminder: "30 minutes before" }],
      "Okay. Calling add_event now with a one-off, tomorrow, and a reminder 30 minutes before.\nThe first try didn't take, so I'm retrying with the right field names.\nThe reminder format was wrong, so I'm trying once more with the correct trigger.",
    );
    assert.notEqual(day.results[0]!.status, "pending");
    assert.equal(day.results.at(-1)!.status, "pending");
    assert.doesNotMatch(day.results.at(-1)!.content, /30 min|at the start/);
    assert.equal(day.saved, "Okay.\nAdd “Lantern Rite”, Thu 17 Dec (all day), Genshin Impact, banner window, one-off, no reminder, no note; LifeOS adds it when it next opens. Go ahead?");

    // The yes right after the read-back: sent, as read back.
    await say("yes", [], "Done, it's waiting for LifeOS.");
    assert.equal(sent().length, 1);
    assert.deepEqual(sent()[0].fields.notifications, []);
    assert.equal(sent()[0].fields.recurrence, null);
  });

  it("the second run's turn 4: called again after asking, her reply ends there (no question asked twice)", async () => {
    const { rounds, script, thread, hub, db } = realRun("asked-then-again");
    const call = (tag: string): ToolCall => ({ id: `toolu_again_${tag}`, name: "lifeos_add_event", input: { title: "Lantern Rite", category: "game", subCategory: "Genshin Impact", eventType: "bannerWindow" } });
    // Her first call asks; she says the question, then calls again (rows 226 and 227).
    script.push({ calls: [call("a")], words: "mood calm 0.4\nGot it. Which day does it start, and at what time?", thenCalls: [call("b")] });
    await hub.runTurn({ thread: db.getThread(thread.id)!, content: "add a Genshin banner window called Lantern Rite to LifeOS", source: "typed", speak: false, emit: () => {} });
    const again = rounds.at(-1)!;
    assert.match(again.results[0]!.content, /You already have this question/);
    assert.deepEqual(again.results[0]!.askedAlready, ["When does it start: which day, and what time (or all day)?"]);
    assert.equal(again.next, "stop");
  });

  // 16 Dec review, item 7: any "?" ended the reply, though the question was never said.
  for (const [label, words] of [
    ["no question at all", "Got it, Lantern Rite it is."],
    ["a question about something else", "Got it. Excited for the banner?"],
  ] as const) {
    it(`called again with the question unsaid (${label}): her reply goes on`, async () => {
      const { rounds, script, thread, hub, db } = realRun(`asked-unsaid-${label.replace(/\W/g, "")}`);
      const call = (tag: string): ToolCall => ({ id: `toolu_unsaid_${tag}`, name: "lifeos_add_event", input: { title: "Lantern Rite", category: "game", subCategory: "Genshin Impact", eventType: "bannerWindow" } });
      script.push({ calls: [call("a")], words: `mood calm 0.4\n${words}`, thenCalls: [call("b")] });
      await hub.runTurn({ thread: db.getThread(thread.id)!, content: "add a Genshin banner window called Lantern Rite to LifeOS", source: "typed", speak: false, emit: () => {} });
      const again = rounds.at(-1)!;
      assert.ok(again.results[0]!.askedAlready?.length);
      assert.notEqual(again.next, "stop");
    });
  }

  it("turn 6: a question about something else drops the read-back, and nothing about confirming is said", async () => {
    const { say, sent, pending } = realRun("lantern-pity");
    await say("add a Genshin banner window called Lantern Rite tomorrow to LifeOS. It's a one-off and I don't need a reminder", [{ title: "Lantern Rite", category: "game", subCategory: "Genshin Impact", eventType: "bannerWindow", start: "2026-12-17", recurrence: null, notifications: [] }], "Shall I?");
    assert.equal(pending().length, 1);
    // Row 213: she said "I need to confirm the pending Lantern Rite change first, since you said yes."
    const pity = await say("what's my genshin pity?", [], "I need to confirm the pending Lantern Rite change first, since you said yes.\nYour Character Event Wish is at 42 pulls. I haven't added Lantern Rite; say if you still want it.");
    assert.match(pity.context, /They moved on, so the change you read back was dropped: nothing was sent/);
    assert.doesNotMatch(pity.context, /Call connector_confirm/);
    assert.equal(pity.saved, "Your Character Event Wish is at 42 pulls. I haven't added Lantern Rite; say if you still want it.");
    assert.equal(pending().length, 0);
    await say("yes", [], "Okay.");
    assert.deepEqual(sent(), []);
  });

  it("the Firefly add: a note they never gave isn't read back or sent", async () => {
    const { say, sent } = realRun("firefly-note");
    const asked = await say(
      "add a Honkai Star Rail banner window called Firefly rerun on Saturday to LifeOS, one-off, no reminder",
      [{ title: "Firefly rerun", category: "game", subCategory: "Honkai Star Rail", eventType: "bannerWindow", start: "2026-12-19", recurrence: null, notifications: [], notes: "Honkai Star Rail banner window, Firefly rerun. One-off, no reminder." }],
      "Shall I?",
    );
    assert.equal(asked.results[0]!.status, "pending");
    assert.doesNotMatch(asked.results[0]!.content, /note “/);
    await say("yes", [], "Done.");
    assert.equal(sent()[0].fields.notes, "");
  });

  it("a note in their own words is kept", async () => {
    const { say, sent } = realRun("own-note");
    await say(
      "add a Honkai Star Rail banner window called Firefly rerun on Saturday to LifeOS, one-off, no reminder, note: save jades for Firefly",
      [{ title: "Firefly rerun", category: "game", subCategory: "Honkai Star Rail", eventType: "bannerWindow", start: "2026-12-19", recurrence: null, notifications: [], notes: "Save jades for Firefly" }],
      "Shall I?",
    );
    await say("yes", [], "Done.");
    assert.equal(sent()[0].fields.notes, "Save jades for Firefly");
  });

  it("turn 25: her Japanese read-back in her own words gives way to the hub's, closed with her ask", async () => {
    const { say, sent } = realRun("japanese", "yuri");
    const asked = await say(
      "明日、原神のバナー「海灯祭」をLifeOSに追加して。一回きりで、通知はいらない",
      [{ ...REFUSED_TRY, title: "海灯祭" }, { title: "海灯祭", category: "game", subCategory: "Genshin Impact", eventType: "bannerWindow", start: "2026-12-17", recurrence: null, notifications: [] }],
      "わかった、明日の海灯祭だね。\nThe call was refused because of a field name. I'll retry with the parameters that LifeOS accepts.\n明日、17日の終日で「海灯祭」を原神のガチャ期間として追加するよ。LifeOSを次に開いたときに反映されるね。これで進めていい？",
    );
    assert.equal(asked.results.at(-1)!.status, "pending");
    assert.match(asked.results.at(-1)!.content, /「海灯祭」を追加：12月17日\(木\) 終日、原神・ガチャ期間、一回きり、通知なし、メモなし。LifeOSを次に開いたときに追加されます。/);
    // Since the 16 Dec review a paraphrase never counts: the hub's read-back, word for word, with her ask after it.
    assert.equal(
      asked.saved.replace(/\n{2,}/g, "\n"),
      "わかった、明日の海灯祭だね。\nLifeOSを次に開いたときに反映されるね。\n「海灯祭」を追加：12月17日(木) 終日、原神・ガチャ期間、一回きり、通知なし、メモなし。LifeOSを次に開いたときに追加されます。 これで進めていい？",
    );
    assert.doesNotMatch(asked.saved, /明日、17日の終日で/);
    await say("はい", [], "了解、入れておいたよ。");
    assert.equal(sent().length, 1);
    assert.equal(sent()[0].fields.title, "海灯祭");
  });

  it("the second run's turn 25: 「一回きり」 answers the repeat, so it isn't asked", async () => {
    const { say } = realRun("japanese-oneoff", "yuri");
    // Row 243: she left the repeat out, and the hub asked it although they'd said 「一回きり」.
    const asked = await say(
      "明日、原神のバナー「海灯祭」をLifeOSに追加して。一回きりで、通知はいらない",
      [{ title: "海灯祭", category: "game", subCategory: "Genshin Impact", eventType: "bannerWindow", start: "2026-12-17", notifications: [] }],
      "わかったわ。",
    );
    assert.equal(asked.results[0]!.status, "pending");
    assert.match(asked.saved, /「海灯祭」を追加：12月17日\(木\) 終日、原神・ガチャ期間、一回きり、通知なし、メモなし。/);
  });

  it("the second run's Japanese wait: 「まだ」 holds it, and 「うん、お願い」 right after the hold line sends it", async () => {
    const { say, sent, pending } = realRun("japanese-wait", "yuri");
    const call = { title: "鳴潮 3.0予告 生放送", category: "game", subCategory: "Wuthering Waves", eventType: "livestream", start: "2026-12-19T20:00", durationSeconds: 3600, recurrence: null, notifications: [] };
    const asked = await say("土曜日の夜8時から1時間、鳴潮の生放送「3.0予告」をLifeOSに追加して。一回きり、通知なし", [call], "「3.0予告」を12月19日(土) 20時から1時間、一回きりで入れるわよ。これで進めていいかしら。");
    assert.equal(asked.results[0]!.status, "pending");
    const wait = await say("まだ", [], "わかった、保留にしておくね。");
    assert.match(wait.context, /わかった、保留にしておくね。/);
    assert.equal(pending().length, 1);
    const go = await say("うん、お願い", [call], "追加したわ。");
    assert.match(go.context, /They said yes, so the hub carried out the change you read back/);
    assert.equal(sent().length, 1);
  });

  it("the second run's Japanese wait, as she really said it (more than the hold line): 「うん、お願い」 is late, read back once more", async () => {
    // Her real reply: "あら、まだなのね。急がなくていいわよ。確認が済んだら、そのときに教えてちょうだい。" Three sentences, not the
    // hold line: since the 16 Dec review only a reply that does nothing but hold it lets the next yes send it.
    const { say, sent, pending } = realRun("japanese-wait-chatty", "yuri");
    const call = { title: "鳴潮 3.0予告 生放送", category: "game", subCategory: "Wuthering Waves", eventType: "livestream", start: "2026-12-19T20:00", durationSeconds: 3600, recurrence: null, notifications: [] };
    await say("土曜日の夜8時から1時間、鳴潮の生放送「3.0予告」をLifeOSに追加して。一回きり、通知なし", [call], "これで進めていいかしら。");
    await say("まだ", [], "あら、まだなのね。急がなくていいわよ。確認が済んだら、そのときに教えてちょうだい。");
    const late = await say("うん、お願い", [call], "わかったわ。");
    assert.match(late.context, /wasn't sent: their yes didn't come right after it/);
    assert.deepEqual(sent(), []);
    assert.equal(late.results[0]!.status, "pending");
    assert.equal(pending().length, 1);
    await say("はい", [], "追加したわ。");
    assert.equal(sent().length, 1);
  });

  it("the second run's 「…をLifeOSに追加して」 with no 予定 in it starts an add", () => {
    assert.equal(startsLifeosAdd("土曜日の夜8時から1時間、鳴潮の生放送「3.0予告」をLifeOSに追加して。一回きり、通知なし"), true);
    assert.equal(startsLifeosAdd("明日、原神のバナー「海灯祭」をLifeOSに入れておいて"), true);
    assert.equal(startsLifeosAdd("LifeOSに入れた生放送はいつ？"), false);
    assert.equal(startsLifeosAdd("LifeOSに何が入ってる？"), false);
  });

  it("the second run's 「…をLifeOSに追加して」 with no call: she's sent back to make it", async () => {
    const { script, hub, db, thread, rounds, pending } = realRun("japanese-nocall", "yuri");
    const call: ToolCall = { id: "toolu_nocall", name: "lifeos_add_event", input: { title: "3.0予告", category: "game", subCategory: "Wuthering Waves", eventType: "livestream", start: "2026-12-19T20:00", durationSeconds: 3600, recurrence: null, notifications: [] } };
    script.push({ calls: [], words: "mood calm 0.4\n鳴潮の3.0予告ね、土曜の夜8時から1時間、一回きりで追加するわ。このまま入れていいかしら？", thenCalls: [call] });
    await hub.runTurn({ thread: db.getThread(thread.id)!, content: "土曜日の夜8時から1時間、鳴潮の生放送「3.0予告」をLifeOSに追加して。一回きり、通知なし", source: "typed", speak: false, emit: () => {} });
    const asked = hub.endTurns.at(-1) as { note: string; requireTool: boolean };
    assert.equal(asked.requireTool, true);
    assert.match(asked.note, /Nothing was sent to LifeOS: you made no call in this reply\. Call lifeos_add_event now/);
    assert.equal(rounds.at(-1)!.results[0]!.status, "pending");
    assert.equal(pending().length, 1);
  });

  it("in Japanese, the hub's read-back (when hers is missing) is Japanese and asks once", async () => {
    const { say, sent } = realRun("japanese-hub", "yuri");
    const asked = await say(
      "明日、原神のバナー「海灯祭」をLifeOSに追加して。一回きりで、通知はいらない",
      [{ title: "海灯祭", category: "game", subCategory: "Genshin Impact", eventType: "bannerWindow", start: "2026-12-17", recurrence: null, notifications: [] }],
      "わかった、明日の海灯祭だね。",
    );
    assert.equal(asked.saved, "わかった、明日の海灯祭だね。\n「海灯祭」を追加：12月17日(木) 終日、原神・ガチャ期間、一回きり、通知なし、メモなし。LifeOSを次に開いたときに追加されます。 これで進めていい？");
    assert.doesNotMatch(asked.saved, /Add “|Go ahead/);
    await say("はい", [], "了解。");
    assert.equal(sent().length, 1);
  });

  it("every detail in the first message, no go-ahead: one read-back, and the first yes adds it", async () => {
    const { say, sent, pending } = realRun("complete");
    const asked = await say(
      "add a Genshin banner window called Lantern Rite tomorrow to LifeOS. It's a one-off and I don't need a reminder",
      [REFUSED_TRY, { title: "Lantern Rite", category: "game", subCategory: "Genshin Impact", eventType: "bannerWindow", start: "2026-12-17", recurrence: null, notifications: [] }],
      "Got it. Adding Lantern Rite to LifeOS for tomorrow now.\nThat didn't go through, the schema doesn't take that field. Trying again with the right fields.",
    );
    assert.equal(asked.results.at(-1)!.status, "pending");
    assert.equal(asked.saved, "Got it.\nAdd “Lantern Rite”, Thu 17 Dec (all day), Genshin Impact, banner window, one-off, no reminder, no note; LifeOS adds it when it next opens. Go ahead?");
    assert.equal(pending().length, 1);
    await say("yes", [], "Done. It's waiting for LifeOS to open on your phone.");
    assert.equal(sent().length, 1);
  });
});
