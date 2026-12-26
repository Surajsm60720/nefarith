import { request as httpRequest, type ClientRequest } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { loadAgents } from "../agents.ts";
import type { createAnthropic } from "../anthropic.ts";
import { createApp } from "../app.ts";
import { loadConfig } from "../config.ts";
import type { ConnectorAdapter } from "../connectors/types.ts";
import { openDb, type Db } from "../db.ts";
import type { ToolCall } from "../memory-tools.ts";
import { parseReply } from "../sentences.ts";
import { createSpeechCache } from "../speech-cache.ts";
import { createSwitchableVoice } from "../voice.ts";
import { createNtfy } from "./ntfy.ts";

/** The hooks in the real hub: a phone over HTTP that hangs up, a real read-back, a real pairing. */

const calendar: ConnectorAdapter = {
  manifest: {
    id: "testcal", name: "Test Calendar", blurb: "For tests.", kind: "builtin", version: 1, category: "calendar", icon: "calendar", docs: "testcal.md", auth: { kind: "none" }, secrets: [], config: [],
    actions: [{ id: "add", tier: "write", change: "add", description: "Adds.", input: z.object({ title: z.string(), when: z.string(), notes: z.string() }).strict(), summary: (params) => `Add “${(params as { title: string }).title}”, ${(params as { when: string }).when}.` }],
  },
  invoke: async () => ({ ok: true }),
};

