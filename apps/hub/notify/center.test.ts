import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { createNotifyCenter } from "./center.ts";
import { createNtfy } from "./ntfy.ts";
import { isQuiet, quietEnds } from "./quiet.ts";
import { createNotifyStore } from "./store.ts";

function setup(at = "2026-12-26T12:00:00Z") {
  let time = new Date(at);
  let down = false;
  let slow = 0;
  const calls: { method: string; url: string; body: Record<string, unknown> | null }[] = [];
  const store = createNotifyStore(new DatabaseSync(":memory:"));
  const ntfy = createNtfy({
    env: {},
    gapMs: 0,
    fetch: (async (url: string, init: RequestInit) => {
      if (down) throw new TypeError("fetch failed");
      if (slow) await new Promise((done) => setTimeout(done, slow));
      if (String(url).endsWith("/v1/health")) return new Response("{}");
      calls.push({ method: init.method!, url: String(url), body: init.body ? JSON.parse(String(init.body)) : null });
      return new Response("{}");
    }) as unknown as typeof fetch,
  });
  const center = createNotifyCenter({ store, ntfy, now: () => time, timeZone: () => "UTC" });
  store.patch({ on: true });
  return { center, store, calls, go: (iso: string) => (time = new Date(iso)), offline: (value: boolean) => (down = value), slowly: (ms: number) => (slow = ms), said: () => calls.filter((call) => call.method === "POST").map((call) => String(call.body!.message)) };
}
const down = { kind: "service", key: "service:jellyfin", agent: "amethyst", text: "Jellyfin's down." } as const;
const up = { kind: "service", agent: "amethyst", text: "Jellyfin's back.", quietly: true } as const;

describe("notification center", () => {
  it("sends nothing until it's on, then once per key", async () => {
    const t = setup();
    t.store.patch({ on: false });
    await t.center.post(down);
    expect(t.calls).toHaveLength(0);
    t.store.patch({ on: true });
    await t.center.post(down);
    await t.center.post(down);
    expect(t.calls).toHaveLength(1);
    expect(t.calls[0]!.body).toMatchObject({ title: "Amethyst", message: "Jellyfin's down.", priority: 4, click: "nefarith://stage" });
    expect(t.calls[0]!.body!.topic).toMatch(/^nefarith-[0-9a-f]{32}$/);
  });

  it("says it's back without a sound, and can tell the next outage", async () => {
    const t = setup();
    await t.center.post(down);
    await t.center.settle(down.key, up);
    await t.center.post(down);
    expect(t.calls.map((call) => call.body!.priority)).toEqual([4, 2, 4]);
  });

  it("holds through quiet hours, drops what fixed itself, and sends the rest as one", async () => {
    const t = setup("2026-12-26T23:30:00Z");
    t.store.patch({ quiet: { on: true } });
    await t.center.post(down);
    await t.center.post({ ...down, key: "service:plex", text: "Plex is down." });
    await t.center.post({ ...down, key: "service:nas", text: "The NAS is down." });
    await t.center.settle(down.key, up);
    await t.center.flush();
    expect(t.calls).toHaveLength(0);
    t.go("2026-12-27T07:00:00Z");
    await t.center.flush();
    await t.center.flush();
    expect(t.calls).toHaveLength(1);
    expect(t.calls[0]!.body!.message).toBe("Amethyst: Plex is down.\nAmethyst: The NAS is down.");
  });

  it("lets reminders ring in quiet hours unless told not to", async () => {
    const t = setup("2026-12-26T23:30:00Z");
    t.store.patch({ quiet: { on: true } });
    await t.center.post({ kind: "reminder", key: "r1", agent: "nef", text: "Pills." });
    expect(t.calls).toHaveLength(1);
    t.store.patch({ quiet: { reminders: false } });
    await t.center.post({ kind: "reminder", key: "r2", agent: "nef", text: "Door." });
    expect(t.calls).toHaveLength(1);
  });

  it("keeps a failed one and tries again", async () => {
    const t = setup();
    t.offline(true);
    await t.center.post(down);
    expect(t.center.view().lastError).toBe("Couldn't reach ntfy.");
    t.offline(false);
    await t.center.flush();
    expect(t.said()).toHaveLength(1);
    expect(t.center.view().lastError).toBeNull();
  });

  it("schedules ahead once, moves out of quiet hours and takes it back", async () => {
    const t = setup();
    t.store.patch({ quiet: { on: true } });
    const notice = { kind: "mac", agent: "nef", text: "Your Mac hasn't answered." } as const;
    expect(await t.center.schedule("mac", new Date("2026-12-27T01:00:00Z"), notice)).toBe(true);
    await t.center.schedule("mac", new Date("2026-12-27T01:00:00Z"), notice);
    expect(t.calls).toHaveLength(1);
    expect(t.calls[0]!.body).toMatchObject({ sequence_id: "mac", delay: String(Date.parse("2026-12-27T07:00:00Z") / 1000) });
    expect(await t.center.unschedule("mac")).toBe(true);
    expect(t.calls[1]).toMatchObject({ method: "DELETE" });
    expect(t.calls[1]!.url).toMatch(/\/mac$/);
  });

  it("puts summary kinds aside until the summary takes them", async () => {
    const t = setup();
    await t.center.post({ kind: "lifeos", key: "l1", agent: "sonora", text: "The event ends tonight." });
    expect(t.calls).toHaveLength(0);
    expect(t.center.takeSummary().map((row) => row.text)).toEqual(["The event ends tonight."]);
    // Not told yet: a summary that never went out leaves it for the next one.
    expect(t.center.takeSummary()).toHaveLength(1);
    await t.center.post({ kind: "summary", key: "summary:1", agent: "nef", text: "The event ends tonight." });
    expect(t.center.takeSummary()).toHaveLength(0);
  });
});

