import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { daySlot, presenceFor, withClockNote } from "./clock.ts";
import { buildModelMessages } from "./turn.ts";

describe("day slot", () => {
  it("splits the day at 5, 12, 17, and 22", () => {
    assert.equal(daySlot(4), "night");
    assert.equal(daySlot(5), "morning");
    assert.equal(daySlot(11), "morning");
    assert.equal(daySlot(12), "afternoon");
    assert.equal(daySlot(16), "afternoon");
    assert.equal(daySlot(17), "evening");
    assert.equal(daySlot(21), "evening");
    assert.equal(daySlot(22), "night");
    assert.equal(daySlot(0), "night");
  });

  it("reads the hub clock, not UTC", () => {
    const morning = presenceFor(new Date("2026-01-15T04:30:00.000Z"), "Asia/Kolkata");
    const afternoon = presenceFor(new Date("2026-01-15T06:30:00.000Z"), "Asia/Kolkata");
    const evening = presenceFor(new Date("2026-01-15T11:30:00.000Z"), "Asia/Kolkata");
    const night = presenceFor(new Date("2026-01-15T16:30:00.000Z"), "Asia/Kolkata");
    assert.equal(morning.slot, "morning");
    assert.equal(afternoon.slot, "afternoon");
    assert.equal(evening.slot, "evening");
    assert.equal(night.slot, "night");
    assert.match(morning.modelNote, /^Local time 15 Jan 2026, 10:00 am \(morning\)/);
    assert.notEqual(morning.line, morning.modelNote);
  });
});

describe("buildModelMessages", () => {
  it("notes each user message with its own send time and leaves replies alone", () => {
    const history = [
      { role: "user" as const, content: "Earlier." },
      { role: "assistant" as const, content: "Noted." },
      { role: "user" as const, content: "Now." },
    ];
    const built = buildModelMessages(
      history,
      new Date("2026-01-15T04:30:00.000Z"),
      "Asia/Kolkata",
    );
    assert.equal(history[2]?.content, "Now.");
    // Date only on the first message of a day; never the clock time.
    assert.equal(built[0]?.content, "Earlier.\n\n[context] sent in the morning [date 2026-01-15 (Thursday)].");
    assert.equal(built[2]?.content, "Now.\n\n[context] sent in the morning.");
    assert.equal(built[1]?.content, "Noted.");
  });

  it("scrubs leaked control tags from stored replies without touching them", () => {
    const history = [
      { role: "user" as const, content: "Rename them." },
      {
        role: "assistant" as const,
        content: "Fine.\n<reasoning_effort>0</reasoning_effort>",
        sentences: JSON.stringify([{ text: "Fine. <reasoning_effort>0</reasoning_effort>", emotion: "default" }]),
      },
      { role: "user" as const, content: "Go." },
    ];
    const built = buildModelMessages(history, new Date("2026-01-15T04:30:00.000Z"), "Asia/Kolkata");
    assert.doesNotMatch(built[1]?.content ?? "", /reasoning_effort/);
    assert.match(history[1]!.content, /reasoning_effort/);
  });

  it("writes the date as a bracketed label that can't open a sentence", () => {
    const built = buildModelMessages([{ role: "user" as const, content: "Hey." }], new Date("2026-12-02T03:00:00.000Z"), "Asia/Kolkata");
    assert.match(built[0]?.content ?? "", /\[date 2026-12-02 \(Wednesday\)\]/);
    // "…morning, Wed 2 Dec 2026." read like a sentence start and leaked into replies ("Oh, Wed…").
    assert.doesNotMatch(built[0]?.content ?? "", /\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun) \d|\d{1,2} (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b/);
  });

  it("gives the hour only late at night", () => {
    const built = buildModelMessages(
      [{ role: "user" as const, content: "One more hour?" }],
      new Date("2026-01-14T20:40:00.000Z"),
      "Asia/Kolkata",
    );
    assert.equal(built[0]?.content, "One more hour?\n\n[context] sent late at night, around 2 am [date 2026-01-15 (Thursday)]. The owner may be tired.");
  });

  it("moves other companions' replies to the user side as quoted speech", () => {
    const built = buildModelMessages(
      [
        { role: "user", content: "Hi." },
        { role: "assistant", content: "Capella, yours.", agent_id: "nef" },
        { role: "assistant", content: "Fine.", agent_id: "capella" },
        { role: "user", content: "Go." },
      ],
      new Date("2026-01-15T04:30:00.000Z"),
      "Asia/Kolkata",
      { id: "capella", names: { nef: "Nef", capella: "Ellie" } },
    );
    assert.deepEqual(built[1], { role: "user", content: "[Nef said, about you: “Capella” is you] Capella, yours." });
    assert.deepEqual(built[2], { role: "assistant", content: "Fine." });
  });

  it("marks a companion's line that names the speaker as about her (4 Dec)", () => {
    const history = [
      { role: "user" as const, content: "Can you bring up the settings menu for me, please?" },
      { role: "assistant" as const, content: "Capella handles anything that touches the machine's setup, so she's the one.", agent_id: "nef" },
    ];
    const names = { nef: "Nef", capella: "Ellie", yuri: "Yuri" };
    const at = new Date("2026-12-04T02:40:04.000Z");
    assert.match(buildModelMessages(history, at, "UTC", { id: "capella", names })[1]!.content, /^\[Nef said, about you: “Capella” is you\] Capella handles/);
    // Her short name counts too; a line about someone else stays plain.
    const short = [{ ...history[0]! }, { role: "assistant" as const, content: "Ellie, yours.", agent_id: "nef" }];
    assert.match(buildModelMessages(short, at, "UTC", { id: "capella", names })[1]!.content, /^\[Nef said, about you: “Ellie” is you\]/);
    assert.match(buildModelMessages(history, at, "UTC", { id: "yuri", names })[1]!.content, /^\[Nef said\] Capella/);
  });

  it("marks the owner's words that sit among other companions' quoted lines (3 Dec)", () => {
    // Sunny's view of the real chat: her first word in it, after Nef and three others.
    const history = [
      { role: "assistant" as const, content: "Earlier you said something about not wanting to live. Are you safe right now?", agent_id: "nef" },
      { role: "user" as const, content: "I am safe right now. Thanks for your concern, Nef." },
      { role: "assistant" as const, content: "Okay. Good. I'm glad you're safe.", agent_id: "nef" },
      { role: "user" as const, content: "Do you remember that I love being around all you guys?" },
      { role: "assistant" as const, content: "Mm. Yeah, I remember. Yuri, your turn.", agent_id: "nef" },
      { role: "assistant" as const, content: "Yuri's just going to sit close.", agent_id: "yuri" },
    ];
    const names = { nef: "Nef", yuri: "Yuri", sonora: "Sunny" };
    const built = buildModelMessages(history, new Date("2026-12-03T11:52:50.000Z"), "UTC", { id: "sonora", names });
    assert.match(built[1]!.content, /^\[The owner said\] I am safe right now\./);
    assert.match(built[3]!.content, /^\[The owner said\] Do you remember/);
    assert.equal(built[2]!.content, "[Nef said] Okay. Good. I'm glad you're safe.");
    assert.ok(built.every((message) => !("quoted" in message)));
    // Nef's own view: her replies are her own turns, so nothing needs marking.
    const own = buildModelMessages(history.slice(0, 4), new Date("2026-12-03T11:52:50.000Z"), "UTC", { id: "nef", names });
    assert.ok(own.every((message) => !message.content.startsWith("[The owner said]")));
    // Without a speaker (no companions quoted) the owner's words stay as they were.
    assert.doesNotMatch(buildModelMessages(history, new Date(), "UTC")[1]!.content, /The owner said/);
  });

  it("does not invent a clock note when the turn has no user message", () => {
    const built = withClockNote(
      [{ role: "assistant" as const, content: "Hello." }],
      "Local morning.",
    );
    assert.equal(built[0]?.content, "Hello.");
  });
});

