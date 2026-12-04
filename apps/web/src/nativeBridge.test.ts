import { describe, expect, it } from "vitest";
import { levelThrottle, parseCommand, presenceFrom } from "./nativeBridge.ts";

describe("native bridge", () => {
  it("accepts only the commands it knows", () => {
    expect(parseCommand({ type: "talk" })).toEqual({ type: "talk" });
    expect(parseCommand({ type: "stop" })).toEqual({ type: "stop" });
    expect(parseCommand({ type: "summon", agent: "yuri" })).toEqual({ type: "summon", agent: "yuri" });
    expect(parseCommand({ type: "summon" })).toBeNull();
    expect(parseCommand({ type: "rm -rf" })).toBeNull();
    expect(parseCommand(null)).toBeNull();
    expect(parseCommand("talk")).toBeNull();
  });

  it("reports listening over everything else, then speaking, then thinking", () => {
    const base = { micPhase: "idle", transcribing: false, streaming: false, speaking: false };
    expect(presenceFrom(base)).toBe("idle");
    expect(presenceFrom({ ...base, micPhase: "listening", speaking: true })).toBe("listening");
    expect(presenceFrom({ ...base, micPhase: "opening" })).toBe("listening");
    expect(presenceFrom({ ...base, speaking: true, streaming: true })).toBe("speaking");
    expect(presenceFrom({ ...base, streaming: true })).toBe("thinking");
    expect(presenceFrom({ ...base, micPhase: "sending" })).toBe("thinking");
    expect(presenceFrom({ ...base, transcribing: true })).toBe("thinking");
  });

  it("throttles mic levels and clamps them", () => {
    let t = 0;
    const sent: number[] = [];
    const push = levelThrottle((v) => sent.push(v), 10, () => t);
    push(0.5);
    t = 50;
    push(0.9); // too soon
    t = 100;
    push(2);
    t = 250;
    push(-1);
    expect(sent).toEqual([0.5, 1, 0]);
  });
});
