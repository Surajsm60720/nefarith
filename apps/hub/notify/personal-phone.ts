import { isAgentId } from "../agents.ts";
import type { Device } from "../devices.ts";
import { DAY, plainText, postUntil } from "./personal-words.ts";
import type { NotifyDeps, Source } from "./types.ts";

/** How long the phone has to be gone: a glance at another app isn't leaving. */
const GONE_MS = 20_000;
const KEEP_TURNS = 20;
const STORE = "phone-turns";

/** A turn sent from the iPhone that the owner may not have seen the end of. */
type Turn = { device: string; thread: string; replies: string[]; at: number; kind: "approval" | "reply"; told?: boolean };

/**
 * Her answers and questions after the phone left. The app closes its event stream when it goes to the
 * background, but keeps it open while a conversation goes on there, so an open stream means the owner is
 * reading or hearing her.
 */
export function phoneNotices(deps: NotifyDeps) {
  const { db, center, events, speaker, now } = deps;
  const read = () => db.notify.get<Turn[]>(STORE) ?? [];
  const write = (turns: Turn[]) => db.notify.set(STORE, turns.length ? turns.slice(-KEEP_TURNS) : null);
  const keyOf = (turn: Turn) => `${turn.kind}:${turn.replies.at(-1)}`;
  const same = (a: Turn, b: Turn) => a.thread === b.thread && a.at === b.at;
  /** What her replies wait on a yes for, in her read-back's own words. */
  const waitingOn = (turn: Pick<Turn, "thread" | "replies">) => [
    ...turn.replies.flatMap((reply) => db.connectors.readBacks(turn.thread, reply)),
    ...turn.replies.flatMap((reply) => db.heldSaves.from(turn.thread, reply).map((held) => `Keep ${held.summary}.`)),
  ];
  const agentOf = (turn: Turn) => {
    const id = db.getMessage(turn.replies.at(-1)!)?.agent_id;
    return id && isAgentId(id) ? id : "nef";
  };

  /** Answered, expired, deleted, or the owner went on somewhere else. */
  function over(turn: Turn): boolean {
    if (now().getTime() - turn.at > DAY || !db.devices.linked(turn.device) || !db.getThread(turn.thread)) return true;
    if (speaker.current() !== turn.device) return true;
    const last = db.listMessages(turn.thread).findLast((message) => message.role === "user" || turn.replies.includes(message.id));
    if (!last || last.role === "user") return true;
    return turn.kind === "approval" ? !waitingOn(turn).length : events.hasStream(turn.device);
  }

  async function run() {
    for (const turn of read()) {
      if (over(turn)) {
        write(read().filter((other) => !same(other, turn)));
        await center.settle(keyOf(turn));
        continue;
      }
      if (turn.told || events.hasStream(turn.device)) continue;
      if (now().getTime() - (events.leftAt(turn.device) ?? turn.at) < GONE_MS) continue;
      write(read().map((other) => (same(other, turn) ? { ...other, told: true } : other)));
      const waits = waitingOn(turn);
      const text =
        turn.kind === "approval"
          ? `I need your yes first: ${plainText(waits[0]!, 160)}${waits.length > 1 ? ` And ${waits.length - 1} more.` : ""} Tell me in the chat.`
          : "Your answer's ready. It's waiting in our chat.";
      await postUntil(deps, { kind: turn.kind, key: keyOf(turn), agent: agentOf(turn), text, open: { thread: turn.thread } }, now().getTime() + DAY);
    }
  }

  return {
    sources: [{ id: "phone", everyMs: 0, kinds: ["approval", "reply"], run }] satisfies Source[],
    /** A turn's replies are saved. Only kept when there's something the phone may have missed. */
    turnEnded(ended: { deviceId: string | null; threadId: string; cancelled: boolean }): void {
      if (!ended.deviceId || ended.cancelled || db.devices.get(ended.deviceId)?.platform !== "ios") return;
      if (!center.wants("approval") && !center.wants("reply")) return;
      const messages = db.listMessages(ended.threadId);
      const replies = messages.slice(messages.findLastIndex((message) => message.role === "user") + 1).map((message) => message.id);
      if (!replies.length) return;
      const asks = waitingOn({ thread: ended.threadId, replies }).length > 0 && center.wants("approval");
      if (!asks && (events.hasStream(ended.deviceId) || !center.wants("reply"))) return;
      write([...read(), { device: ended.deviceId, thread: ended.threadId, replies, at: now().getTime(), kind: asks ? "approval" : "reply" }]);
    },
    async paired(device: Pick<Device, "id" | "name" | "platform">): Promise<void> {
      const what = device.platform === "ios" ? "A new iPhone" : "A new browser";
      const name = plainText(device.name, 40).replace(/[“”"]/g, "'");
      const text = `${what} can talk to me now${name ? `: “${name}”` : ""}. If that wasn't you, unlink it in Settings.`;
      await postUntil(deps, { kind: "device", key: `device:${device.id}`, agent: "nef", text, open: "notifications" }, now().getTime() + 2 * DAY);
    },
  };
}
