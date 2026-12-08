import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { DeviceStore } from "./devices.ts";
import { createSpeaker, MAC, type SavedSpeaker, type Speaker, type SpeakerId } from "./speaker.ts";
import type { EventStream } from "./sse.ts";

/** Requests that mean the owner is using this device: a typed or spoken turn. Pressing talk posts /api/speaker. */
const SPEAKER_KEY = "speaker";

const CLAIMING_ROUTES = new Set(["POST /api/threads/:id/messages", "POST /api/threads/:id/listen"]);

const alertsBody = z
  .object({
    reminders: z.array(z.object({ id: z.number().int().positive(), dueAt: z.string().min(1).max(40), ring: z.boolean().optional() }).strict()).max(500),
  })
  .strict();

/**
 * Does stopping her voice for this reason cancel a change she read back? Only a cut-off does.
 * Answering ("reply"), hearing it again ("replay") and her voice moving to another device
 * ("moved": the owner is still there and may say yes from that one) keep it waiting.
 */
export function stopCancelsReadBack(reason: string | undefined): boolean {
  return reason !== "reply" && reason !== "replay" && reason !== "moved";
}

export type SpeakerView = {
  /** This device plays her voice (and says reminders). */
  here: boolean;
  /** Goes up with every claim: a device ignores events older than its own claim. */
  seq: number;
  /** Who: its kind and name. Its id only goes to that device itself. */
  speaker: { id?: SpeakerId; kind: "mac" | "ios" | "web"; name: string };
};

/**
 * One speaker at a time (speaker.ts): who the owner used last, told to every open app as a
 * `speaker` event `{here, speaker}` worded for each stream, on connect and whenever it changes.
 *
 * - A turn (`POST /api/threads/:id/messages` or `/listen`) the hub accepts (it answers 2xx) claims
 *   the speaker for whoever sent it; a refused one (busy, no such chat) doesn't.
 * - `POST /api/speaker`: pressing talk claims it before anything is said, so the other device
 *   goes quiet at once. `GET /api/speaker` reads it.
 * - `PUT /api/speaker/alerts` `{reminders: [{id, dueAt, ring}]}`: a linked phone's own scheduled
 *   notifications, so a reminder that goes off while the phone is the speaker but in the
 *   background isn't also said on the Mac. Only ones with `ring` count.
 */
export function registerSpeakerRoutes(
  app: FastifyInstance,
  deps: { devices: DeviceStore; events: Pick<EventStream, "broadcastEach" | "hasStream">; now?: () => Date; speaker?: Speaker },
) {
  const { devices, events } = deps;
  const now = deps.now ?? (() => new Date());
  const linked = (id: SpeakerId) => {
    const device = devices.get(id);
    return Boolean(device && !device.revoked_at);
  };
  const speaker =
    deps.speaker ??
    createSpeaker({
      now: () => now().getTime(),
      linked,
      streaming: (id) => events.hasStream(id === MAC ? null : id),
      store: {
        load: () => {
          const saved = devices.meta(SPEAKER_KEY);
          return saved ? (JSON.parse(saved) as SavedSpeaker) : null;
        },
        save: (state) => devices.setMeta(SPEAKER_KEY, JSON.stringify(state)),
      },
    });
  const who = (request: FastifyRequest): SpeakerId => request.device?.id ?? MAC;

  const view = (deviceId: string | null): SpeakerView => {
    const id = speaker.current();
    const device = id === MAC ? undefined : devices.get(id);
    const here = id === (deviceId ?? MAC);
    const named = device ? { kind: device.platform, name: device.name } : { kind: "mac" as const, name: devices.hub().name };
    return { here, seq: speaker.seq(), speaker: here ? { id, ...named } : named };
  };
  const announce = () => events.broadcastEach("speaker", view);

  const claim = (id: SpeakerId) => {
    if (speaker.claim(id)) announce();
  };

  // Claimed when the turn is accepted: the moment its 2xx goes out (a turn streams, so this is
  // its start, not its end). A refused turn (busy, bad audio, no such chat) claims nothing.
  app.addHook("onRequest", async (request, reply) => {
    if (!CLAIMING_ROUTES.has(`${request.method} ${request.routeOptions.url}`)) return;
    const raw = reply.raw;
    const writeHead = raw.writeHead;
    let claimed = false;
    raw.writeHead = function (this: typeof raw, ...args: Parameters<typeof raw.writeHead>) {
      if (!claimed && args[0] >= 200 && args[0] < 300) {
        claimed = true;
        claim(who(request));
      }
      return writeHead.apply(this, args);
    } as typeof raw.writeHead;
  });

  app.get("/api/speaker", async (request) => view(request.device?.id ?? null));

  app.post("/api/speaker", async (request) => {
    claim(who(request));
    // The reply carries the claim's seq: events older than it are stale for this device.
    return view(request.device?.id ?? null);
  });

  app.put("/api/speaker/alerts", async (request, reply) => {
    if (!request.device) return reply.code(400).send({ error: "Only a linked device sends its own alerts", reason: "not-device" });
    const parsed = alertsBody.safeParse(request.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "reminders must be a list of {id, dueAt}", reason: "invalid" });
    speaker.reportAlerts(request.device.id, parsed.data.reminders);
    return { ok: true, count: parsed.data.reminders.length };
  });

  return {
    speaker,
    view,
    /** A device was unlinked: if it was the speaker, the Mac is now. */
    removed(id: string) {
      if (speaker.forget(id)) announce();
    },
    /** Does this stream (device id, or null for this machine) say this reminder out loud? */
    saysReminder(reminder: { id: number; dueAt: string }, deviceId: string | null): boolean {
      return speaker.sayerFor(reminder) === (deviceId ?? MAC);
    },
  };
}