describe("notifications in the hub", () => {
  const dir = mkdtempSync(join(tmpdir(), "nef-notify-app-"));
  const cfg = { ...loadConfig(), dataDir: dir, dbPath: join(dir, "test.sqlite"), live2dDir: join(dir, "live2d"), port: 8899 };
  let db: Db;
  let app: FastifyInstance;
  let port = 0;
  let shift = 0;
  let phone = { token: "", deviceId: "" };
  const pushed: Record<string, unknown>[] = [];
  /** What the model does next, and a gate it waits at once asked. */
  let step: { calls: ToolCall[]; words: string } = { calls: [], words: "mood calm 0.4\nHere it is." };
  let asked: () => void = () => {};
  let gate: Promise<void> = Promise.resolve();

  const chat: ReturnType<typeof createAnthropic> = {
    health: async () => ({ ok: true, detail: "scripted" }),
    async streamReply(args) {
      asked();
      await gate;
      if (step.calls.length) await args.onToolCalls!(step.calls, { hiddenWords: false });
      args.handlers.onText(step.words);
      const parsed = parseReply(step.words);
      args.handlers.onDone({ text: step.words, emotion: parsed.emotion, model: "claude-haiku-5-5", sentences: parsed.sentences, latencyMs: 1, ttftMs: 1, inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, thinking: "off" });
    },
  };
  const headers = () => ({ authorization: `Bearer ${phone.token}`, "x-forwarded-for": "100.70.1.2" });
  const send = (thread: string, content: string): ClientRequest => {
    const request = httpRequest({ host: "127.0.0.1", port, method: "POST", path: `/api/threads/${thread}/messages`, headers: { ...headers(), "content-type": "application/json" } }, (response) => response.resume());
    request.on("error", () => undefined);
    request.end(JSON.stringify({ content }));
    return request;
  };
  const until = async (check: () => boolean) => {
    for (let i = 0; i < 200 && !check(); i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    expect(check()).toBe(true);
  };
  const replies = (thread: string) => db.listMessages(thread).filter((message) => message.role === "assistant").length;
  const listening = async () => {
    const stream = httpRequest({ host: "127.0.0.1", port, path: "/api/events", headers: headers() });
    stream.on("error", () => undefined);
    await new Promise<void>((resolve) => stream.on("response", (response) => (response.resume(), resolve())).end());
    return stream;
  };

  beforeAll(async () => {
    db = openDb(cfg, { connectorAdapters: [calendar] });
    db.connectors.patch("testcal", { enabled: true, allowChanges: true }, { native: true });
    db.notify.patch({ on: true });
    app = await createApp({
      cfg, db, anthropic: chat, voice: createSwitchableVoice(cfg), speechCache: createSpeechCache(), agents: loadAgents(cfg.root), voiceStatusIntervalMs: 0, reminderIntervalMs: 50,
      now: () => new Date(Date.now() + shift),
      timeZone: "Asia/Kolkata",
      network: { tailscaleName: async () => null, interfaces: () => ({}), phonePort: 0, allowSource: () => true },
      notify: { tickMs: 40, ntfy: createNtfy({ env: {}, fetch: (async (_url: string, init: RequestInit) => (init.body && pushed.push(JSON.parse(String(init.body))), new Response("{}"))) as unknown as typeof fetch }) },
    });
    await app.listen({ port: 0, host: "127.0.0.1" });
    port = (app.server.address() as { port: number }).port;
  });
  afterAll(async () => {
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("says a new phone was linked", async () => {
    const { secret } = (await app.inject({ method: "POST", url: "/api/devices/pairing" })).json() as { secret: string };
    phone = (await app.inject({ method: "POST", url: "/api/pair", payload: { secret, name: "Test phone", platform: "ios" } })).json() as typeof phone;
    await until(() => pushed.length === 1);
    expect(pushed[0]).toMatchObject({ message: "A new iPhone can talk to me now: “Test phone”. If that wasn't you, unlink it in Settings.", click: "nefarith://notifications" });
  });

  it("finishes the turn after the phone hangs up, and says the answer is ready", async () => {
    pushed.length = 0;
    db.createThread("t1", "New chat", new Date().toISOString(), "nef");
    const stream = await listening();
    let open: () => void = () => {};
    gate = new Promise((resolve) => (open = resolve));
    const started = new Promise<void>((resolve) => (asked = resolve));
    const request = send("t1", "tell me a story");
    await started;
    request.destroy();
    stream.destroy();
    await new Promise((resolve) => setTimeout(resolve, 60));
    open();
    await until(() => replies("t1") === 1);
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(pushed).toHaveLength(0);
    shift += 21_000;
    await until(() => pushed.length === 1);
    expect(pushed[0]).toMatchObject({ message: "Your answer's ready. It's waiting in our chat.", click: "nefarith://thread/t1" });
  });

  it("says nothing while the phone is listening, then asks for the yes once it's gone", async () => {
    pushed.length = 0;
    gate = Promise.resolve();
    db.createThread("t2", "New chat", new Date().toISOString(), "nef");
    const stream = await listening();
    step = { calls: [{ id: "toolu_1", name: "connector_invoke", input: { connector: "testcal", action: "add", params: { title: "Dentist", when: "Tue 29 Dec 10:00", notes: "secret gate code" } } }], words: "mood calm 0.4\nShall I add it?" };
    send("t2", "add the dentist on tuesday at 10");
    await until(() => replies("t2") === 1);
    expect(db.connectors.pendingChanges()).toHaveLength(1);
    shift += 30_000;
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(pushed).toHaveLength(0);
    stream.destroy();
    await new Promise((resolve) => setTimeout(resolve, 100));
    shift += 21_000;
    await until(() => pushed.length === 1);
    expect(pushed[0]!.message).toBe("I need your yes first: Add “Dentist”, Tue 29 Dec 10:00, in Test Calendar. Tell me in the chat.");
    expect(pushed[0]!.click).toBe("nefarith://thread/t2");
    const key = db.notify.since("2000").find((row) => row.kind === "approval")!.key;
    step = { calls: [], words: "mood calm 0.4\nOkay, I won't." };
    send("t2", "no, don't");
    await until(() => db.notify.live(key) === null);
  });

  it("tells the phone about a reminder that just went off with nobody at the Mac", async () => {
    pushed.length = 0;
    db.reminders.add({ text: "check the oven", dueAt: new Date(Date.now() + shift - 1000).toISOString(), agentId: "yuri", now: new Date().toISOString() });
    await until(() => pushed.some((push) => push.message === "It's time: check the oven."));
  }, 10_000);
});
