import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadCast, resetCastForTests } from "./live2d/renderMode.ts";
import { bootThread, isRetryable, isUnreachable, keepTrying } from "./retry.ts";

describe("keepTrying (the hub down as the page opens)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("tries again with backoff until the hub answers, then stops", async () => {
    let up = false;
    let calls = 0;
    const failures: number[] = [];
    keepTrying(
      async () => {
        calls += 1;
        if (!up) throw new TypeError("Failed to fetch");
      },
      { onFail: (_error, n) => failures.push(n), delay: (n) => n * 1000 },
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toBe(2);
    await vi.advanceTimersByTimeAsync(1999);
    expect(calls).toBe(2);
    up = true;
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toBe(3);
    expect(failures).toEqual([1, 2]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toBe(3);
  });

  it("stops trying once stopped (the page unmounted)", async () => {
    let calls = 0;
    const stop = keepTrying(async () => {
      calls += 1;
      throw new TypeError("Failed to fetch");
    });
    await vi.advanceTimersByTimeAsync(0);
    stop();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(calls).toBe(1);
  });

  it("stops at the hub's own answer (a 4xx: not linked, not allowed)", async () => {
    let calls = 0;
    const seen: [number, boolean][] = [];
    keepTrying(
      async () => {
        calls += 1;
        throw Object.assign(new Error("This device isn't linked to the hub."), { status: 401, reason: "unpaired" });
      },
      { onFail: (_error, n, final) => seen.push([n, final]) },
    );
    await vi.advanceTimersByTimeAsync(120_000);
    expect(calls).toBe(1);
    expect(seen).toEqual([[1, true]]);
  });

  it("keeps trying on a 5xx", async () => {
    let calls = 0;
    keepTrying(
      async () => {
        calls += 1;
        if (calls < 3) throw Object.assign(new Error("Request failed (502)"), { status: 502 });
      },
      { delay: () => 1000 },
    );
    await vi.advanceTimersByTimeAsync(5000);
    expect(calls).toBe(3);
  });

  it("tells an unanswered request from an error the hub sent", () => {
    expect(isRetryable(new TypeError("Failed to fetch"))).toBe(true);
    expect(isRetryable(Object.assign(new Error("x"), { status: 503 }))).toBe(true);
    expect(isRetryable(Object.assign(new Error("x"), { status: 403 }))).toBe(false);
    expect(isRetryable(new Error("no status"))).toBe(false);
    expect(isUnreachable(new TypeError("Failed to fetch"))).toBe(true);
    expect(isUnreachable(new Error("Request failed (500)"))).toBe(false);
  });
});

describe("the cast check", () => {
  afterEach(() => resetCastForTests());

  it("isn't kept when it fails, so the stage can mount once the hub is back", async () => {
    let up = false;
    let probes = 0;
    const probe = async () => {
      probes += 1;
      if (!up) throw new TypeError("Failed to fetch");
      return new Set(["nef"]);
    };
    await expect(loadCast(probe)).rejects.toThrow("Failed to fetch");
    up = true;
    expect([...(await loadCast(probe))]).toEqual(["nef"]);
    // An answer is kept for the page.
    expect([...(await loadCast(probe))]).toEqual(["nef"]);
    expect(probes).toBe(2);
  });

  it("keeps \"none built\" as an answer", async () => {
    let probes = 0;
    const probe = async () => {
      probes += 1;
      return new Set<string>();
    };
    expect((await loadCast(probe)).size).toBe(0);
    expect((await loadCast(probe)).size).toBe(0);
    expect(probes).toBe(1);
  });
});

describe("which chat opens once loading ends", () => {
  const list = [{ id: "a" }, { id: "b" }];

  it("opens the saved chat, or the newest when it's gone", () => {
    expect(bootThread(list, "b", "b")).toEqual({ keep: false, id: "b" });
    expect(bootThread(list, "gone", "gone")).toEqual({ keep: false, id: "a" });
    expect(bootThread(list, null, null)).toEqual({ keep: false, id: "a" });
    expect(bootThread([], null, null)).toEqual({ keep: false, id: null });
  });

  it("keeps a chat picked while it loaded (from the list, or a reminder's new chat)", () => {
    expect(bootThread(list, "a", "b")).toEqual({ keep: true });
    expect(bootThread(list, "a", "reminders-new")).toEqual({ keep: true });
  });
});
