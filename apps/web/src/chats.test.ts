import { describe, expect, it } from "vitest";
import { batchEnds, batchesFromPending, chatName, chatPreview, chatTime, chatsWord, cleanTitle, deletedText, focusAfterRemoval, lastActiveLabel, liveBatches, olderThan, undoAll, undoText, type UndoBatch } from "./chats.ts";

const NOW = new Date(2026, 11, 1, 15, 0).getTime();
const daysAgo = (n: number, hour = 12) => {
  const at = new Date(NOW);
  at.setDate(at.getDate() - n);
  at.setHours(hour, 0, 0, 0);
  return at.toISOString();
};

describe("lastActiveLabel", () => {
  it("speaks in minutes, hours and days for the last week, like the iPhone", () => {
    expect(lastActiveLabel(new Date(NOW - 20_000).toISOString(), NOW)).toBe("just now");
    expect(lastActiveLabel(new Date(NOW - 12 * 60_000).toISOString(), NOW)).toBe("12 min ago");
    expect(lastActiveLabel(daysAgo(0, 3), NOW)).toBe("12 h ago");
    expect(lastActiveLabel(daysAgo(1, 15), NOW)).toBe("yesterday");
    expect(lastActiveLabel(daysAgo(4), NOW)).toBe("4 days ago");
  });

  it("gives a date after that, with the year only when it differs", () => {
    expect(lastActiveLabel(daysAgo(20), NOW)).not.toMatch(/\d{4}/);
    expect(lastActiveLabel(daysAgo(400), NOW)).toMatch(/\d{4}/);
  });

  it("says nothing for a missing or broken date", () => {
    expect(lastActiveLabel(undefined, NOW)).toBe("");
    expect(lastActiveLabel("nope", NOW)).toBe("");
  });
});

describe("olderThan", () => {
  const chats = [
    { id: "new", title: "", long_session: 0, last_active_at: daysAgo(2) },
    { id: "month", title: "", long_session: 0, last_active_at: daysAgo(31) },
    { id: "ancient", title: "", long_session: 0, last_active_at: daysAgo(200) },
    { id: "unknown", title: "", long_session: 0 },
  ];

  it("picks chats with nothing said since the cutoff", () => {
    expect(olderThan(chats, 7, NOW)).toEqual(["month", "ancient"]);
    expect(olderThan(chats, 90, NOW)).toEqual(["ancient"]);
    expect(olderThan(chats, 365, NOW)).toEqual([]);
  });
});

describe("focusAfterRemoval", () => {
  it("moves to the next row that stays, else the one before", () => {
    expect(focusAfterRemoval(["a", "b", "c"], ["b"])).toBe("c");
    expect(focusAfterRemoval(["a", "b", "c"], ["c"])).toBe("b");
    expect(focusAfterRemoval(["a", "b", "c", "d"], ["b", "c"])).toBe("d");
    expect(focusAfterRemoval(["a", "b"], ["a", "b"])).toBeNull();
    expect(focusAfterRemoval(["a"], ["x"])).toBeNull();
  });
});

describe("words", () => {
  it("counts chats", () => {
    expect(chatsWord(1)).toBe("1 chat");
    expect(chatsWord(3)).toBe("3 chats");
  });

  it("tidies a new name", () => {
    expect(cleanTitle("  Trip \n to   Kyoto ")).toBe("Trip to Kyoto");
    expect(cleanTitle("   ")).toBeNull();
    expect(cleanTitle("x".repeat(100))).toHaveLength(80);
  });

  it("says what was deleted", () => {
    expect(deletedText(["Trip"])).toBe("Deleted “Trip”.");
    expect(deletedText(["a", "b"])).toBe("Deleted 2 chats.");
  });
});

