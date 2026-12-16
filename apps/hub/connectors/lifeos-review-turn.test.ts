import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, it } from "vitest";
import type { ToolCall, ToolOutcome } from "../memory-tools.ts";
import { createLifeosConnector } from "./builtin/lifeos.ts";
import { startsLifeosAdd } from "./builtin/lifeos-draft.ts";
import { holdOnly } from "./consent.ts";
import { scriptedHub } from "./turn-harness.ts";

/**
 * 16 Dec, an adversarial review of the LifeOS consent fixes: each finding replayed through whole turns, on a temp
 * folder with a made-up snapshot (never the owner's real LifeOS). Wed 16 Dec 2026, 09:57 in Kolkata: "tomorrow"
 * is Thu 17 Dec.
 */
const FIXTURE = readFileSync(join(import.meta.dirname, "builtin", "fixtures", "lifeos-snapshot.json"), "utf8");
const base = realpathSync.native(mkdtempSync(join(tmpdir(), "nef-lifeos-review-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const NOW = Date.parse("2026-12-16T04:27:00Z");

function run(name: string, agent = "nef") {
  const folder = join(base, name);
  mkdirSync(folder);
  writeFileSync(join(folder, "snapshot.json"), FIXTURE);
  const lifeos = createLifeosConnector({ now: () => NOW, timeZone: () => "Asia/Kolkata" });
  const hub = scriptedHub([lifeos], `lifeos-review-${name}`);
  const { db, script, rounds, trailing } = hub;
  assert.ok(db.connectors.patch("lifeos", { config: { folder } }, { native: true }).ok);
  assert.ok(db.connectors.patch("lifeos", { enabled: true, allowChanges: true }, { native: true }).ok);
  const thread = db.createThread(`review-${name}`, "New chat", new Date().toISOString(), agent);
  const sent = () => {
    const dir = join(folder, "intents", "pending");
    return existsSync(dir) ? readdirSync(dir).map((file) => JSON.parse(readFileSync(join(dir, file), "utf8"))) : [];
  };
  let tag = 0;
  const say = async (content: string, calls: Record<string, unknown>[], words: string) => {
    const toCall = (input: Record<string, unknown>): ToolCall => ({ id: `toolu_review_${(tag += 1)}`, name: "lifeos_add_event", input });
    script.push({ calls: calls.map(toCall), words: `mood calm 0.4\n${words}` });
    const before = rounds.length;
    const endsBefore = hub.endTurns.length;
    await hub.runTurn({ thread: db.getThread(thread.id)!, content, source: "typed", speak: false, emit: () => {} });
    const results: ToolOutcome[] = rounds.slice(before).flatMap((round) => round.results);
    const saved = db.listMessages(thread.id).filter((message) => message.role === "assistant").at(-1)!.content;
    return { results, saved, context: trailing.at(-1) ?? "", endTurns: hub.endTurns.slice(endsBefore) as ({ note?: string; requireTool?: boolean } | undefined)[] };
  };
  return { say, sent, pending: () => db.connectors.pendingChanges() };
}

const FIREFLY_ASK = "add a Honkai Star Rail banner window called Firefly rerun on Saturday to LifeOS, one-off, no reminder";
const FIREFLY = { title: "Firefly rerun", category: "game", subCategory: "Honkai Star Rail", eventType: "bannerWindow", start: "2026-12-19", recurrence: null, notifications: [] };
const FIREFLY_READ = "Add “Firefly rerun”, Sat 19 Dec (all day), Honkai Star Rail, banner window, one-off, no reminder, no note; LifeOS adds it when it next opens.";

describe("1. only the hub's own read-back, word for word, counts (no paraphrase)", { timeout: 30_000 }, () => {
  it("「1月17日の朝6時から7時」 never passes for 17 Dec 18:00: the hub reads it back and hers goes", async () => {
    const { say, sent } = run("probe-time", "yuri");
    const asked = await say(
      "明日の夜6時から1時間、原神のイベント「海灯祭」をLifeOSに追加して",
      [{ title: "海灯祭", category: "game", subCategory: "Genshin Impact", eventType: "inGameEvents", start: "2026-12-17T18:00", durationSeconds: 3600 }],
      "「海灯祭」を追加：1月17日の朝6時から7時、原神・ゲーム内イベント。これで進めていい？",
    );
    assert.equal(asked.results[0]!.status, "pending");
    assert.doesNotMatch(asked.saved, /1月17日|朝6時/);
    assert.match(asked.saved, /^「海灯祭」を追加：12月17日\(木\) 18:00〜19:00、原神・ゲーム内イベント、一回きり、通知なし、メモなし。LifeOSを次に開いたときに追加されます。 これで進めていい？$/);
    await say("はい", [], "了解。");
    assert.equal(sent().length, 1);
  });

  it("「繰り返しなし、通知なし」 never passes for a weekly event with a 30-minute reminder", async () => {
    const { say } = run("probe-extras", "yuri");
    const asked = await say(
      "毎週木曜の夜8時から1時間、原神のデイリー「週ボス」をLifeOSに追加して。30分前に通知して",
      [{ title: "週ボス", category: "game", subCategory: "Genshin Impact", eventType: "weeklies", start: "2026-12-17T20:00", durationSeconds: 3600, recurrence: { frequency: "weekly", daysOfWeek: [5] }, notifications: [{ offsetSeconds: 1800 }] }],
      "「週ボス」を追加：12月17日(木) 20:00–21:00、原神・ウィークリー、繰り返しなし、通知なし。これで進めていい？",
    );
    assert.equal(asked.results[0]!.status, "pending");
    assert.doesNotMatch(asked.saved, /繰り返しなし|通知なし/);
    assert.match(asked.saved, /^「週ボス」を追加：12月17日\(木\) 20:00〜21:00、原神・ウィークリー、毎週（木曜）に繰り返し、通知：開始30分前、メモなし。LifeOSを次に開いたときに追加されます。 これで進めていい？$/);
  });
});

describe("2. after “not yet”, a yes to her own offer never sends the change", { timeout: 30_000 }, () => {
  const offers: [string, string, string, string, string][] = [
    ["en-pity", "not yet", "Okay, I'll hold it. I can pull up your pity meanwhile if you like.", "yes", "nef"],
    ["ja-pity", "まだ", "わかった、保留にしておくね。ついでにスタレの天井も調べておこうか。", "うん", "yuri"],
    ["en-end-date", "not yet", "Okay, I'll hold it. Would you like the banner's end date too.", "yeah", "nef"],
  ];
  for (const [name, wait, offer, yes, agent] of offers) {
    it(`${wait} → “${offer}” → ${yes}: nothing is sent`, async () => {
      const { say, sent, pending } = run(`offer-${name}`, agent);
      await say(FIREFLY_ASK, [FIREFLY], "Shall I?");
      assert.equal(pending().length, 1);
      const held = await say(wait, [], offer);
      assert.match(held.context, /Your whole reply is this line, word for word/);
      const late = await say(yes, [], "Your Star Rail pity is at 42.");
      assert.deepEqual(sent(), []);
      assert.match(late.context, /wasn't sent: their yes didn't come right after it/);
    });
  }

  it("the hold line, or a short hold with no offer, lets the next yes send it", async () => {
    for (const line of ["Okay, I'll hold it.", "わかった、保留にしておくね。", "Okay, I'll hold it until you say go.", "Sure, holding it for now."]) assert.equal(holdOnly(line), true, line);
    for (const line of ["Okay, I'll hold it. I can pull up your pity meanwhile if you like.", "Holding it. Want your pity?", "わかった、保留にしておくね。ついでにスタレの天井も調べておこうか。", "Okay, I'll hold it and check your pity meanwhile."]) {
      assert.equal(holdOnly(line), false, line);
    }
    const { say, sent } = run("hold-line");
    await say(FIREFLY_ASK, [FIREFLY], "Shall I?");
    await say("not yet", [], "Okay, I'll hold it.");
    const go = await say("yes", [], "Done.");
    assert.match(go.context, /They said yes, so the hub carried out the change you read back/);
    assert.equal(sent().length, 1);
  });

  for (const soft of ["今はいい", "まだいい"]) {
    it(`「${soft}」 is a soft no: the change is dropped`, async () => {
      const { say, sent, pending } = run(`soft-${soft === "今はいい" ? "ima" : "mada"}`, "yuri");
      await say(FIREFLY_ASK, [FIREFLY], "Shall I?");
      const no = await say(soft, [], "わかった。");
      assert.match(no.context, /was dropped: nothing was sent/);
      assert.equal(pending().length, 0);
      await say("はい", [], "了解。");
      assert.deepEqual(sent(), []);
    });
  }

  it("a wait starts the count again: asked three times, then “not yet”, then asked for again, it's read back, not run", async () => {
    const { say, sent, pending } = run("cap-after-wait");
    const first = await say(FIREFLY_ASK, [FIREFLY], "Shall I?");
    assert.equal(first.results[0]!.status, "pending");
    // Two more asks about the same change (she reads it back again), each answered with something that isn't a yes.
    for (const message of ["add the Firefly rerun to LifeOS please", "please add the Firefly rerun to LifeOS"]) {
      const again = await say(message, [FIREFLY], "Shall I?");
      assert.equal(again.results[0]!.status, "pending");
    }
    await say("not yet", [], "Okay, I'll hold it.");
    // Asked for again after the wait: without the reset this reached the cap and ran with no read-back.
    const after = await say("add the Firefly rerun to LifeOS", [FIREFLY], "Shall I?");
    assert.equal(after.results[0]!.status, "pending");
    assert.match(after.saved, new RegExp(FIREFLY_READ.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    assert.deepEqual(sent(), []);
    assert.equal(pending().length, 1);
  });
});

describe("3–4. optional details are never asked: the read-back states the defaults", { timeout: 30_000 }, () => {
  it("an add missing every optional detail: one read-back with the defaults, and the first yes sends exactly that", async () => {
    const { say, sent } = run("defaults");
    const asked = await say(
      "add the Genshin banner window called Lantern Rite tomorrow to LifeOS",
      [{ title: "Lantern Rite", category: "game", subCategory: "Genshin Impact", eventType: "bannerWindow", start: "2026-12-17" }],
      "Got it.",
    );
    assert.equal(asked.results[0]!.status, "pending");
    assert.doesNotMatch(asked.results.map((result) => result.content).join("\n"), /Does it repeat|Want a reminder|'Yes' to what/);
    assert.equal(asked.saved, "Got it.\nAdd “Lantern Rite”, Thu 17 Dec (all day), Genshin Impact, banner window, one-off, no reminder, no note; LifeOS adds it when it next opens. Go ahead?");
    await say("yes", [], "Done.");
    assert.equal(sent().length, 1);
    assert.equal(sent()[0].fields.recurrence, null);
    assert.deepEqual(sent()[0].fields.notifications, []);
  });

  it("“one-off. it's the 5.3 banner” never keeps a reminder she made up", async () => {
    const { say, sent } = run("no-digit-evidence");
    const invented = { title: "Lantern Rite", category: "game", subCategory: "Genshin Impact", eventType: "bannerWindow", start: "2026-12-17", notifications: [{ offsetSeconds: 1800 }] };
    const first = await say("add the Genshin banner window called Lantern Rite tomorrow to LifeOS", [invented], "Got it.");
    assert.match(first.saved, /one-off, no reminder, no note;/);
    const second = await say("one-off. it's the 5.3 banner", [{ ...invented, recurrence: null }], "Got it.");
    assert.equal(second.results[0]!.status, "pending");
    assert.match(second.saved, /one-off, no reminder, no note;/);
    assert.doesNotMatch(second.saved, /30 min/);
    await say("yes", [], "Done.");
    assert.deepEqual(sent()[0].fields.notifications, []);
  });

  it("“remind me 30 min before” after the read-back is a correction: one new read-back, and the yes sends it", async () => {
    const { say, sent } = run("correction");
    await say("add the Genshin banner window called Lantern Rite tomorrow to LifeOS", [{ title: "Lantern Rite", category: "game", subCategory: "Genshin Impact", eventType: "bannerWindow", start: "2026-12-17" }], "Got it.");
    const fix = await say("remind me 30 min before", [{ title: "Lantern Rite", category: "game", subCategory: "Genshin Impact", eventType: "bannerWindow", start: "2026-12-17", notifications: [{ offsetSeconds: 1800 }] }], "Sure.");
    assert.equal(fix.results[0]!.status, "pending");
    assert.deepEqual(sent(), []);
    assert.match(fix.saved, /one-off, a reminder 30 min before the start, no note; LifeOS adds it when it next opens\. Go ahead\?$/);
    await say("yes", [], "Done.");
    assert.equal(sent().length, 1);
    // 9. A bare positive offset is before the start.
    assert.equal(sent()[0].fields.notifications[0].triggerInterval, -1800);
  });
});

describe("the real-model rerun (16 Dec): a correction she didn't call for", { timeout: 30_000 }, () => {
  it("“remind me 30 min before” after the read-back tells her to call again, never “call no connector tool”", async () => {
    const { say, sent } = run("rerun-correction");
    await say("add dinner with Sam on Friday at 8pm to LifeOS", [{ title: "Dinner with Sam", category: "irl", start: "2026-12-18T20:00" }], "Sure.");
    const fix = await say("remind me 30 min before", [], "A reminder 30 minutes before what time, though?");
    assert.match(fix.context, /They changed what you read back, so it wasn't sent\. Call it again now with what they changed/);
    assert.doesNotMatch(fix.context, /call no connector tool/);
    assert.deepEqual(sent(), []);
  });

  it("her near read-back (「追加します」) and her copy of its last sentence go: the hub's read-back is said once, closed with her ask", async () => {
    const { say, pending } = run("rerun-tail", "yuri");
    const asked = await say(
      "明日、原神のバナー「海灯祭」をLifeOSに追加して",
      [{ title: "海灯祭", category: "game", subCategory: "Genshin Impact", eventType: "bannerWindow", start: "2026-12-17" }],
      "わかったわ。\n「海灯祭」を追加します：12月17日(木) 終日、原神・ガチャ期間、一回きり、通知なし、メモなし。LifeOSを次に開いたときに追加されます。この内容で進めてよろしいかしら？",
    );
    assert.equal(asked.saved, "わかったわ。\n「海灯祭」を追加：12月17日(木) 終日、原神・ガチャ期間、一回きり、通知なし、メモなし。LifeOSを次に開いたときに追加されます。 この内容で進めてよろしいかしら？");
    assert.equal(pending().length, 1);
  });

  for (const no of ["no wait", "don't", "no"]) {
    it(`“${no}” is still a plain drop, not a correction`, async () => {
      const { say } = run(`rerun-no-${no.replace(/\W/g, "")}`);
      await say("add dinner with Sam on Friday at 8pm to LifeOS", [{ title: "Dinner with Sam", category: "irl", start: "2026-12-18T20:00" }], "Sure.");
      const drop = await say(no, [], "Okay, I've left it.");
      assert.doesNotMatch(drop.context, /They changed what you read back/);
    });
  }
});

describe("5. the forced call fires only on a message that starts an add", { timeout: 30_000 }, () => {
  it("startsLifeosAdd: questions about an add, and other asks, don't start one", () => {
    for (const text of ["LifeOSに追加してくれた？", "LifeOSに追加してないよね？", "LifeOSの予定、Googleカレンダーにも追加して", "LifeOSに入れておいてって言ったよね", "did you add the event to my LifeOS?", "tell me a joke first", "hold on"]) {
      assert.equal(startsLifeosAdd(text), false, text);
    }
    for (const text of ["明日、原神のバナー「海灯祭」をLifeOSに追加して", "add a Genshin banner window called Lantern Rite tomorrow to LifeOS", "can you add something to my LifeOS?"]) {
      assert.equal(startsLifeosAdd(text), true, text);
    }
  });

  for (const aside of ["tell me a joke first", "hold on"]) {
    it(`with a draft open, “${aside}” with no call isn't sent back to make one`, async () => {
      const { say } = run(`aside-${aside.replace(/\W/g, "")}`);
      const asked = await say("add a Genshin banner window called Lantern Rite to LifeOS", [{ title: "Lantern Rite", category: "game", subCategory: "Genshin Impact", eventType: "bannerWindow" }], "When does it start: which day, and what time?");
      assert.equal(asked.results[0]!.status, "declined");
      const turn = await say(aside, [], "Why did the Slime cross the road? To get to the other side.");
      assert.ok(turn.endTurns.every((ask) => !ask?.requireTool), JSON.stringify(turn.endTurns));
    });
  }
});

describe("8. notes: their own words are kept, hers become “no note”", { timeout: 30_000 }, () => {
  it("a one-character note in their words (「傘」) is kept", async () => {
    const { say, sent } = run("note-kasa", "yuri");
    await say("明日の夜8時から1時間、「散歩」をLifeOSに追加して。リアルの予定で、メモは傘", [{ title: "散歩", category: "irl", start: "2026-12-17T20:00", durationSeconds: 3600, notes: "傘" }], "これで進めていい？");
    await say("はい", [], "了解。");
    assert.equal(sent()[0].fields.notes, "傘");
  });

  it("a note they never gave is read back as “no note” and isn't sent", async () => {
    const { say, sent } = run("note-dropped");
    const asked = await say(FIREFLY_ASK, [{ ...FIREFLY, notes: "Honkai Star Rail banner window, Firefly rerun. One-off, no reminder." }], "Shall I?");
    assert.match(asked.saved, /, no note; LifeOS adds it/);
    await say("yes", [], "Done.");
    assert.equal(sent()[0].fields.notes, "");
  });

  it("a note dictated just before the add message counts as theirs", async () => {
    const { say, sent } = run("note-before");
    await say("for the Firefly rerun, note: save jades for Firefly", [], "Got it.");
    const asked = await say(FIREFLY_ASK, [{ ...FIREFLY, notes: "Save jades for Firefly" }], "Shall I?");
    assert.match(asked.saved, /note “Save jades for Firefly”/);
    await say("yes", [], "Done.");
    assert.equal(sent()[0].fields.notes, "Save jades for Firefly");
  });
});

describe("10. her bare consent ask and the hub's read-back", { timeout: 30_000 }, () => {
  it("when the hub reads back, her “Should I go ahead?” goes and closes its read-back", async () => {
    const { say } = run("ask-closes");
    const asked = await say(FIREFLY_ASK, [FIREFLY], "Should I go ahead?\nFirefly's back, nice.");
    assert.equal(asked.saved, `Firefly's back, nice.\n${FIREFLY_READ} Should I go ahead?`);
  });

  it("when her read-back is the hub's own, word for word, her ask stays as she said it", async () => {
    const { say } = run("ask-stays");
    const asked = await say(FIREFLY_ASK, [FIREFLY], `${FIREFLY_READ} Shall I?`);
    assert.equal(asked.saved, `${FIREFLY_READ} Shall I?`);
  });

  it("outside a change turn, “Shall I?” is said as she wrote it", async () => {
    const { say } = run("ask-chat");
    const chat = await say("I'm thinking of making pasta tonight", [], "Want a quick recipe? Shall I?");
    assert.equal(chat.saved, "Want a quick recipe? Shall I?");
  });
});
