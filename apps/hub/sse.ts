import type { FastifyReply } from "fastify";

function writeSse(reply: FastifyReply, event: string, data: unknown) {
  if (reply.raw.writableEnded || reply.raw.destroyed) return;
  reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

/**
 * An event stream on `reply` that opens on the first event, so anything that
 * fails before then still gets Fastify's ordinary error response.
 */
export function lazySse(reply: FastifyReply) {
  let open = false;
  return {
    emit(event: string, data: unknown) {
      if (!open) {
        open = true;
        reply.hijack();
        reply.raw.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache, no-transform",
          connection: "keep-alive",
        });
      }
      writeSse(reply, event, data);
    },
    end() {
      if (open && !reply.raw.writableEnded) reply.raw.end();
    },
  };
}

/**
 * The page's push channel (GET /api/events): long-lived streams that open at
 * once, get `: ping` every `pingMs` so proxies and sleep don't drop them, and
 * receive every broadcast event.
 */
export function createEventStream(args: { pingMs?: number; onNativeGone?: () => void; now?: () => Date } = {}) {
  const clients = new Set<FastifyReply>();
  /** Streams opened by the Mac app (`x-nef-client: macos`, no Origin): the only ones sent Mac requests. */
  const native = new Set<FastifyReply>();
  /** Which linked device (devices.ts) opened each stream, so unlinking it can end them. */
  const deviceOf = new Map<FastifyReply, string>();
  /** When each linked device's last stream closed, for "has the phone left?" (notify/personal-phone.ts). */
  const left = new Map<string, number>();
  const nowMs = () => (args.now?.() ?? new Date()).getTime();
  let ping: NodeJS.Timeout | null = null;
  const stopPing = () => {
    if (ping && !clients.size) {
      clearInterval(ping);
      ping = null;
    }
  };
  return {
    /** Opens a stream on `reply` and sends `initial` first (missed events, re-sent). */
    connect(reply: FastifyReply, initial: [event: string, data: unknown][] = [], opts: { native?: boolean; deviceId?: string | null } = {}) {
      reply.hijack();
      reply.raw.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
      });
      reply.raw.write(": connected\n\n");
      clients.add(reply);
      if (opts.native) native.add(reply);
      if (opts.deviceId) deviceOf.set(reply, opts.deviceId);
      reply.raw.on("close", () => {
        clients.delete(reply);
        const wasNative = native.delete(reply);
        const device = deviceOf.get(reply);
        deviceOf.delete(reply);
        if (device && ![...deviceOf.values()].includes(device)) left.set(device, nowMs());
        stopPing();
        // The Mac app's last stream: it quit or lost the hub (camera mode ends, app.ts).
        if (wasNative && !native.size) args.onNativeGone?.();
      });
      for (const [event, data] of initial) writeSse(reply, event, data);
      if (!ping) {
        ping = setInterval(() => {
          for (const client of clients) if (!client.raw.writableEnded && !client.raw.destroyed) client.raw.write(": ping\n\n");
        }, args.pingMs ?? 25_000);
        ping.unref();
      }
    },
    broadcast(event: string, data: unknown) {
      for (const client of clients) writeSse(client, event, data);
    },
    /**
     * The same event, worded per stream: `data` gets the linked device that opened it, or null
     * for this machine (the Mac app, its stage, a browser here). Used where the answer differs,
     * like which device plays her voice (speaker.ts).
     */
    broadcastEach(event: string, data: (deviceId: string | null) => unknown) {
      for (const client of clients) writeSse(client, event, data(deviceOf.get(client) ?? null));
    },
    /** Has this linked device (or this machine, for null) a stream open? */
    hasStream(deviceId: string | null): boolean {
      for (const client of clients) {
        if (client.raw.writableEnded || client.raw.destroyed) continue;
        if ((deviceOf.get(client) ?? null) === deviceId) return true;
      }
      return false;
    },
    /** When this linked device's last stream closed (ms), or null when it has had none since the hub started. */
    leftAt: (deviceId: string): number | null => left.get(deviceId) ?? null,
    /** Only to the Mac app's streams (hub → Mac requests, mac-requests.ts). False when none is open. */
    sendNative(event: string, data: unknown): boolean {
      let sent = false;
      for (const client of native) {
        if (client.raw.writableEnded || client.raw.destroyed) continue;
        writeSse(client, event, data);
        sent = true;
      }
      return sent;
    },
    /** Ends every stream a device opened (it was unlinked). How many were ended. */
    closeDevice(deviceId: string): number {
      let closed = 0;
      for (const [client, id] of deviceOf) {
        if (id !== deviceId) continue;
        deviceOf.delete(client);
        clients.delete(client);
        native.delete(client);
        if (!client.raw.writableEnded) client.raw.end();
        closed += 1;
      }
      stopPing();
      return closed;
    },
    /** How many pages are listening. */
    size: () => clients.size,
    /** Ends every stream (the hub is closing). */
    close() {
      for (const client of clients) if (!client.raw.writableEnded) client.raw.end();
      clients.clear();
      native.clear();
      deviceOf.clear();
      stopPing();
    },
  };
}

export type EventStream = ReturnType<typeof createEventStream>;