describe("undo batches", () => {
  const batch = (ids: string[], at: number, undoMs = 30_000): UndoBatch => ({ ids, titles: ids.map((id) => id.toUpperCase()), at, undoMs });

  it("each batch expires on its own, a second before the hub purges", () => {
    const first = batch(["a"], 0);
    const second = batch(["b", "c"], 10_000);
    expect(liveBatches([first, second], 28_999)).toHaveLength(2);
    expect(liveBatches([first, second], 29_000)).toEqual([second]);
    expect(liveBatches([first, second], 39_000)).toEqual([]);
  });

  it("names the newest delete and counts the rest", () => {
    expect(undoText([batch(["a"], 0)])).toBe("Deleted “A”.");
    expect(undoText([batch(["a"], 0), batch(["b"], 1)])).toBe("Deleted “B” and 1 more.");
    expect(undoText([batch(["a", "d"], 0), batch(["b", "c"], 1)])).toBe("Deleted 2 chats and 2 more.");
    expect(undoText([])).toBe("");
  });

  it("undoes the union of every live batch", () => {
    const all = undoAll([batch(["a"], 0), batch(["b", "c"], 1)]);
    expect(all.ids).toEqual(["a", "b", "c"]);
    expect(all.titles.get("b")).toBe("B");
  });
});

describe("Undo after a reload", () => {
  const hubNow = "2026-12-02T10:00:20.000Z";
  const row = (id: string, deletedAt: string) => ({
    id,
    title: id.toUpperCase(),
    deleted_at: deletedAt,
    purgeAt: new Date(Date.parse(deletedAt) + 30_000).toISOString(),
  });

  it("rebuilds one batch per delete, each with the time it has left", () => {
    const local = 5_000_000;
    const batches = batchesFromPending(
      [row("a", "2026-12-02T10:00:00.000Z"), row("b", "2026-12-02T10:00:15.000Z"), row("c", "2026-12-02T10:00:15.000Z")],
      hubNow,
      30_000,
      local,
    );
    expect(batches.map((batch) => batch.ids)).toEqual([["a"], ["b", "c"]]);
    // a: 10 s left on the hub, so 9 s of Undo here; b+c: 25 s left, 24 s here.
    expect(batchEnds(batches[0]!) - local).toBe(9_000);
    expect(batchEnds(batches[1]!) - local).toBe(24_000);
    expect(undoText(batches)).toBe("Deleted 2 chats and 1 more.");
  });

  it("skips what is about to go, and works when the page's clock is off", () => {
    const batches = batchesFromPending([row("a", "2026-12-02T09:59:50.500Z")], hubNow, 30_000, 123);
    expect(batches).toEqual([]);
    const skewed = batchesFromPending([row("b", "2026-12-02T10:00:10.000Z")], hubNow, 30_000, 999_999_999);
    expect(batchEnds(skewed[0]!) - 999_999_999).toBe(19_000);
  });
});

describe("a Past chats row", () => {
  const nameOf = (id: string | null | undefined) => ({ nef: "Nefarith", yuri: "Yuri" })[id ?? ""] ?? "Nefarith";
  const base = { id: "a", title: "Hey Nef, it's…", long_session: 0, active_agent_id: "yuri", message_count: 4 };

  it("says the time the iPhone way", () => {
    const now = new Date(NOW);
    expect(chatTime(new Date(2026, 11, 1, 9, 5).toISOString(), now)).toBe("09:05");
    expect(chatTime(daysAgo(1), now)).toBe("Yesterday");
    expect(chatTime(new Date(2026, 10, 28, 12).toISOString(), now)).toBe("Sat");
    expect(chatTime(new Date(2026, 10, 6, 12).toISOString(), now)).toBe("6 Nov");
    expect(chatTime(undefined, now)).toBe("");
  });

  it("is named for who it's with until you name it", () => {
    expect(chatName(base, nameOf)).toBe("Yuri");
    expect(chatName({ ...base, roundtable: 1 }, nameOf)).toBe("Roundtable");
    expect(chatName({ ...base, title: "Trip", title_set: 1 }, nameOf)).toBe("Trip");
  });

  it("previews the newest message, marking yours and who spoke at a table", () => {
    expect(chatPreview({ ...base, preview: "Fine.\n I'll  remind you", preview_role: "assistant" }, nameOf)).toBe("Fine. I'll remind you");
    expect(chatPreview({ ...base, preview: "eggs?", preview_role: "user" }, nameOf)).toBe("You: eggs?");
    expect(chatPreview({ ...base, roundtable: 1, preview: "Long walk.", preview_role: "assistant", preview_agent_id: "yuri" }, nameOf)).toBe("Yuri: Long walk.");
    expect(chatPreview({ ...base, message_count: 0, preview: "" }, nameOf)).toBe("Nothing said yet");
  });
});