describe("time notes", () => {
  it("keeps an older message's note identical across turns", () => {
    const first = { role: "user" as const, content: "Hi.", created_at: "2026-01-15T16:30:00.000Z" };
    const a = buildModelMessages([first], new Date("2026-01-15T16:31:00.000Z"), "Asia/Kolkata");
    const b = buildModelMessages(
      [first, { role: "assistant", content: "Late one." }, { role: "user", content: "Yeah." }],
      new Date("2026-01-15T18:00:00.000Z"),
      "Asia/Kolkata",
    );
    assert.equal(a[0]?.content, b[0]?.content);
    assert.match(a[0]?.content ?? "", /late at night, around 10 pm.*may be tired/);
  });
});

describe("exact time on request", () => {
  it("adds the clock only to a message that asks for it, and keeps it stable", () => {
    const asked = { role: "user" as const, content: "what time is it?", created_at: "2026-11-30T15:50:00.000Z" };
    const a = buildModelMessages([asked], new Date("2026-11-30T15:50:00.000Z"), "Asia/Kolkata");
    const b = buildModelMessages(
      [asked, { role: "assistant", content: "Late-ish." }, { role: "user", content: "ok" }],
      new Date("2026-11-30T16:10:00.000Z"),
      "Asia/Kolkata",
    );
    assert.match(a[0]?.content ?? "", /\[date 2026-11-30 \(Monday\)\]\. They asked: it was 9:20 pm\./);
    assert.equal(a[0]?.content, b[0]?.content);
    assert.doesNotMatch(b[2]?.content ?? "", /They asked/);
  });

  it("tells real time questions from look-alikes", () => {
    const asks = (content: string) =>
      /They asked/.test(buildModelMessages([{ role: "user" as const, content }], new Date("2026-11-30T15:50:00.000Z"), "Asia/Kolkata")[0]?.content ?? "");
    for (const yes of ["what time is it?", "what’s the time?", "whats the time", "what's the time now", "what day is it today?", "is it monday today?", "what's the date?", "hey, what is the time, Ellie?", "今何時？", "今日何曜日？", "今日は何日？"]) {
      assert.ok(asks(yes), `should ask: ${yes}`);
    }
    for (const no of ["what time should we meet tomorrow?", "let's see what the day brings", "what's the time limit on that?", "which day works for the dentist?", "what date is the launch?", "何時間寝た？", "何日間かかる？"]) {
      assert.ok(!asks(no), `should not ask: ${no}`);
    }
  });

  it("recognises Japanese time questions", () => {
    const built = buildModelMessages([{ role: "user" as const, content: "今何時？" }], new Date("2026-11-30T15:50:00.000Z"), "Asia/Kolkata");
    assert.match(built[0]?.content ?? "", /They asked: it was 9:20 pm/);
  });
});
