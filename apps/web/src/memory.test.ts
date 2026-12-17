import { describe, expect, it } from "vitest";
import {
  addOutcome,
  forgetNotice,
  noticeCanUndo,
  noticeCard,
  alreadyHandled,
  announceNotices,
  cleanKey,
  decideNotice,
  friendlyError,
  kindLabel,
  isListKey,
  labelHolder,
  mergeFresh,
  MEMORY_FILTERS,
  neighbourId,
  noticeAsk,
  settleProposals,
  emptyText,
  filterMemories,
  keyLabel,
  mergeNotices,
  normalizeMemory,
  noticeText,
  noticesFrom,
  undoNotice,
  proposedCount,
  type Memory,
} from "./memory.ts";

let next = 1;
function memory(partial: Partial<Memory>): Memory {
  return normalizeMemory({ id: next++, content: "x", created_at: "2026-11-30T10:00:00Z", ...partial });
}

describe("filterMemories", () => {
  const pref = memory({ kind: "preference", content: "Likes jazz" });
  const fact = memory({ kind: "fact" });
  const openTask = memory({ kind: "task", status: "active" });
  const doneTask = memory({ kind: "task", status: "completed" });
  const dev = memory({ kind: "development" });
  const proposed = memory({ kind: "preference", status: "proposed" });
  const archived = memory({ kind: "fact", status: "archived" });
  const list = [doneTask, pref, fact, openTask, dev, proposed, archived];

  it("All shows settled memories, done tasks last, never proposals or archived", () => {
    expect(filterMemories(list, "all").map((m) => m.id)).toEqual([pref.id, fact.id, openTask.id, dev.id, doneTask.id]);
  });

  it("Tasks keeps done tasks after open ones", () => {
    expect(filterMemories(list, "task")).toEqual([openTask, doneTask]);
  });

  it("Preferences leaves proposed preferences to Needs OK", () => {
    expect(filterMemories(list, "preference")).toEqual([pref]);
    expect(filterMemories(list, "proposed")).toEqual([proposed]);
  });

  it("Developments", () => {
    expect(filterMemories(list, "development")).toEqual([dev]);
  });

  it("counts proposals", () => {
    expect(proposedCount(list)).toBe(1);
    expect(proposedCount([])).toBe(0);
  });
});

describe("normalizeMemory", () => {
  it("treats an old row as an active fact", () => {
    const old = normalizeMemory({ id: 3, content: "Allergic to peanuts", created_at: "2026-01-01" });
    expect(old).toMatchObject({ kind: "fact", status: "active", key: null, updated_at: "2026-01-01" });
  });

  it("drops unknown kinds", () => {
    expect(normalizeMemory({ id: 1, content: "a", kind: "mood" as never }).kind).toBe("fact");
  });
});

describe("empty text", () => {
  it("has a line for every filter", () => {
    for (const filter of ["all", "preference", "task", "development", "proposed"] as const) {
      expect(emptyText(filter).length).toBeGreaterThan(5);
    }
  });
});

describe("keys", () => {
  it("reads a key as words", () => {
    expect(keyLabel("music.likes")).toBe("music likes");
    expect(keyLabel("wake_nef")).toBe("wake nef");
  });

  it("cleans a typed key", () => {
    expect(cleanKey("  Music Likes ")).toBe("music.likes");
    expect(cleanKey("   ")).toBeNull();
  });
});

