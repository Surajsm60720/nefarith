/**
 * The roundtable on the page: who is still to speak this round, and where
 * "Leave table" goes. The hub decides who answers (apps/hub/roundtable.ts) and
 * says so in the turn's `round` event.
 */

/** This round: the order the hub sent, who has answered (text done) and whose voice has started. */
export type Round = { order: string[]; answered: string[]; spoken: string[] };

export function startRound(order: readonly string[], previous: Round | null): Round {
  // An invite adds to the order mid-round: keep what's been said.
  return { order: [...order], answered: previous?.answered ?? [], spoken: previous?.spoken ?? [] };
}

export function markAnswered(round: Round | null, id: string | null | undefined): Round | null {
  if (!round || !id || round.answered.includes(id)) return round;
  return { ...round, answered: [...round.answered, id] };
}

export function markSpoken(round: Round | null, id: string | null | undefined): Round | null {
  if (!round || !id || round.spoken.includes(id)) return round;
  return { ...round, spoken: [...round.spoken, id] };
}

/**
 * Seats still waiting their turn. With voice, she waits until her voice
 * starts (her words may be ready while someone else is still talking);
 * without, until her words are in.
 */
export function waitingSeats(round: Round | null, voice: boolean): string[] {
  if (!round) return [];
  return round.order.filter((id) => !(voice ? round.spoken.includes(id) : round.answered.includes(id)));
}

type Chat = { id: string; roundtable?: number };

/**
 * Where "Leave table" goes: back to the chat you came from if it's still
 * there, else your newest ordinary chat, else nowhere (a new chat is made).
 */
export function leaveTo(chats: readonly Chat[], cameFrom: string | null, current: string | null): string | null {
  const ordinary = chats.filter((chat) => !chat.roundtable && chat.id !== current);
  if (cameFrom && ordinary.some((chat) => chat.id === cameFrom)) return cameFrom;
  return ordinary[0]?.id ?? null;
}
