import type { Device } from "../devices.ts";
import type { ReminderEvent } from "../reminders.ts";
import { dayNotices } from "./personal-day.ts";
import { followupSource } from "./personal-followup.ts";
import { phoneNotices } from "./personal-phone.ts";
import { reminderNotices } from "./personal-reminders.ts";
import { episodeSource, lifeosCheck } from "./personal-watch.ts";
import { expire, MINUTE } from "./personal-words.ts";
import { KIND_IDS, type NotifyDeps, type Source } from "./types.ts";

/** Reminders the phone doesn't have, her answers and questions, new devices, the day, episodes and LifeOS. */
export function personalNotifications(deps: NotifyDeps) {
  const reminders = reminderNotices(deps);
  const phone = phoneNotices(deps);
  const lifeos = lifeosCheck(deps);
  const quietly = (what: string, work: () => void | Promise<void>) => {
    // The hub's own work (a turn, a pairing, a reminder) never waits for a notification or fails with one.
    void (async () => work())().catch((error) => deps.app.log.error(error, `notifications: ${what} failed`));
  };
  const sources: Source[] = [
    { id: "expire", everyMs: MINUTE, kinds: KIND_IDS, run: () => expire(deps) },
    ...reminders.sources,
    ...phone.sources,
    ...dayNotices(deps, lifeos),
    episodeSource(deps),
    { id: "lifeos", everyMs: 10 * MINUTE, kinds: ["lifeos"], run: lifeos },
    followupSource(deps),
  ];
  return {
    sources,
    hooks: {
      reminderFired: (event: ReminderEvent) => quietly("reminder", () => reminders.fired(event)),
      turnEnded: (turn: { deviceId: string | null; threadId: string; cancelled: boolean }) => quietly("turn", () => phone.turnEnded(turn)),
      devicePaired: (device: Device) => quietly("device", () => phone.paired(device)),
    },
  };
}
