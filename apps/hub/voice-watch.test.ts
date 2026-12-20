import assert from "node:assert/strict";
import Fastify from "fastify";
import { describe, it } from "vitest";
import { createVoiceStatus, registerVoiceWatchRoutes, type VoiceState } from "./voice-watch.ts";

const ja = { engine: "irodori" as const, mode: "caption" as const, caption: "温かい声。" };
const designs = () => [{ key: "yuri", description: "bright", pitchHz: 280, ja }];

function fakeFetch(answer: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fn = (async (url: string | URL, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    return answer(String(url), init);
  }) as typeof fetch;
  return { fn, calls };
}

describe("voice status for the stage", () => {
  it("says down only after misses in a row, and up when it answers again; never on the first reading", async () => {
    let up = true;
    const seen: VoiceState[] = [];
    const { fn } = fakeFetch(() => {
      if (!up) throw new Error("ECONNREFUSED");
      return new Response("{}", { status: 200 });
    });
    const status = createVoiceStatus({ baseUrl: () => "http://127.0.0.1:8792", local: () => true, onChange: (s) => seen.push(s), fetch: fn });
    await status.tick();
    assert.equal(status.view()?.state, "up");
    assert.equal(seen.length, 0);
    up = false;
    await status.tick();
    assert.equal(seen.length, 0, "one miss is not an outage");
    await status.tick();
    assert.deepEqual(seen.map((s) => s.state), ["down"]);
    await status.tick();
    assert.equal(seen.length, 1);
    up = true;
    await status.tick();
    assert.deepEqual(seen.map((s) => s.state), ["down", "up"]);
  });

  it("a hub that never had voices stays quiet, and a cloud voice isn't watched", async () => {
    const seen: VoiceState[] = [];
    const { fn, calls } = fakeFetch(() => {
      throw new Error("ECONNREFUSED");
    });
    const status = createVoiceStatus({ baseUrl: () => "http://x", local: () => true, onChange: (s) => seen.push(s), fetch: fn });
    for (let i = 0; i < 4; i++) await status.tick();
    assert.equal(seen.length, 0);
    assert.equal(status.view(), null);
    const cloud = createVoiceStatus({ baseUrl: () => "http://x", local: () => false, onChange: (s) => seen.push(s), fetch: fn });
    const before = calls.length;
    await cloud.tick();
    assert.equal(calls.length, before);
  });

  it("switched to a cloud voice, takes back a down it had said, once, and forgets", async () => {
    let local = true;
    let up = true;
    const seen: VoiceState[] = [];
    const { fn } = fakeFetch(() => {
      if (!up) throw new Error("ECONNREFUSED");
      return new Response("{}", { status: 200 });
    });
    const status = createVoiceStatus({ baseUrl: () => "http://x", local: () => local, onChange: (s) => seen.push(s), fetch: fn, downAfter: 1 });
    await status.tick();
    up = false;
    await status.tick();
    assert.deepEqual(seen.map((s) => s.state), ["down"]);
    local = false;
    await status.tick();
    await status.tick();
    assert.deepEqual(seen.map((s) => s.state), ["down", "up"]);
    assert.equal(status.view(), null);
  });
});

describe("voice check routes", () => {
  it("relays a check with her design and the voice token, and refuses unknown companions", async () => {
    const { fn, calls } = fakeFetch(() => Response.json({ agent: "yuri", lang: "en", off: 1, of: 4, lines: [] }));
    const app = Fastify();
    registerVoiceWatchRoutes(app, { baseUrl: () => "http://127.0.0.1:8792/", designs, fetch: fn });
    const res = await app.inject({ method: "POST", url: "/api/voice/check", payload: { agent: "yuri", lang: "en" } });
    assert.equal(res.statusCode, 200);
    assert.equal(res.json().off, 1);
    assert.equal(calls[0].url, "http://127.0.0.1:8792/v1/voice/check?lang=en");
    assert.deepEqual(JSON.parse(String(calls[0].init?.body)), { design: designs()[0], lines: 4 });
    const unknown = await app.inject({ method: "POST", url: "/api/voice/recalibrate", payload: { agent: "nobody", lang: "en" } });
    assert.equal(unknown.statusCode, 404);
    const bad = await app.inject({ method: "POST", url: "/api/voice/check", payload: { agent: "yuri", lang: "fr" } });
    assert.equal(bad.statusCode, 400);
    await app.close();
  });

  it("runs one check or recalibration at a time", async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const { fn } = fakeFetch(async () => {
      await held;
      return Response.json({ off: 0, of: 4, lines: [] });
    });
    const app = Fastify();
    registerVoiceWatchRoutes(app, { baseUrl: () => "http://x", designs, fetch: fn });
    const first = app.inject({ method: "POST", url: "/api/voice/check", payload: { agent: "yuri", lang: "en" } });
    await new Promise((resolve) => setTimeout(resolve, 20));
    const second = await app.inject({ method: "POST", url: "/api/voice/recalibrate", payload: { agent: "yuri", lang: "en" } });
    assert.equal(second.statusCode, 409);
    release();
    assert.equal((await first).statusCode, 200);
    const third = await app.inject({ method: "POST", url: "/api/voice/check", payload: { agent: "yuri", lang: "en" } });
    assert.equal(third.statusCode, 200);
    await app.close();
  });

  it("reports drift as unavailable when the voice server is down, and passes its errors on", async () => {
    const down = fakeFetch(() => {
      throw new Error("ECONNREFUSED");
    });
    const app = Fastify();
    registerVoiceWatchRoutes(app, { baseUrl: () => "http://x", designs, fetch: down.fn });
    assert.deepEqual((await app.inject({ url: "/api/voice/drift" })).json(), { available: false, window: 0, voices: [] });
    const res = await app.inject({ method: "POST", url: "/api/voice/check", payload: { agent: "yuri", lang: "ja" } });
    assert.equal(res.statusCode, 503);
    await app.close();

    const up = fakeFetch((url) =>
      url.endsWith("/drift")
        ? Response.json({ window: 20, voices: [{ agent: "yuri", lang: "en", off: 3, of: 20 }] })
        : Response.json({ error: "Her baseline couldn't be measured." }, { status: 503 }),
    );
    const app2 = Fastify();
    registerVoiceWatchRoutes(app2, { baseUrl: () => "http://x", designs, fetch: up.fn });
    const drift = (await app2.inject({ url: "/api/voice/drift" })).json();
    assert.equal(drift.available, true);
    assert.equal(drift.voices[0].off, 3);
    const failed = await app2.inject({ method: "POST", url: "/api/voice/recalibrate", payload: { agent: "yuri", lang: "en" } });
    assert.equal(failed.statusCode, 503);
    assert.match(failed.json().error, /baseline/);
    await app2.close();
  });
});
