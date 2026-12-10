import { afterEach, describe, expect, it, vi } from "vitest";
import { hiddenNote, musicPlaying, parseNowPlaying, parseStageModel, resetStageModel } from "./stageModel.ts";

describe("no-model mode (Mac app)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    resetStageModel();
  });

  it("reads the host's stageModel message, checked", () => {
    expect(parseStageModel({ type: "stageModel", show: true })).toEqual({ show: true, reason: null, why: null });
    expect(parseStageModel({ type: "stageModel", show: false, reason: "owner" })).toEqual({ show: false, reason: "owner", why: null });
    expect(parseStageModel({ type: "stageModel", show: false, reason: "load", why: "hot" })).toEqual({ show: false, reason: "load", why: "hot" });
    // An unknown reason is the owner's choice; an unknown why is "busy".
    expect(parseStageModel({ type: "stageModel", show: false, reason: "??" })).toEqual({ show: false, reason: "owner", why: null });
    expect(parseStageModel({ type: "stageModel", show: false, reason: "load", why: "x" })).toEqual({ show: false, reason: "load", why: "busy" });
    // The seeded value on __NEFARITH_NATIVE__ has no type.
    expect(parseStageModel({ show: false, reason: "load" })).toEqual({ show: false, reason: "load", why: "busy" });
    expect(parseStageModel({ type: "stageModel" })).toBeNull();
    expect(parseStageModel({ type: "talk", show: false })).toBeNull();
    expect(parseStageModel(null)).toBeNull();
  });

  it("reads nowPlaying", () => {
    expect(parseNowPlaying({ type: "nowPlaying", playing: true, title: "Song", app: "Music" })).toBe(true);
    expect(parseNowPlaying({ type: "nowPlaying", playing: false })).toBe(false);
    expect(parseNowPlaying({ type: "nowPlaying" })).toBeNull();
    expect(parseNowPlaying({ type: "stageModel", playing: true })).toBeNull();
  });

  it("says why only when the Mac hid her model, not when the owner did", () => {
    expect(hiddenNote({ show: true, reason: null, why: null })).toBe("");
    expect(hiddenNote({ show: false, reason: "owner", why: null })).toBe("");
    expect(hiddenNote({ show: false, reason: "load", why: "busy" })).toBe("Hidden while your Mac is busy");
    expect(hiddenNote({ show: false, reason: "load", why: "hot" })).toBe("Hidden while your Mac cools down");
    expect(hiddenNote({ show: false, reason: "load", why: "lowPower" })).toBe("Hidden in Low Power Mode");
  });

  it("follows the host inside the Mac app and ignores it in a browser", () => {
    const target = new EventTarget();
    const fire = (detail: unknown) => target.dispatchEvent(Object.assign(new Event("nefarith:native"), { detail }));
    vi.stubGlobal("window", Object.assign(target, { __NEFARITH_NATIVE__: { platform: "macos", version: "dev" } }));
    expect(musicPlaying()).toBe(false);
    fire({ type: "nowPlaying", playing: true });
    expect(musicPlaying()).toBe(true);
    fire({ type: "nowPlaying", playing: false });
    expect(musicPlaying()).toBe(false);

    // In a browser the same event changes nothing.
    (window as { __NEFARITH_NATIVE__?: unknown }).__NEFARITH_NATIVE__ = undefined;
    fire({ type: "nowPlaying", playing: true });
    expect(musicPlaying()).toBe(false);
  });
});
