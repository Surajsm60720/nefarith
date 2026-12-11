import type { VoiceVerdict } from "./voice-id.ts";

/**
 * Who a turn is from, and what that lets it reach (docs/apps/ARCHITECTURE.md, "Knowing your voice,
 * the lock, and interrupting"). Decided once per turn, by the route that took the message.
 *
 * - `tone`: how she speaks to them. Typed turns are the owner's. `unsure` (a short clip, a middling
 *   score, no embedding) gets no tone line: her usual warmth, never formal.
 * - `private`: false is guest mode. She gets none of the owner's private things (memories, notes,
 *   reminders, connectors, the chat's earlier private messages), no tools that act (memory, reminders,
 *   notes, the Mac, the screen, the clipboard, connectors), and nothing from the turn is written to
 *   memory, mood or care. On only while the lock is on and the turn isn't from an unlocked session
 *   (or is from a voice that isn't the owner's, even on an unlocked device).
 * - `ownerWords`: these words are the owner's. False for a named guest's voice even with the lock off
 *   (nothing is saved to the owner's memory from them, and her care for the owner doesn't read them);
 *   with the lock on, false for any voice that isn't the owner's too.
 */
export type TurnWho = {
  tone: "owner" | "guest" | "unknown" | "unsure";
  /** The guest's name, for a recognised guest. */
  name?: string;
  /** The owner's name from their voice profile, when there is one. */
  ownerName?: string;
  /** Voices are set up (an owner is enrolled): only then is the owner's tone line said. */
  voices: boolean;
  private: boolean;
  ownerWords: boolean;
};

/** A turn as before voices and the lock: the owner's, with everything. */
export const OWNER_TURN: TurnWho = { tone: "owner", voices: false, private: true, ownerWords: true };

export function whoFor(args: {
  /** Null for a typed turn. */
  verdict: VoiceVerdict | null;
  lockOn: boolean;
  sessionUnlocked: boolean;
  ownerName?: string;
  voices: boolean;
}): TurnWho {
  const { verdict } = args;
  const tone: TurnWho["tone"] = verdict === null ? "owner" : verdict.kind;
  const notOwner = tone === "guest" || tone === "unknown";
  const open = args.lockOn ? args.sessionUnlocked && !notOwner : true;
  return {
    tone,
    ...(verdict?.kind === "guest" ? { name: verdict.name } : {}),
    ...(args.ownerName ? { ownerName: args.ownerName } : {}),
    voices: args.voices,
    private: open,
    // Lock off: only a confident match to a named guest keeps their words from the owner's memory; an
    // unknown or unsure voice still saves as the owner's (a mis-scored owner mustn't lose their saves).
    ownerWords: args.lockOn ? open && !notOwner : tone !== "guest",
  };
}

/** Her [context] lines for who she's talking with. Never rude, never cold. */
export function whoLines(who: TurnWho): string[] {
  const owner = who.ownerName?.trim() || "the owner";
  const lines: string[] = [];
  if (who.tone === "owner" && who.voices) {
    lines.push("[context] It's the owner talking. Be your warm, relaxed, informal self with them.");
  } else if (who.tone === "guest") {
    lines.push(`[context] You're talking with ${who.name?.trim() || "a guest"}, not ${owner}: polite, a little more formal, kind. Never rude or cold, and nothing that could hurt or offend them.`);
  } else if (who.tone === "unknown") {
    lines.push(`[context] You're talking with someone whose voice you don't know, not ${owner}: polite, a little more formal, kind. Never rude or cold, and nothing that could hurt or offend them.`);
  }
  if (!who.private) {
    lines.push(
      who.tone === "owner"
        ? `[context] Their private things are locked on this device. You can't see or use their memories, notes, reminders, connected services or their Mac right now, and nothing you say is saved. If they ask for those, say kindly that they need to unlock first (their passcode, or saying the unlock phrase). Otherwise talk and help as usual.`
        : `[context] ${owner === "the owner" ? "The owner's" : `${owner}'s`} private things are locked. You can't see or use their memories, notes, reminders, connected services or their Mac in this conversation, and nothing you say is saved. Don't share anything personal about ${owner}. If asked for those things, say kindly that only ${owner} can, once they unlock. Otherwise talk and help as usual.`,
    );
  } else if (!who.ownerWords) {
    lines.push(`[context] These words aren't ${owner}'s: don't save anything from them to ${owner}'s memory, notes or reminders.`);
  }
  return lines;
}
