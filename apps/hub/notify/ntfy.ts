import { FULL_NAMES } from "../cast-names.ts";
import type { AgentId } from "../agents.ts";
import type { Open } from "./types.ts";

/**
 * Delivery through ntfy (docs/apps/NOTIFICATIONS.md): the owner's iPhone has the ntfy app subscribed
 * to a topic only this hub knows. ntfy's iPhone app opens any link on a tap, shows priority 2 without a
 * sound, and doesn't replace or remove a message already shown, so every message must read on its own.
 * A scheduled message not yet delivered can be replaced or cancelled by its sequence id.
 *
 * The server comes only from the hub's environment: a linked phone can't point the owner's words elsewhere.
 */
export const MAX_AHEAD_MS = 3 * 86_400_000 - 60_000;
export const MIN_AHEAD_MS = 10_000;

export type Push = { agent: AgentId; text: string; open?: Open; ring: boolean };

export function linkFor(open: Open | undefined): string {
  if (!open) return "nefarith://stage";
  if (typeof open === "string") return `nefarith://${open}`;
  if ("thread" in open) return `nefarith://thread/${encodeURIComponent(open.thread)}`;
  return `nefarith://connector/${encodeURIComponent(open.connector)}`;
}

export function createNtfy(args: { env?: NodeJS.ProcessEnv; fetch?: typeof fetch; timeoutMs?: number } = {}) {
  const env = args.env ?? process.env;
  const server = (env.NEF_NTFY_URL?.trim() || "https://ntfy.sh").replace(/\/+$/, "");
  const token = env.NEF_NTFY_TOKEN?.trim();
  const call = async (path: string, init: RequestInit) => {
    const response = await (args.fetch ?? fetch)(`${server}${path}`, {
      ...init,
      redirect: "error",
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      signal: AbortSignal.timeout(args.timeoutMs ?? 10_000),
    });
    await response.body?.cancel();
    if (response.ok) return;
    if (response.status === 429) throw new Error("ntfy's daily limit is used up. It starts again tomorrow.");
    if (response.status === 401 || response.status === 403) throw new Error("ntfy refused the message. Check its access token.");
    throw new Error(`ntfy answered ${response.status}.`);
  };
  return {
    server,
    /** Sends now, or at `at` (10 seconds to 3 days ahead) under `id`, replacing what waits there. */
    async send(topic: string, push: Push, later?: { id: string; at: Date }): Promise<void> {
      await call("/", {
        method: "POST",
        body: JSON.stringify({
          topic,
          title: FULL_NAMES[push.agent],
          message: push.text,
          // 4 is time sensitive in the iPhone app; 2 has no sound and doesn't light the screen.
          priority: push.ring ? 4 : 2,
          click: linkFor(push.open),
          ...(later ? { sequence_id: later.id, delay: String(Math.ceil(later.at.getTime() / 1000)) } : {}),
        }),
      });
    },
    async cancel(topic: string, id: string): Promise<void> {
      await call(`/${topic}/${encodeURIComponent(id)}`, { method: "DELETE" });
    },
  };
}
export type Ntfy = ReturnType<typeof createNtfy>;
