import { AGENT_IDS, type AgentId } from "./agents.ts";
import { addressedAgents, asksEveryone } from "./address.ts";
import { answerToProposal } from "./memory-intent.ts";

/**
 * The roundtable: a chat the owner opened with "Invite everyone", where all
 * five are present and each owner message gets answers from whoever has
 * something to say. Who answers, in what order, and how many, is decided here,
 * up front and without a model call: names first, then the owner's pick, the
 * companion someone just asked, and what lands in each one's lane, with a
 * little chance so the order is never fixed. A reply that asks another
 * companion something by name brings her in next, inside the same cap.
 */

/** Replies to one owner message, at most (asking everyone lifts it to the whole table). */
export const MAX_REPLIES = 3;
export const MAX_EVERYONE = AGENT_IDS.length;
/**
 * Spend across every roundtable over a rolling day (estimated USD, from the
 * usage log; a reply with no estimate counts at `UNPRICED_REPLY_USD`). Past
 * it, one companion answers each message until the day rolls on: the tables
 * stay open, they just get quieter.
 */
export const DAILY_SPEND_USD = 0.5;
/** A reply the usage log has no price for (another backend, an unknown model): counted at this, to be safe. */
export const UNPRICED_REPLY_USD = 0.02;

/** Words that land in each one's lane (`lane` in agents.ts), for who has something to say. */
const LANES: Record<AgentId, RegExp> = {
  nef: /\b(?:should i|which (?:one|is better)|decide|deciding|decision|opinion|honestly|worth it|is it done|finished|really done|pick between|or should|vs\.?|versus)\b/i,
  yuri: /\b(?:worried|worry|anxious|nervous|scared|afraid|stress(?:ed)?|sad|upset|hurt|lonely|tired|risk(?:y)?|careful|safe|plan(?:ning)?|review|look over|second look|sensitive|apolog\w*|say to (?:him|her|them)|tell (?:him|her|them)|feel(?:ing)?s?)\b/i,
  capella: /\b(?:list|to-?do|chores?|clean(?:ing)?|tidy|organi[sz]e|sort|rename|files?|folders?|set ?up|steps?|checklist|errands?|schedule|groceries|laundry|pack(?:ing)?)\b/i,
  amethyst: /\b(?:money|budget|invest\w*|savings|tax(?:es)?|research|compare|comparison|migrat\w*|database|code|coding|bug|deadline|exam|study(?:ing)?|thesis|contract|mortgage|deep dive|complicated|hard problem)\b/i,
  sonora: /\b(?:name (?:for|ideas?)|ideas?|brainstorm|tweet|tagline|caption|draft|quick|fun|game|party|song|music|joke|movie|anime|weekend|bored|celebrate|birthday)\b/i,
};

/**
 * The group asked in a question at the table ("Yuri, what does everyone think?"): at a table that's
 * everyone, even when the address grammar (`asksEveryone`) wouldn't count it.
 */