describe("what waits at ntfy", () => {
  const notice = { kind: "reminder", agent: "nef", text: "Call mum." } as const;
  const at = new Date("2026-12-26T18:00:00Z");

  it("leaves nothing old behind when it's moved out of reach or to a kind that isn't pushed", async () => {
    const t = setup();
    await t.center.schedule("r", at, notice);
    expect(await t.center.schedule("r", new Date("2027-02-01T18:00:00Z"), notice)).toBe(false);
    expect(t.calls.map((call) => call.method)).toEqual(["POST", "DELETE"]);
    await t.center.schedule("r", at, notice);
    t.store.patch({ kinds: { reminder: "summary" } });
    expect(await t.center.schedule("r", at, notice)).toBe(false);
    expect(t.calls.at(-1)!.method).toBe("DELETE");
    expect(t.center.scheduledIds("")).toEqual([]);
  });

  it("isn't taken back in the last seconds before it's sent", async () => {
    const t = setup();
    await t.center.schedule("r", at, notice);
    t.go("2026-12-26T17:59:55Z");
    expect(await t.center.schedule("r", at, notice)).toBe(true);
    expect(t.calls).toHaveLength(1);
  });

  it("is taken back when everything goes off, or from an old topic, and tried again when ntfy is away", async () => {
    const t = setup();
    await t.center.schedule("r", at, notice);
    const old = t.store.config().topic;
    t.offline(true);
    await t.center.renewTopic();
    expect(t.center.scheduledAt("r")).toEqual(at);
    t.offline(false);
    await t.center.sweep();
    expect(t.calls.at(-1)).toMatchObject({ method: "DELETE", url: `https://ntfy.sh/${old}/r` });
    await t.center.schedule("r", at, notice);
    await t.center.sweep();
    expect(t.calls).toHaveLength(3);
    t.store.patch({ on: false });
    await t.center.sweep();
    expect(t.calls).toHaveLength(4);
  });

  it("lets the summary itself through when it's set to come in the summary", async () => {
    const t = setup();
    t.store.patch({ kinds: { summary: "summary" } });
    await t.center.post({ kind: "summary", key: "s", agent: "nef", text: "Two things today." });
    expect(t.calls[0]!.body!.priority).toBe(2);
  });
});

describe("what waited", () => {
  it("isn't said once it's over: the homelab is looked at again first", async () => {
    const t = setup();
    t.center.looks();
    t.offline(true);
    await t.center.post(down);
    t.offline(false);
    t.go("2026-12-26T12:04:00Z");
    // ntfy answers again, but nobody has looked since.
    t.center.looked(new Date("2026-12-26T12:03:30Z"));
    await t.center.flush();
    expect(t.said()).toEqual([]);
    await t.center.settle(down.key, up);
    t.center.looked(new Date("2026-12-26T12:04:30Z"));
    t.go("2026-12-26T12:04:40Z");
    await t.center.flush();
    expect(t.said()).toEqual([]);
  });

  it("is said after a fresh look that still finds it", async () => {
    const t = setup("2026-12-26T23:30:00Z");
    t.center.looks();
    t.store.patch({ quiet: { on: true } });
    await t.center.post(down);
    t.go("2026-12-27T09:00:00Z");
    await t.center.flush();
    expect(t.said()).toEqual([]);
    t.center.looked(new Date("2026-12-27T09:00:10Z"));
    t.go("2026-12-27T09:00:15Z");
    await t.center.flush();
    expect(t.said()).toEqual(["Jellyfin's down."]);
  });

  it("goes when its kind, or everything, is turned off", async () => {
    const t = setup("2026-12-26T23:30:00Z");
    t.store.patch({ quiet: { on: true } });
    await t.center.post(down);
    t.store.patch({ on: false });
    await t.center.sweep();
    t.store.patch({ on: true });
    t.go("2026-12-30T09:00:00Z");
    await t.center.flush();
    expect(t.said()).toEqual([]);
  });

  it("is retried for an hour from its first try, not from when it began", async () => {
    const t = setup("2026-12-26T23:30:00Z");
    t.store.patch({ quiet: { on: true } });
    await t.center.post(down);
    t.go("2026-12-27T07:00:00Z");
    t.offline(true);
    await t.center.flush();
    t.offline(false);
    t.go("2026-12-27T07:01:00Z");
    await t.center.flush();
    expect(t.said()).toEqual(["Jellyfin's down."]);
  });

  it("isn't sent twice when a tick lands while it's going out", async () => {
    const t = setup();
    t.slowly(30);
    await Promise.all([t.center.post(down), t.center.flush()]);
    await t.center.flush();
    expect(t.said()).toHaveLength(1);
  });
});

