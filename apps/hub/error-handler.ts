import { STATUS_CODES } from "node:http";
import type { FastifyError, FastifyInstance } from "fastify";

/** What a client hears when the hub itself fails: nothing about its insides (paths, SQL, stack). */
export const SERVER_ERROR = "Something went wrong in the hub. Details are in the hub log.";

/**
 * Errors a route throws (rather than answering with a code itself). A 5xx gets a plain line and the
 * details go to the hub log; a 4xx (a malformed body, too large, a wrong type) keeps Fastify's usual
 * answer, which says what was wrong with the request.
 */
export function registerErrorHandler(app: FastifyInstance, log: (line: string, error: unknown) => void = (line, error) => console.error(line, error)): void {
  app.setErrorHandler((error: FastifyError, request, reply) => {
    const code = typeof error.statusCode === "number" && error.statusCode >= 400 && error.statusCode < 600 ? error.statusCode : 500;
    if (code >= 500) {
      log(`[hub] ${request.method} ${request.routeOptions.url ?? request.url.split("?")[0]} failed:`, error);
      return reply.code(code).send({ error: SERVER_ERROR });
    }
    return reply.code(code).send({ statusCode: code, ...(error.code ? { code: error.code } : {}), error: STATUS_CODES[code] ?? "Error", message: error.message });
  });
}