describe("noticesFrom", () => {
  const at = { afterId: "m1", agentId: "nef" };

  it("tells saved from proposed and done", () => {
    const notices = noticesFrom(
      {
        remembered: [
          { id: 1, content: "Likes jazz", kind: "preference", status: "active" },
          { id: 2, content: "Wakes at 6", kind: "preference", status: "proposed" },
        ],
        completed: [{ id: 3, content: "Rename screenshots" }],
      },
      at,
    );
    expect(notices.map((n) => [n.kind, n.content, n.agentId, n.afterId])).toEqual([
      ["saved", "Likes jazz", null, "m1"],
      ["proposed", "Wakes at 6", "nef", "m1"],
      ["done", "Rename screenshots", null, "m1"],
    ]);
  });

  it("reads verbal accept and reject from any event", () => {
    const notices = noticesFrom({ accepted: [{ id: 2, content: "Wakes at 6" }], rejected: [{ id: 4, content: "Hates tea" }] }, at);
    expect(notices.map((n) => n.kind)).toEqual(["accepted", "rejected"]);
  });

  it("says honestly when she claimed a save and kept nothing", () => {
    const notices = noticesFrom({ missed: [{ content: "my sister is Meera" }] }, at);
    expect(notices.map((n) => [n.kind, n.agentId])).toEqual([["missed", "nef"]]);
    expect(noticeText(notices[0]!, () => "Nef")).toBe("Nef didn't save that.");
    expect(noticeAsk(notices[0]!, notices)).toEqual({ before: "Say “remember …” again, or add it in", link: "Memory" });
  });

  it("flags a reply cut off, and a “noted” that is only waiting for an OK", () => {
    const notices = noticesFrom({ cutOff: true, unconfirmed: true }, at);
    expect(notices.map((n) => n.kind).sort()).toEqual(["cutoff", "unconfirmed"]);
    const text = notices.map((n) => noticeText(n, () => "Nef"));
    expect(text).toContain("Nef's reply was cut off.");
    expect(text).toContain("Nef said it's kept, but it's waiting for your OK.");
    expect(noticesFrom({ cutOff: false, unconfirmed: false }, at)).toEqual([]);
  });

  it("reads a correction as Updated: before → after", () => {
    const notices = noticesFrom(
      { updated: [{ id: 7, before: "Meera's birthday is 14 March.", after: "Meera's birthday is 14 April." }, { id: 8 }] },
      at,
    );
    expect(notices).toHaveLength(1);
    expect(notices[0]?.id).toBe("updated:7");
    expect(noticeText(notices[0]!, () => "Nef")).toBe("Updated: Meera's birthday is 14 March. → Meera's birthday is 14 April.");
    const undone = undoNotice(notices, 7);
    expect(undone[0]?.undone).toBe(true);
    expect(noticeText(undone[0]!, () => "Nef")).toBe("Changed back: Meera's birthday is 14 March.");
    expect(undoNotice(notices, 8)[0]?.undone).toBeUndefined();
  });

  it("treats a remembered item without a status as saved (older hub)", () => {
    expect(noticesFrom({ remembered: [{ content: "Allergic to peanuts" }] }, at)[0]?.kind).toBe("saved");
  });

  it("ignores junk", () => {
    expect(noticesFrom(null, at)).toEqual([]);
    expect(noticesFrom({ remembered: "nope", completed: [null, { id: 1 }, { content: "  " }] }, at)).toEqual([]);
  });
});

describe("mergeNotices", () => {
  const at = { afterId: "m1", agentId: "nef" };

  it("replaces a proposal once it is accepted", () => {
    const proposed = noticesFrom({ remembered: [{ id: 2, content: "Wakes at 6", status: "proposed" }] }, at);
    const accepted = noticesFrom({ accepted: [{ id: 2, content: "Wakes at 6" }] }, { ...at, afterId: "m2" });
    const merged = mergeNotices(proposed, accepted);
    expect(merged.map((n) => [n.kind, n.afterId])).toEqual([["accepted", "m2"]]);
  });

  it("does not double up the same notice", () => {
    const one = noticesFrom({ remembered: [{ id: 1, content: "a", status: "active" }] }, at);
    expect(mergeNotices(one, one)).toHaveLength(1);
  });
});

describe("noticeText", () => {
  const nameFor = (id: string) => (id === "nef" ? "Nef" : id);
  const base = { id: "x", content: "Likes jazz", agentId: null, afterId: null };

  it("reads at a glance", () => {
    expect(noticeText({ ...base, kind: "saved" }, nameFor)).toBe("Saved: Likes jazz");
    expect(noticeText({ ...base, kind: "accepted" }, nameFor)).toBe("Saved: Likes jazz");
    expect(noticeText({ ...base, kind: "done" }, nameFor)).toBe("Done: Likes jazz");
    expect(noticeText({ ...base, kind: "rejected" }, nameFor)).toBe("Not saved: Likes jazz");
    expect(noticeText({ ...base, kind: "proposed", agentId: "nef" }, nameFor)).toBe("Nef wants to remember: Likes jazz.");
  });
});

