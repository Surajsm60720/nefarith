import { describe, expect, it } from "vitest";
import { leaveTo, markAnswered, markSpoken, startRound, waitingSeats } from "./roundtable.ts";

describe("waitingSeats", () => {
  it("waits for her voice when voices are on, for her words when they're off", () => {
    let round = startRound(["nef", "yuri", "amethyst"], null);
    expect(waitingSeats(round, true)).toEqual(["nef", "yuri", "amethyst"]);
    round = markAnswered(round, "nef")!;
    round = markAnswered(round, "yuri")!;
    // Nef's words and Yuri's are in, but only Nef is talking yet.
    round = markSpoken(round, "nef")!;
    expect(waitingSeats(round, true)).toEqual(["yuri", "amethyst"]);
    expect(waitingSeats(round, false)).toEqual(["amethyst"]);
  });

  it("keeps what's been said when someone is invited mid-round", () => {
    const round = markSpoken(markAnswered(startRound(["nef"], null), "nef"), "nef");
    expect(waitingSeats(startRound(["nef", "yuri"], round), true)).toEqual(["yuri"]);
  });

  it("is empty with no round", () => {
    expect(waitingSeats(null, true)).toEqual([]);
  });
});

describe("leaveTo", () => {
  const chats = [
    { id: "table", roundtable: 1 },
    { id: "newest" },
    { id: "older" },
    { id: "old-table", roundtable: 1 },
  ];
  it("goes back to the chat you came from", () => {
    expect(leaveTo(chats, "older", "table")).toBe("older");
  });
  it("falls back to your newest ordinary chat", () => {
    expect(leaveTo(chats, "deleted", "table")).toBe("newest");
    expect(leaveTo(chats, "old-table", "table")).toBe("newest");
    expect(leaveTo(chats, null, "table")).toBe("newest");
  });
  it("finds nothing when every chat is a table", () => {
    expect(leaveTo([{ id: "table", roundtable: 1 }], null, "table")).toBeNull();
  });
});
