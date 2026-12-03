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
export function createEventStream(args: { pingMs?: number } = {}) {
  const clients = new Set<FastifyReply>();
  let ping: NodeJS.Timeout | null = null;
  const stopPing = () => {
    if (ping && !clients.size) {
      clearInterval(ping);
      ping = null;
    }
  };
  return {
    /** Opens a stream on `reply` and sends `initial` first (missed events, re-sent). */
    connect(reply: FastifyReply, initial: [event: string, data: unknown][] = []) {
      reply.hijack();
      reply.raw.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
      });
      reply.raw.write(": connected\n\n");
      clients.add(reply);
      reply.raw.on("close", () => {
        clients.delete(reply);
        stopPing();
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
    /** How many pages are listening. */
    size: () => clients.size,
    /** Ends every stream (the hub is closing). */
    close() {
      for (const client of clients) if (!client.raw.writableEnded) client.raw.end();
      clients.clear();
      stopPing();
    },
  };
}

export type EventStream = ReturnType<typeof createEventStream>;