describe("review fixes", () => {
  const nameFor = (id: string) => (id === "nef" ? "Nef" : id);
  const at = { afterId: "m1", agentId: "nef" };
  const ask = (id: number, content: string) =>
    noticesFrom({ remembered: [{ id, content, status: "proposed" }] }, at);

  it("labels developments as updates", () => {
    expect(kindLabel("development")).toBe("Update");
    expect(MEMORY_FILTERS.find((f) => f.value === "development")?.label).toBe("Updates");
    expect(emptyText("development")).toMatch(/^No updates/);
  });

  it("falls back to Someone and ends the ask as a sentence", () => {
    const [notice] = noticesFrom({ remembered: [{ id: 1, content: "Wakes at 6", status: "proposed" }] }, { afterId: null, agentId: null });
    expect(noticeText(notice!, nameFor)).toBe("Someone wants to remember: Wakes at 6.");
  });

  it("puts one ask on the last open proposal, counting the others", () => {
    const one = ask(1, "Wakes at 6");
    expect(noticeAsk(one[0]!, one)).toEqual({ before: "Say yes, or", link: "open Memory" });
    const two = mergeNotices(one, ask(2, "Tea after lunch"));
    expect(noticeAsk(two[0]!, two)).toBeNull();
    expect(noticeAsk(two[1]!, two)?.before).toBe("Say yes to save both, or");
    const three = mergeNotices(two, ask(3, "Jazz"));
    expect(noticeAsk(three[2]!, three)?.before).toBe("Say yes to save all 3, or");
  });

  it("old asks say they're waiting once the owner speaks again", () => {
    const settled = settleProposals(ask(1, "Wakes at 6"));
    expect(settled[0]?.stale).toBe(true);
    expect(noticeAsk(settled[0]!, settled)).toEqual({ before: "Waiting in", link: "Memory" });
    const saved = noticesFrom({ remembered: [{ id: 9, content: "x", status: "active" }] }, at);
    expect(settleProposals(saved)).toBe(saved);
  });

  it("a panel decision turns the ask into its answer in place", () => {
    const list = mergeNotices(ask(1, "Wakes at 6"), noticesFrom({ completed: [{ id: 5, content: "Done thing" }] }, at));
    const decided = decideNotice(list, 1, "accepted");
    expect(decided.map((n) => n.kind)).toEqual(["accepted", "done"]);
    expect(noticeText(decided[0]!, nameFor)).toBe("Saved: Wakes at 6");
    expect(decideNotice(list, 99, "rejected")).toEqual(list);
  });

  it("announces every notice of a turn", () => {
    const list = mergeNotices(noticesFrom({ remembered: [{ id: 1, content: "Jazz", status: "active" }] }, at), ask(2, "Wakes at 6"));
    expect(announceNotices(list, nameFor)).toBe("Saved: Jazz Nef wants to remember: Wakes at 6. Say yes, or open Memory.");
  });

  it("maps hub errors to plain words", () => {
    expect(friendlyError(500, "boom")).toBe("Couldn't reach Nefarith. Try again.");
    expect(friendlyError(0, "")).toBe("Couldn't reach Nefarith. Try again.");
    expect(friendlyError(400, "Another memory already uses that key")).toBe("Another preference already has that label.");
    expect(friendlyError(400, "content is required")).toBe("content is required");
    expect(alreadyHandled(404)).toBe(true);
    expect(alreadyHandled(409)).toBe(true);
    expect(alreadyHandled(400)).toBe(false);
    expect(friendlyError(409, "Another memory already uses that key")).toBe("Another preference already has that label.");
    expect(friendlyError(409, "That key is taken")).toBe("Another preference already has that label.");
    expect(alreadyHandled(409, "That key is taken")).toBe(false);
    expect(alreadyHandled(409, "Memory is not waiting for approval")).toBe(true);
  });

  it("normalises labels like the hub", () => {
    expect(cleanKey("Music likes")).toBe("music.likes");
    expect(cleanKey("wake/time!")).toBe("wake.time");
    expect(cleanKey("...")).toBeNull();
  });

  it("finds the preference a label would replace", () => {
    const list = [
      memory({ kind: "preference", key: "music.likes", content: "Jazz" }),
      memory({ kind: "preference", key: "schedule.sleep", content: "Midnight" }),
      memory({ kind: "preference", key: "wake.time", status: "proposed" }),
    ];
    expect(labelHolder(list, "Schedule sleep")?.content).toBe("Midnight");
    // Likes and avoids add up: a new one replaces nothing.
    expect(labelHolder(list, "Music likes")).toBeNull();
    expect(labelHolder(list, "wake time")).toBeNull();
    expect(labelHolder(list, "")).toBeNull();
  });

  it("allergies, favourites and dislikes add up too, as on the hub", () => {
    const list = [memory({ kind: "preference", key: "allergies", content: "Peanuts" }), memory({ kind: "preference", key: "games.favourite", content: "Hades" })];
    expect(labelHolder(list, "allergies")).toBeNull();
    expect(labelHolder(list, "Games favourite")).toBeNull();
    for (const key of ["food.dislike", "food.hates", "music.loves", "food.allergy", "anime.favorites"]) expect(isListKey(key)).toBe(true);
    expect(isListKey("food.likelihood")).toBe(false);
  });

  it("says what an add did", () => {
    const old = memory({ kind: "fact", content: "Allergic to peanuts" });
    const pref = memory({ kind: "preference", key: "music.likes", content: "Jazz" });
    const before = [old, pref];
    // Older hub: no replaced/existing in the reply.
    expect(addOutcome(before, memory({ content: "New" }), "fact")).toBe("Saved.");
    expect(addOutcome(before, old, "task")).toBe("Already saved as a fact.");
    expect(addOutcome(before, { ...old }, "fact")).toBe("Already saved.");
    expect(addOutcome(before, { ...pref, content: "Lo-fi" }, "preference")).toBe("Replaced: Jazz");
    // Newer hub.
    expect(addOutcome(before, { ...pref, content: "Lo-fi" }, "preference", { replaced: { content: "Jazz!" }, existing: false })).toBe("Replaced: Jazz!");
    expect(addOutcome([], { ...old, kind: "task" }, "fact", { replaced: null, existing: true })).toBe("Already saved as a task.");
    expect(addOutcome([], memory({ kind: "development" }), "fact", { replaced: null, existing: true })).toBe("Already saved as an update.");
    expect(addOutcome([], memory({}), "fact", { replaced: null, existing: false })).toBe("Saved.");
  });

  it("finds the next row to land on", () => {
    const [a, b, c] = [memory({}), memory({}), memory({})];
    expect(neighbourId([a!, b!, c!], b!.id)).toBe(c!.id);
    expect(neighbourId([a!, b!, c!], c!.id)).toBe(b!.id);
    expect(neighbourId([a!], a!.id)).toBeNull();
  });

  it("a stale refresh can't undo rows with a change in flight", () => {
    const kept = memory({ content: "edited on screen" });
    const forgotten = memory({ content: "being forgotten" });
    const adding = memory({ id: -5, content: "being added" });
    const other = memory({ content: "other" });
    const current = [adding, kept, other];
    const fresh = [{ ...kept, content: "old at hub" }, forgotten, { ...other, content: "other, newer" }];
    const busy = new Set([kept.id, forgotten.id, adding.id]);
    expect(mergeFresh(current, fresh, busy).map((m) => m.content)).toEqual(["being added", "edited on screen", "other, newer"]);
    expect(mergeFresh(current, fresh, new Set())).toBe(fresh);
  });
});

describe("chat cards", () => {
  const saved = { id: "saved:12", kind: "saved" as const, content: "Likes tea", agentId: "nef", afterId: "m1" };
  it("titles a saved memory and lets it be taken back", () => {
    expect(noticeCard(saved, () => "Nefarith")).toEqual({ title: "Saved to memory", body: "Likes tea" });
    expect(noticeCanUndo(saved)).toBe(true);
  });
  it("reads Not saved once forgotten, with no Undo left", () => {
    const [after] = forgetNotice([saved], 12);
    expect(after?.kind).toBe("rejected");
    expect(noticeCanUndo(after!)).toBe(false);
    expect(noticeCard(after!, () => "")).toEqual({ title: "Not saved", body: "Likes tea" });
  });
  it("keeps a sentence-only notice untitled", () => {
    expect(noticeCard({ id: "missed:1", kind: "missed", content: "", agentId: "nef", afterId: null }, () => "Nefarith").title).toBeNull();
  });
});
