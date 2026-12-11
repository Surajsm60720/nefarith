import { randomUUID } from "node:crypto";
import { z } from "zod";

/**
 * Requests the hub sends the Mac app and waits on, for connectors whose data only the Mac can
 * reach (Apple Calendar through EventKit, the Mac's location through CoreLocation). Like mac-results.ts, each request has an id and a
 * deadline; unlike it, the hub starts the exchange outside a turn, so the request goes out on the
 * Mac app's own `/api/events` stream (event `mac_request`, never to a page) and the Mac POSTs its
 * answer to `/api/mac/replies`.
 *
 * `{id, family, op, params}` out; `{id, ok, data?, status?, error?}` back. A reply after the
 * deadline, or for an id nobody waits on, is dropped.
 */

/** The op families and their ops: the Mac's calendars, and where the Mac is (Weather). */
export const MAC_REQUEST_OPS = {
  calendar: ["status", "agenda", "search", "free", "get", "add", "edit", "delete"],
  location: ["current"],
  /** One picture when the owner asks (capture.ts): a frame of the screen, or one camera still. */
  capture: ["screen", "camera"],
  /** Text into fields the latest screen look listed, when the owner asks (form-fill.ts). */
  fields: ["fill"],
} as const;
export type MacRequestFamily = keyof typeof MAC_REQUEST_OPS;
export type MacRequestOp<F extends MacRequestFamily> = (typeof MAC_REQUEST_OPS)[F][number];

/** Why a request didn't work, as the Mac says it. */
export const MAC_REPLY_STATUSES = [
  /** The owner hasn't allowed access (Calendar or Location, in Privacy & Security). */
  "needs_access",
  /** Nothing by that id or name. */
  "not_found",
  /** More than one match: `error` says which, so she can ask. */
  "ambiguous",
  /** The params didn't make sense to the Mac. */
  "invalid",
  /** Turned off on the Mac itself (a capture with its switch off in the Mac app). */
  "off",
  "failed",
] as const;
export type MacReplyStatus = (typeof MAC_REPLY_STATUSES)[number];

export const macReplyBody = z
  .object({
    id: z.string().uuid(),
    ok: z.boolean(),
    data: z.unknown().optional(),
    status: z.enum(MAC_REPLY_STATUSES).optional(),
    error: z.string().max(400).optional(),
  })
  .strict();
export type MacReply = z.infer<typeof macReplyBody>;

/** A little under the gateway's 10 s, so the connector can say what happened. */
export const MAC_REQUEST_TIMEOUT_MS = 7_000;

/** The Mac didn't answer, or isn't there. `timedOut`: it was sent and no answer came, so it may have been done. */
export class MacUnavailable extends Error {
  readonly timedOut: boolean;
  constructor(message: string, timedOut = false) {
    super(message);
    this.name = "MacUnavailable";
    this.timedOut = timedOut;
  }
}

export type MacSend = (event: string, data: unknown) => boolean;

export function createMacRequests(timeoutMs = MAC_REQUEST_TIMEOUT_MS) {
  let send: MacSend | null = null;
  const waiting = new Map<string, (reply: MacReply) => void>();
  const connectListeners = new Set<() => void>();

  return {
    /** Where requests go: the hub's event stream, to the Mac app's connections only. */
    attach(next: MacSend | null): void {
      send = next;
    },
    /**
     * Sends one request and waits for its reply. Throws MacUnavailable when no Mac app is
     * listening or it doesn't answer by the deadline; a reply with `ok: false` comes back as is.
     */
    async ask<F extends MacRequestFamily>(family: F, op: MacRequestOp<F>, params: unknown, signal?: AbortSignal): Promise<MacReply> {
      if (signal?.aborted) throw new Error("It was stopped.");
      const id = randomUUID();
      const reply = new Promise<MacReply>((resolve, reject) => {
        const finish = () => {
          clearTimeout(timer);
          waiting.delete(id);
          signal?.removeEventListener("abort", stop);
        };
        const timer = setTimeout(() => {
          finish();
          reject(new MacUnavailable("The Mac app didn't answer in time.", true));
        }, timeoutMs);
        const stop = () => {
          finish();
          reject(new Error("It was stopped."));
        };
        signal?.addEventListener("abort", stop, { once: true });
        waiting.set(id, (value) => {
          finish();
          resolve(value);
        });
      });
      const sent = send?.("mac_request", { id, family, op, params }) ?? false;
      if (!sent) {
        waiting.get(id)?.({ id, ok: false, status: "failed", error: "" });
        await reply.catch(() => undefined);
        throw new MacUnavailable("This needs the Nefarith Mac app running, and it isn't connected.");
      }
      return reply;
    },
    /** The Mac's reply. False when nothing was waiting for that id. */
    report(reply: MacReply): boolean {
      const resolve = waiting.get(reply.id);
      if (!resolve) return false;
      resolve(reply);
      return true;
    },
    /**
     * A Mac app stream just opened (the app started or reconnected): what it can do may have
     * changed (its location access, say), so anything that remembered a failure can forget it.
     */
    connected(): void {
      for (const listener of connectListeners) {
        try {
          listener();
        } catch {
          // A listener's trouble isn't the stream's.
        }
      }
    },
    /** Called on every Mac app connect; returns a function that stops it. */
    onConnect(listener: () => void): () => void {
      connectListeners.add(listener);
      return () => connectListeners.delete(listener);
    },
    /** How many requests wait (tests). */
    pending: () => waiting.size,
  };
}

export type MacRequests = ReturnType<typeof createMacRequests>;

/** The hub's one channel: app.ts attaches the event stream and the reply route. */
export const macRequests = createMacRequests();
