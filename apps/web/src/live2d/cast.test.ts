import { afterEach, describe, expect, it, vi } from "vitest";
import { live2dCast } from "./cast.ts";

const answer = (status: number, body = "", type = "application/json") => new Response(status === 204 ? null : body, { status, headers: { "content-type": type } });

describe("the cast check (a plain fetch, never the runtime's chunk)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("throws when the hub can't be reached or answers 5xx, so it's tried again", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    await expect(live2dCast()).rejects.toThrow(TypeError);
    vi.stubGlobal("fetch", vi.fn(async () => answer(502)));
    await expect(live2dCast()).rejects.toMatchObject({ status: 502 });
  });

  it("throws on a 401 instead of reading it as none built; that isn't tried again", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => answer(401, "{}")));
    await expect(live2dCast()).rejects.toMatchObject({ status: 401 });
  });

  it("reads a 404 or the app's HTML as none built, and the built cast when the Core is served", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => answer(404)));
    expect((await live2dCast()).size).toBe(0);
    vi.stubGlobal("fetch", vi.fn(async () => answer(200, "<!doctype html>", "text/html")));
    expect((await live2dCast()).size).toBe(0);
    const index = JSON.stringify({ agents: ["nef"], models: { nef: { url: "nef/model.json", rig: "haru" } } });
    vi.stubGlobal("fetch", vi.fn(async (url: string) => (url.endsWith("index.json") ? answer(200, index) : answer(200, "", "text/javascript"))));
    expect([...(await live2dCast())]).toEqual(["nef"]);
  });
});
