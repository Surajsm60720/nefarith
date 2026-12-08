/**
 * One speaker at a time (docs/apps/ARCHITECTURE.md › One speaker at a time). When the Mac and a
 * paired phone are both connected, only the device the owner used last plays her voice: the one
 * that sent a turn (spoken or typed) or pressed talk. Everything on this machine (the Mac app's
 * native talk, its stage, a browser here) is one speaker, `mac`; a linked device is its id.
 *
 * Reminders follow the same rule, with a fallback when that device can't be reached: a device
 * counts as there when it has an event stream open (the phone drops its stream when it goes to
 * the background) or when it said it rings for that going-off as a notification of its own (a
 * quiet notification doesn't count: nobody would hear it).
 *
 * Who it is, the order of use and each device's report are kept (`store`), so a hub restart
 * doesn't hand her voice back to the Mac or forget what a phone in the background rings for.
 */

/** `mac` for this machine, else a linked device's id. */
export type SpeakerId = string;
export const MAC: SpeakerId = "mac";

/** What is kept across restarts. */
export type SavedSpeaker = {
  active: SpeakerId;
  seq: number;
  claimedAt: Record<SpeakerId, number>;
  alerts: Record<SpeakerId, { keys: string[]; at: number }>;
};

export type SpeakerDeps = {
  now: () => number;
  /** Is this device still linked? (An unlinked one can't be the speaker.) */
  linked: (id: SpeakerId) => boolean;
  /** Does it have an event stream open right now? */
  streaming: (id: SpeakerId) => boolean;
  /** Where the state is kept (hub_meta); none keeps it in memory only. */
  store?: { load: () => SavedSpeaker | null; save: (state: SavedSpeaker) => void };
};

/** A reminder's going-off, as a device reports it scheduled: same id, same due time; `ring` when it makes a sound. */
export type ScheduledAlert = { id: number; dueAt: string; ring?: boolean };

const alertKey = (id: number, dueAt: string) => {
  const ms = Date.parse(dueAt);
  return `${id}@${Number.isFinite(ms) ? ms : dueAt}`;
};

/** Reports older than this are ignored: the phone sends a fresh one on every launch and change. */
export const ALERTS_KEEP_MS = 14 * 24 * 60 * 60 * 1000;

export function createSpeaker(deps: SpeakerDeps) {
  let active: SpeakerId = MAC;
  /** Goes up on every claim and change, so a device can tell an event older than its own claim. */
  let seq = 0;
  /** When each speaker last claimed, for the fallback order. */
  const claimedAt = new Map<SpeakerId, number>([[MAC, 0]]);
  const alerts = new Map<SpeakerId, { keys: Set<string>; at: number }>();

  try {
    const saved = deps.store?.load();
    if (saved) {
      active = typeof saved.active === "string" ? saved.active : MAC;
      seq = Number.isFinite(saved.seq) ? saved.seq : 0;
      for (const [id, at] of Object.entries(saved.claimedAt ?? {})) if (Number.isFinite(at)) claimedAt.set(id, at);
      for (const [id, report] of Object.entries(saved.alerts ?? {})) {
        if (Array.isArray(report?.keys) && Number.isFinite(report.at)) alerts.set(id, { keys: new Set(report.keys), at: report.at });
      }
    }
  } catch {
    // A bad saved state starts fresh: the Mac, nothing reported.
  }

  const save = () => {
    try {
      deps.store?.save({
        active,
        seq,
        claimedAt: Object.fromEntries(claimedAt),
        alerts: Object.fromEntries([...alerts].map(([id, report]) => [id, { keys: [...report.keys], at: report.at }])),
      });
    } catch {
      // Keeping it is best effort; the speaker still works from memory.
    }
  };

  const current = (): SpeakerId => (active === MAC || deps.linked(active) ? active : MAC);
  const covers = (id: SpeakerId, reminderId: number, dueAt: string): boolean => {
    const report = alerts.get(id);
    if (!report || deps.now() - report.at > ALERTS_KEEP_MS) return false;
    return report.keys.has(alertKey(reminderId, dueAt));
  };

  return {
    /** Who plays her voice now. An unlinked device falls back to the Mac. */
    current,

    /** The latest claim or change; sent with every `speaker` event. */
    seq: () => seq,

    /** The owner used `id` (a turn, or pressed talk). True when the speaker changed. */
    claim(id: SpeakerId): boolean {
      const before = current();
      active = id;
      seq += 1;
      claimedAt.set(id, deps.now());
      save();
      return before !== current();
    },

    /** A device unlinked: it stops being the speaker and its reports go. True when the speaker changed. */
    forget(id: SpeakerId): boolean {
      alerts.delete(id);
      claimedAt.delete(id);
      const was = active === id;
      if (was) {
        active = MAC;
        seq += 1;
      }
      save();
      return was;
    },

    /**
     * The reminder going-offs `id` rings for by itself (iOS local notifications). Replaces its
     * last report. Only ones that ring count: a quiet notification says nothing to anyone.
     */
    reportAlerts(id: SpeakerId, list: ScheduledAlert[]) {
      if (id === MAC) return;
      alerts.set(id, { keys: new Set(list.filter((alert) => alert.ring === true).map((alert) => alertKey(alert.id, alert.dueAt))), at: deps.now() });
      save();
    },

    /** Does `id` ring for this going-off itself? */
    covers,

    /**
     * Who says a reminder that just went off: the speaker if it's there (a stream open, or the
     * going-off ringing on its own schedule), else whoever was used most recently and is there,
     * else the Mac (whose app re-reads missed reminders when it reconnects).
     */
    sayerFor(reminder: { id: number; dueAt: string }): SpeakerId {
      const there = (id: SpeakerId) => deps.streaming(id) || covers(id, reminder.id, reminder.dueAt);
      const first = current();
      if (there(first)) return first;
      const others = [...claimedAt.entries()]
        .filter(([id]) => id !== first && (id === MAC || deps.linked(id)))
        .sort((a, b) => b[1] - a[1])
        .map(([id]) => id);
      return others.find(there) ?? MAC;
    },
  };
}

export type Speaker = ReturnType<typeof createSpeaker>;
