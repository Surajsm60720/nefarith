import { FULL_NAMES } from "../cast-names.ts";
import type { AgentId } from "../agents.ts";
import type { Open } from "./types.ts";

/**
 * Delivery through ntfy (docs/apps/NOTIFICATIONS.md): the owner's iPhone has the ntfy app subscribed
 * to a topic only this hub knows. ntfy's iPhone app opens any link on a tap, shows priority 2 without a
 * sound, and doesn't replace or remove a message already shown, so every message must read on its own.
 * A scheduled message not yet delivered can be replaced or cancelled by its sequence id, but not at once:
 * ntfy.sh saves messages in batches, and a change right behind the message misses it, so both arrive
 * (seen 26 Dec 2026). Changes to one id go one at a time, GAP_MS apart.
 *
 * The server comes only from the hub's environment: a linked phone can't point the owner's words elsewhere.
 */
export const MAX_AHEAD_MS = 3 * 86_400_000 - 60_000;
export const MIN_AHEAD_MS = 10_000;
const GAP_MS = 5_000;

export type Push = { agent: AgentId; text: string; open?: Open; ring: boolean };

export function linkFor(open: Open | undefined): string {
  if (!open) return "nefarith://stage";
  if (typeof open === "string") return `nefarith://${open}`;
  if ("thread" in open) return `nefarith://thread/${encodeURIComponent(open.thread)}`;
  return `nefarith://connector/${encodeURIComponent(open.connector)}`;
}

export function createNtfy(args: { env?: NodeJS.ProcessEnv; fetch?: typeof fetch; timeoutMs?: number; gapMs?: number } = {}) {
  const env = args.env ?? process.env;
  const server = (env.NEF_NTFY_URL?.trim() || "https://ntfy.sh").replace(/\/+$/, "");
  const token = env.NEF_NTFY_TOKEN?.trim();
  let counted = () => {};
  const call = async (path: string, init: RequestInit) => {
    // Each one counts toward ntfy's daily limit, cancels too.
    counted();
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
  const gapMs = args.gapMs ?? GAP_MS;
  let hurry = () => {};
  const hurried = new Promise<void>((done) => (hurry = done));
  /** The last change to each scheduled id: the next one waits for it, then for the gap. */
  const last = new Map<string, Promise<void>>();
  const inTurn = (topic: string, id: string, work: () => Promise<void>): Promise<void> => {
    const key = `${topic}/${id}`;
    const mine = (last.get(key) ?? Promise.resolve()).then(work);
    const settled = mine
      .catch(() => {})
      .then(() => (gapMs ? Promise.race([new Promise<void>((done) => setTimeout(done, gapMs).unref()), hurried]) : undefined))
      .then(() => void (last.get(key) === settled && last.delete(key)));
    last.set(key, settled);
    return mine;
  };
  return {
    server,
    /** Told of every request, for the center's count. */
    onRequest: (listener: () => void) => void (counted = listener),
    /** The hub is closing: the last cancels don't wait out the gap. */
    hurry: () => hurry(),
    /** Whether ntfy can be reached at all. Costs none of the daily limit. */
    async reachable(): Promise<boolean> {
      try {
        const response = await (args.fetch ?? fetch)(`${server}/v1/health`, { method: "GET", signal: AbortSignal.timeout(args.timeoutMs ?? 10_000) });
        await response.body?.cancel();
        return response.ok;
      } catch {
        return false;
      }
    },
    /** Sends now, or at `at` (10 seconds to 3 days ahead) under `id`, replacing what waits there. */
    async send(topic: string, push: Push, later?: { id: string; at: Date }): Promise<void> {
      const send = () => call("/", {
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
      await (later ? inTurn(topic, later.id, send) : send());
    },
    async cancel(topic: string, id: string): Promise<void> {
      await inTurn(topic, id, () => call(`/${topic}/${encodeURIComponent(id)}`, { method: "DELETE" }));
    },
  };
}
export type Ntfy = ReturnType<typeof createNtfy>;
