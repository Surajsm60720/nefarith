import { afterEach, describe, expect, it } from "vitest";
import { appToOpen, macMessage, windowToChange, clientHeaders, hostSaysReminder, levelThrottle, pageStaysQuiet, parseCommand, presenceFrom, viewTarget } from "./nativeBridge.ts";

describe("native bridge", () => {
  it("accepts only the commands it knows", () => {
    expect(parseCommand({ type: "talk" })).toEqual({ type: "talk" });
    expect(parseCommand({ type: "stop" })).toEqual({ type: "stop" });
    expect(parseCommand({ type: "roundtable" })).toEqual({ type: "roundtable" });
    expect(parseCommand({ type: "summon", agent: "yuri" })).toEqual({ type: "summon", agent: "yuri" });
    expect(parseCommand({ type: "summon" })).toBeNull();
    expect(parseCommand({ type: "refresh" })).toEqual({ type: "refresh" });
    expect(parseCommand({ type: "refresh", agent: "yuri" })).toEqual({ type: "refresh" });
    expect(parseCommand({ type: "rm -rf" })).toBeNull();
    expect(parseCommand(null)).toBeNull();
    expect(parseCommand("talk")).toBeNull();
  });

  it("lets a native talk open the page's own panels, and nothing else (4 Dec: reminders)", () => {
    for (const view of ["memory", "memory.waiting", "reminders", "logs", "chats"]) expect(parseCommand({ type: "open", view })).toEqual({ type: "open", view });
    expect(parseCommand({ type: "open", view: "settings" })).toBeNull();
    expect(parseCommand({ type: "open" })).toBeNull();
  });

  // 5 Dec: the Mac reports back by the hub's id; several windows arrange in one go.
  it("passes the hub's action on to the host with its id, checked", () => {
    const id = "0b6f6a3e-6d8e-4b0a-9a51-3c2d8f2f7a10";
    expect(macMessage({ type: "open_app", name: "TextEdit", id })).toEqual({ type: "openApp", name: "TextEdit", id });
    expect(macMessage({ type: "window", op: "maximize", target: "recent", id })).toEqual({ type: "window", op: "maximize", target: "recent", id });
    expect(macMessage({ type: "arrange", apps: ["TextEdit", "Notes"], layout: "main_left", id })).toEqual({ type: "arrange", apps: ["TextEdit", "Notes"], layout: "main_left", id });
    expect(macMessage({ type: "arrange", apps: [], layout: "sideways" })).toEqual({ type: "arrange", apps: [] });
    expect(macMessage({ type: "arrange", apps: ["TextEdit", "/bin/sh"] })).toBeNull();
    expect(macMessage({ type: "open_app", name: "TextEdit", id: "../../x" })).toEqual({ type: "openApp", name: "TextEdit" });
    expect(macMessage({ type: "open", view: "memory" })).toBeNull();
  });

  it("passes a sound, screen or music action on, checked", () => {
    const id = "0b6f6a3e-6d8e-4b0a-9a51-3c2d8f2f7a10";
    expect(macMessage({ type: "system", op: "volume_set", level: 30, id })).toEqual({ type: "system", op: "volume_set", level: 30, id });
    expect(macMessage({ type: "system", op: "pause" })).toEqual({ type: "system", op: "pause" });
    expect(macMessage({ type: "system", op: "volume_set" })).toBeNull();
    expect(macMessage({ type: "system", op: "volume_set", level: 300 })).toBeNull();
    expect(macMessage({ type: "system", op: "shell" })).toBeNull();
  });

  it("passes a window change on, checked", () => {
    expect(windowToChange({ type: "window", op: "move", target: "app", app: "TextEdit", arrangement: "left" })).toEqual({ type: "window", op: "move", target: "app", app: "TextEdit", arrangement: "left" });
    expect(windowToChange({ type: "window", op: "close", target: "front" })).toEqual({ type: "window", op: "close", target: "front" });
    expect(windowToChange({ type: "window", op: "maximize", target: "recent" })).toEqual({ type: "window", op: "maximize", target: "recent" });
    expect(windowToChange({ type: "window", op: "force_quit", target: "app", app: "TextEdit" })).toEqual({ type: "window", op: "force_quit", target: "app", app: "TextEdit" });
    expect(windowToChange({ type: "window", op: "rm", target: "front" })).toBeNull();
    expect(windowToChange({ type: "window", op: "quit", target: "app", app: "/bin/sh" })).toBeNull();
    expect(windowToChange({ type: "window", op: "quit", target: "everything" })).toBeNull();
  });

  it("passes only an app's name on to the Mac app", () => {
    expect(appToOpen({ type: "open_app", name: "Google Chrome" })).toBe("Google Chrome");
    expect(appToOpen({ type: "open", view: "reminders" })).toBeNull();
    for (const name of ["/Applications/Safari.app", "https://example.com", "~/x", "", 7]) expect(appToOpen({ type: "open_app", name })).toBeNull();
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

describe("views a companion opens", () => {
  afterEach(() => {
    delete (globalThis as { window?: unknown }).window;
  });

  it("routes panels to the page and native screens to the Mac app", () => {
    // In a browser, native screens have nowhere to go, and no client header is sent.
    (globalThis as { window?: unknown }).window = {};
    expect(viewTarget("reminders")).toEqual({ kind: "rail", tab: "reminders" });
    expect(viewTarget("chats")).toEqual({ kind: "script", view: "chats" });
    expect(viewTarget("settings")).toEqual({ kind: "rail", tab: "settings" });
    expect(viewTarget("settings.voice")).toEqual({ kind: "rail", tab: "settings" });
    expect(viewTarget("settings.chat")).toBeNull();
    expect(clientHeaders()).toEqual({});
    (globalThis as { window?: unknown }).window = { __NEFARITH_NATIVE__: { platform: "macos", version: "1" } };
    expect(viewTarget("settings.voice")).toEqual({ kind: "native", view: "settings.voice" });
    expect(viewTarget("guide")).toEqual({ kind: "native", view: "guide" });
    expect(clientHeaders()).toEqual({ "x-nef-client": "macos" });
    // A host that reports each Mac action's result says so: the hub waits for them.
    (globalThis as { window?: unknown }).window = { __NEFARITH_NATIVE__: { platform: "macos", version: "1", ax: true, results: true } };
    expect(clientHeaders()).toEqual({ "x-nef-client": "macos", "x-nef-ax": "1", "x-nef-results": "1" });
    expect(viewTarget("settings.voice; rm")).toBeNull();
    expect(viewTarget(42)).toBeNull();
  });

  // 5 Dec: with the window out of sight the Mac app says a reminder; the page never says it too.
  it("leaves a reminder to the Mac app while the stage can't be seen, or once the app has said it", () => {
    const event = { id: 7, firedAt: "2026-12-05T10:00:00.000Z" };
    (globalThis as { window?: unknown }).window = {};
    expect(hostSaysReminder(event)).toBe(false);
    (globalThis as { window?: unknown }).window = { __NEFARITH_NATIVE__: { platform: "macos", version: "1" } };
    expect(hostSaysReminder(event)).toBe(false);
    (globalThis as { window?: unknown }).window = { __NEFARITH_NATIVE__: { platform: "macos", version: "1", remindersOffStage: true } };
    expect(hostSaysReminder(event)).toBe(true);
    (globalThis as { window?: unknown }).window = {
      __NEFARITH_NATIVE__: { platform: "macos", version: "1", remindersOffStage: false, saidReminders: ["7@2026-12-05T10:00:00.000Z"] },
    };
    expect(hostSaysReminder(event)).toBe(true);
    // Snoozed and going off again: a new firing, the page's to say.
    expect(hostSaysReminder({ id: 7, firedAt: "2026-12-05T10:10:00.000Z" })).toBe(false);
  });

  it("never says an old re-sent reminder into a page nobody can see", () => {
    (globalThis as { window?: unknown }).window = { __NEFARITH_NATIVE__: { platform: "macos", version: "1", remindersOffStage: false } };
    const event = { id: 8, firedAt: "2026-12-05T10:00:00.000Z" };
    expect(pageStaysQuiet(event, false)).toBe(false);
    expect(pageStaysQuiet(event, true)).toBe(false);
    expect(pageStaysQuiet({ ...event, replay: true }, false)).toBe(false);
    expect(pageStaysQuiet({ ...event, replay: true }, true)).toBe(true);
    (globalThis as { window?: unknown }).window = { __NEFARITH_NATIVE__: { platform: "macos", version: "1", remindersOffStage: true } };
    expect(pageStaysQuiet(event, false)).toBe(true);
  });
});