describe("a flapping service", () => {
  it("is told four times in six hours, then left alone, and leaves room for the rest", async () => {
    const t = setup();
    for (let round = 0; round < 60; round += 1) {
      t.go(new Date(Date.parse("2026-12-26T12:00:00Z") + round * 300_000).toISOString());
      await t.center.post(down);
      await t.center.settle(down.key, up);
    }
    expect(t.said()).toHaveLength(7);
    expect(t.said().at(-1)).toMatch(/keeps coming and going/);
    await t.center.post({ ...down, key: "service:nas", text: "The NAS is down." });
    expect(t.said().at(-1)).toBe("The NAS is down.");
  });

  it("stops ordinary alerts before the day's ntfy limit, but never the summary or the Mac's watch", async () => {
    const t = setup();
    for (let n = 0; n < 230; n += 1) await t.center.post({ kind: "device", key: `device:${n}`, agent: "nef", text: String(n) });
    expect(t.calls).toHaveLength(150);
    await t.center.post({ kind: "summary", key: "summary:1", agent: "nef", text: "Your day." });
    expect(await t.center.schedule("mac", new Date("2026-12-26T12:30:00Z"), { kind: "mac", agent: "nef", text: "Gone." })).toBe(true);
    expect(t.calls).toHaveLength(152);
  });
});

describe("changes to a scheduled one", () => {
  it("go one at a time with a gap, so ntfy.sh can't miss one", async () => {
    const at: { method: string; ms: number }[] = [];
    const ntfy = createNtfy({ env: {}, gapMs: 60, fetch: (async (_url: string, init: RequestInit) => (at.push({ method: init.method!, ms: performance.now() }), new Response("{}"))) as unknown as typeof fetch });
    const push = { agent: "nef", text: "x", ring: true } as const;
    const later = { id: "mac", at: new Date() };
    await Promise.all([ntfy.send("t", push, later), ntfy.send("t", push, later), ntfy.cancel("t", "mac"), ntfy.send("t", push)]);
    // The plain one doesn't wait for them.
    expect(at.slice(0, 2).map((call) => call.method)).toEqual(["POST", "POST"]);
    const mine = [at[0]!, at[2]!, at[3]!];
    expect(mine[2]!.method).toBe("DELETE");
    expect(mine[1]!.ms - mine[0]!.ms).toBeGreaterThan(50);
    expect(mine[2]!.ms - mine[1]!.ms).toBeGreaterThan(50);
  });

  it("can take back one whose answer was lost", async () => {
    const t = setup();
    t.offline(true);
    const notice = { kind: "mac", agent: "nef", text: "Your Mac hasn't answered." } as const;
    expect(await t.center.schedule("mac", new Date("2026-12-26T13:00:00Z"), notice)).toBe(false);
    expect(t.center.scheduledAt("mac")).toBeNull();
    t.offline(false);
    expect(await t.center.unschedule("mac")).toBe(true);
    expect(t.calls.map((call) => call.method)).toEqual(["DELETE"]);
  });
});

describe("quiet hours", () => {
  const quiet = { on: true, from: "23:00", to: "07:00", reminders: true };
  it("crosses midnight on the owner's clock", () => {
    expect(isQuiet(quiet, new Date("2026-12-26T17:29:00Z"), "Asia/Kolkata")).toBe(false);
    expect(isQuiet(quiet, new Date("2026-12-26T17:30:00Z"), "Asia/Kolkata")).toBe(true);
    expect(quietEnds(quiet, new Date("2026-12-26T17:30:00Z"), "Asia/Kolkata").toISOString()).toBe("2026-12-27T01:30:00.000Z");
  });
  it("is never quiet when both ends match", () => {
    expect(isQuiet({ ...quiet, to: "23:00" }, new Date("2026-12-26T23:30:00Z"), "UTC")).toBe(false);
  });
});
