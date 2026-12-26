import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { afterEach } from "vitest";
import { loadAgents } from "../agents.ts";
import type { Translate } from "../anthropic.ts";
import { loadConfig } from "../config.ts";
import { openDb } from "../db.ts";
import type { EventStream } from "../sse.ts";
import { createSpeaker, MAC } from "../speaker.ts";
import type { LogUsage } from "../usage.ts";
import { createNotifyCenter } from "./center.ts";
import { createNtfy } from "./ntfy.ts";
import { personalNotifications } from "./personal.ts";
import type { NotifyDeps } from "./types.ts";

/** Test-only: the personal notices on a real database, with a clock, connectors, streams and ntfy made up here. */

export type Sent = { method: string; url: string; body: Record<string, unknown> | null };
type Watched = { ok: true; result: unknown } | { ok: false; down: boolean; error: string };

const OFF: Watched = { ok: false, down: false, error: "It's off." };
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const clean of cleanups.splice(0)) clean();
});

/** `at` is the owner's own clock in Kolkata ("2026-12-26T07:30"). */
export const ist = (at: string) => new Date(`${at}:00+05:30`);

export function personal(at: string) {
  const cfg = loadConfig();
  const dir = mkdtempSync(join(tmpdir(), "nef-notify-"));
  const dbCfg = { ...cfg, dataDir: dir, dbPath: join(dir, "test.sqlite") };
  let db = openDb(dbCfg);
  cleanups.push(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  let time = ist(at);
  let offline = false;
  const now = () => time;
  const timeZone = () => "Asia/Kolkata";
  const calls: Sent[] = [];
  const errors: unknown[] = [];
  const answers: Record<string, Watched | ((params: unknown) => Watched)> = {};
  const streams = new Set<string>();
  const left = new Map<string, number>();
  const usage: Parameters<LogUsage>[0][] = [];
  const words: { reply: (text: string) => string; asked: { system: string; text: string }[] } = { reply: () => `{"id":null}`, asked: [] };
  const broadcasts: [string, unknown][] = [];
  const atMac = { is: true };
  const events = {
    hasStream: (id: string | null) => streams.has(id ?? MAC),
    leftAt: (id: string) => left.get(id) ?? null,
    broadcast: (event: string, data: unknown) => void broadcasts.push([event, data]),
  } as unknown as EventStream;
  const agents = loadAgents(cfg.root);
  const app = Fastify();
  app.log.error = ((error: unknown) => void errors.push(error)) as typeof app.log.error;
  const ntfy = createNtfy({
    env: {},
    gapMs: 0,
    fetch: (async (url: string, init: RequestInit) => {
      if (offline) throw new TypeError("fetch failed");
      calls.push({ method: init.method!, url: String(url), body: init.body ? JSON.parse(String(init.body)) : null });
      return new Response("{}");
    }) as unknown as typeof fetch,
  });
  const talk: Translate = async ({ system, text }) => {
    words.asked.push({ system, text });
    return { text: words.reply(text), model: "claude-haiku-5-5", latencyMs: 5, inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 };
  };

  function build() {
    db.connectors.watch = async (id, action, params) => {
      const answer = answers[`${id}.${action}`] ?? answers[id] ?? OFF;
      return typeof answer === "function" ? answer(params) : answer;
    };
    const speaker = createSpeaker({ now: () => time.getTime(), linked: (id) => db.devices.linked(id), streaming: (id) => streams.has(id) });
    const center = createNotifyCenter({ store: db.notify, ntfy, now, timeZone });
    const deps: NotifyDeps = { app, db, center, events, speaker, atMac, agents, now, timeZone, words: talk, model: () => "claude-haiku-5-5", logUsage: (entry) => (usage.push(entry), entry as never) };
    return { center, speaker, ...personalNotifications(deps) };
  }
  let built = build();
  db.notify.patch({ on: true });

  return {
    get db() {
      return db;
    },
    get center() {
      return built.center;
    },
    get speaker() {
      return built.speaker;
    },
    get hooks() {
      return built.hooks;
    },
    calls,
    atMac,
    errors,
    answers,
    usage,
    words,
    broadcasts,
    go: (to: string) => (time = ist(to)),
    later: (seconds: number) => (time = new Date(time.getTime() + seconds * 1000)),
    now,
    offline: (value: boolean) => (offline = value),
    /** One round of a source, if the owner wants any of its kinds, as the hub's tick does. */
    async run(id: string) {
      if (id === "expire") return built.expire();
      const source = built.sources.find((one) => one.id === id)!;
      if (source.kinds.some(built.center.wants)) await source.run();
    },
    /** Lets a hook's own work finish. */
    settle: () => new Promise((resolve) => setTimeout(resolve, 5)),
    restart() {
      db.close();
      db = openDb(dbCfg);
      built = build();
    },
    open: (id: string = MAC) => void streams.add(id),
    close(id: string = MAC) {
      streams.delete(id);
      left.set(id, time.getTime());
    },
    phone(name = "iPhone") {
      const { device } = db.devices.create({ name, platform: "ios", now: time });
      return device;
    },
    chat(id: string, lines: [role: "user" | "assistant", text: string][], agent = "yuri") {
      const thread = db.getThread(id) ?? db.createThread(id, "Chat", time.toISOString(), agent);
      const ids: string[] = [];
      for (const [role, content] of lines) {
        const message = { id: `${id}-${db.listMessages(id).length + 1}`, thread_id: id, role, content, emotion: null, model: null, sentences: null, agent_id: role === "assistant" ? agent : null, created_at: time.toISOString() };
        db.addMessage(message);
        ids.push(message.id);
        time = new Date(time.getTime() + 1);
      }
      return { thread, ids };
    },
    /** What was pushed (not cancels): the words, in order. */
    said: () => calls.filter((call) => call.method === "POST").map((call) => String(call.body!.message)),
    cancels: () => calls.filter((call) => call.method === "DELETE").map((call) => call.url.split("/").at(-1)),
  };
}

export const ok = (result: unknown): Watched => ({ ok: true, result });
export const silent: Watched = { ok: false, down: true, error: "It didn't answer in time." };
export const agenda = (...events: Record<string, unknown>[]) => ok({ count: events.length, events });
/** An event on the owner's clock. */
export const event = (title: string, start: string, end: string, more: Record<string, unknown> = {}) => ({ id: title, title, start: `${start}:00+05:30`, end: `${end}:00+05:30`, ...more });
