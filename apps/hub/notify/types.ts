import type { FastifyInstance } from "fastify";
import type { AgentId, AgentRecord } from "../agents.ts";
import type { Db } from "../db.ts";
import type { Translate } from "../anthropic.ts";
import type { EventStream } from "../sse.ts";
import type { Speaker } from "../speaker.ts";
import type { LogUsage } from "../usage.ts";
import type { NotifyCenter } from "./center.ts";

/** How a kind arrives: with a sound, without one, inside the morning summary, or not at all. */
export const LEVELS = ["ring", "silent", "summary", "off"] as const;
export type Level = (typeof LEVELS)[number];

/** Every kind of notification, in the order the phone lists them, and how each arrives until the owner says otherwise. */
export const KINDS = {
  service: "ring",
  monitor: "ring",
  alert: "ring",
  disk: "silent",
  mac: "ring",
  reminder: "ring",
  connector: "ring",
  approval: "ring",
  reply: "ring",
  device: "ring",
  summary: "silent",
  weather: "ring",
  episode: "silent",
  followup: "off",
  lifeos: "summary",
} as const satisfies Record<string, Level>;
export type Kind = keyof typeof KINDS;
export const KIND_IDS = Object.keys(KINDS) as Kind[];

/** Where a tap goes in the iPhone app (`nefarith://…`, apps/ios/src/links.ts). */
export type Open = "stage" | "reminders" | "notifications" | "connections" | { thread: string } | { connector: string };

export type Notice = {
  kind: Kind;
  /** One thing, told once: a second notice with the same key is ignored until `settle(key)`. */
  key: string;
  agent: AgentId;
  text: string;
  open?: Open;
  /** Lower the kind's own level for this one (a "back up" is silent). Never raises it. */
  quietly?: boolean;
};

/** One check the hub runs on a timer. `run` throws freely: a failure is logged and tried again next time. */
export type Source = { id: string; everyMs: number; kinds: readonly Kind[]; run: () => Promise<void> };

/** What sources and hooks work with. */
export type NotifyDeps = {
  app: FastifyInstance;
  db: Db;
  center: NotifyCenter;
  events: EventStream;
  speaker: Speaker;
  /** Whether the owner is at the Mac: its screen is on and unlocked, as the Mac app last said. */
  atMac: { is: boolean };
  agents: Map<AgentId, AgentRecord>;
  now: () => Date;
  timeZone: () => string;
  /** The short model call (the fast model); absent in most tests. */
  words?: Translate;
  model: () => string;
  /** The usage log, for a source that calls the model. */
  logUsage?: LogUsage;
};
