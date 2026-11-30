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