const GROUP_IN_QUESTION = /\b(?:everyone|everybody|all of you|you all|y'?all|you guys|all five(?: of you)?|the rest of you)\b/i;

/** A short reaction to what was just said ("haha", "ok thanks", "true"): it goes back to whoever said it. */
const REACTION = /^(?:(?:ha)+h?|lol|lmao|ok(?:ay)?|kk?|cool|nice|true|same|yes|yeah|yep|no|nope|nah|thanks?|thank you|ty|right|exactly|fair|aw+|oh|wow|hm+|mm+|sure)\b/i;

export type TablePick = {
  /** Who answers, in order. */
  speakers: AgentId[];
  /**
   * Why: the owner named them, asked everyone, reacted to the last reply, answered a question
   * waiting on someone (a read-back or a memory she offered), or said something open.
   */
  why: "named" | "everyone" | "reaction" | "waiting" | "open";
  /** How many may answer this message, invited ones included. */
  cap: number;
  /** Past the day's spend: one answer per message. */
  quiet: boolean;
};

type Line = { role: "user" | "assistant"; agent_id: string | null; content: string };

const asAgent = (id: string | null | undefined): AgentId | null => (id && (AGENT_IDS as readonly string[]).includes(id) ? (id as AgentId) : null);

const wordCount = (text: string) => text.trim().split(/\s+/).filter(Boolean).length;

/**
 * Who answers the owner's message at the table.
 *
 * `onStage` is the chat's active companion: the seat the owner picked, or the
 * last to speak. `history` is the chat before this message. `random` is for
 * tests.
 */
export function pickSpeakers(args: {
  content: string;
  onStage: string;
  history: readonly Line[];
  spentUsd: number;
  /** Who has a change read back or a memory offer waiting for the owner's answer in this chat. */
  waitingOn?: string | null;
  /** The chat is calm (care.ts `careFor`); otherwise only the lead answers. */
  calm?: boolean;
  random?: () => number;
}): TablePick {
  const { content, history, spentUsd, calm = true, random = Math.random } = args;
  const onStage = asAgent(args.onStage) ?? "nef";
  // A hard moment is no time for a chorus: one voice.
  const quiet = spentUsd >= DAILY_SPEND_USD;
  const one = quiet || !calm;
  const finish = (speakers: AgentId[], why: TablePick["why"], cap: number): TablePick => {
    const kept = [...new Set(speakers)].slice(0, one ? 1 : cap);
    return { speakers: kept, why, cap: one ? 1 : cap, quiet };
  };

  const lastOwner = history.findLastIndex((line) => line.role === "user");
  const lastRound = history
    .slice(lastOwner + 1)
    .flatMap((line) => (line.role === "assistant" ? [asAgent(line.agent_id) ?? []].flat() : []));
  const lastReply = history.findLast((line) => line.role === "assistant");
  const lastSpeaker = asAgent(lastReply?.agent_id);

  const named = addressedAgents(content);
  const everyone = asksEveryone(content) || (/\?/.test(content) && GROUP_IN_QUESTION.test(content));
  const waitingOn = asAgent(args.waitingOn);

  const score = new Map<AgentId, number>();
  for (const id of AGENT_IDS) {
    let points = LANES[id].test(content) ? 2 : 0;
    // The owner tapped her seat since the last round: she's who they're looking at.
    if (id === onStage && (!lastSpeaker || onStage !== lastSpeaker)) points += lastSpeaker ? 3 : 1;
    // Someone at the table asked her something by name last round.
    if (lastReply && lastSpeaker !== id && askedByName(lastReply.content).includes(id)) points += 3;
    // She just spoke: let the others in first.
    if (lastRound.includes(id)) points -= 1;
    // A little chance, so the order is never fixed.
    score.set(id, points + random() * 0.9);
  }
  const ranked = [...AGENT_IDS].sort((a, b) => score.get(b)! - score.get(a)!);

  // Her read-back or her offer to remember waits on this answer: she hears it first, and a plain
  // yes or no is hers alone.
  if (waitingOn) {
    if (answerToProposal(content)) return finish([waitingOn], "waiting", MAX_REPLIES);
    const rest = named.length ? named : everyone ? ranked : [];
    return finish([waitingOn, ...rest], "waiting", everyone ? MAX_EVERYONE : MAX_REPLIES);
  }
  // "Yuri, what does everyone think?": everyone, the named first.
  if (everyone) return finish([...named, ...ranked], "everyone", MAX_EVERYONE);
  if (named.length) return finish(named, "named", MAX_REPLIES);

  // "haha", "ok thanks": back to whoever just spoke, and only her.
  if (lastSpeaker && wordCount(content) <= 4 && !/\?/.test(content) && REACTION.test(content.trim())) {
    return finish([lastSpeaker], "reaction", MAX_REPLIES);
  }

  const [lead, ...rest] = ranked;
  const speakers: AgentId[] = [lead!];
  // Anyone whose lane it plainly is has something to add.
  for (const id of rest) if (LANES[id].test(content) && speakers.length < MAX_REPLIES) speakers.push(id);
  if (speakers.length === 1) {
    // Nobody's lane: a question or a longer thought often gets a second voice, a passing remark less often.
    const open = /\?/.test(content) || wordCount(content) > 12;
    if (random() < (open ? 0.6 : 0.3)) speakers.push(rest[0]!);
  }
  return finish(speakers, "open", MAX_REPLIES);
}

/**
 * Companions a reply asks something to directly: a question whose sentence
 * opens with her name ("Amy, what do you think?", "Yuri what's your take?")
 * or ends on it ("what do you think, Ellie?"). A question that only mentions
 * her ("Did Yuri tell you?", "Should we ask Amy?") asks the owner.
 */
export function askedByName(reply: string): AgentId[] {
  const asked: AgentId[] = [];
  for (const sentence of reply.match(/[^.!?\n]+\?+/g) ?? []) {
    const head = sentence.trim().split(/\s+/).slice(0, 3).join(" ");
    const tail = /,\s*([^,]{2,40}?)\s*\?+\s*$/.exec(sentence)?.[1];
    const ids = [...addressedAgents(head), ...(tail ? addressedAgents(`, ${tail}?`) : [])];
    for (const id of ids) if (!asked.includes(id)) asked.push(id);
  }
  return asked;
}

/**
 * A reply that asks another companion something directly ("Yuri, what do you
 * think?") brings her in next, if she hasn't spoken this round.
 */
export function invitedBy(reply: string, author: AgentId, round: readonly AgentId[]): AgentId | null {
  return askedByName(reply).find((id) => id !== author && !round.includes(id)) ?? null;
}

/**
 * Her `[context]` line at the table: who's here, where she comes in, and how
 * short to keep it. `order` is the round's speakers by short name, hers among them.
 */
export function tableNote(args: {
  self: string;
  others: readonly string[];
  order: readonly string[];
  index: number;
  previous?: string;
  /** Room left this round for one more voice. */
  canInvite: boolean;
}): string {
  const { self, others, order, index, previous, canInvite } = args;
  const here = `You're at a roundtable: the owner invited all five of you (${[self, ...others].join(", ")}), everyone is present and hears everything, and nobody needs bringing in or handing back.`;
  const after = order.slice(index + 1);
  const keep = "Keep it to one to three short sentences, like talk around a table, not a speech. Say your own part; don't speak for the others or introduce them, and don't summon or hand back anyone.";
  const ask = canInvite
    ? "If you really want one of the others to answer something, ask her by name in a question (one at most); otherwise don't call on anyone."
    : "Don't ask any of the others a question this time.";
  if (index === 0 || !previous) {
    const next = after.length ? ` ${after.join(" and ")} may come in after you.` : "";
    return `${here} You answer first this time.${next} ${keep} ${ask}`;
  }
  return `${here} ${previous} just spoke. Now it's you: answer the owner (their newest message is the one before the others' replies) in your own voice, and if it fits, react briefly to what was said: agree, push back, or add the one thing nobody said. Don't repeat anyone's words. ${keep} ${ask}`;
}
