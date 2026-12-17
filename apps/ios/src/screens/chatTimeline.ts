import { moodInfo } from '../companions'

/**
 * A chat as rows: its messages in order, her mood word where it turns, and a card for each thing
 * she saved (a memory, a reminder, a note) after the message it came from. Pure, so it's tested
 * without the app (chatTimeline.test.ts).
 */

export type Message = {
  id: string
  role: 'user' | 'assistant'
  content: string
  agent_id: string | null
  source: string | null
  created_at: string
  mood?: string | null
}

export type ChatEvent = {
  key: string
  kind: 'memory' | 'reminder' | 'note'
  id: number
  /** The tiny line over it: "Memory, 18:21", "Reminder for 21:00". */
  label?: string
  title: string
  /** A line under the title; empty when the title says it all (a reminder). */
  text: string
  /** When it was saved. */
  at: string
  agentId: string | null
  /** The message it came from, when known: the card goes right after it. */
  messageId?: string | null
  undone?: boolean
}

export type TimelineItem = { kind: 'message'; message: Message } | { kind: 'mood'; key: string; mood: string } | { kind: 'event'; event: ChatEvent }

const time = (iso: string) => {
  const ms = Date.parse(iso)
  return Number.isNaN(ms) ? 0 : ms
}

/**
 * Her mood shows above her reply when it changes from her last reply's (a reply without a mood
 * changes nothing), and above her first reply when it isn't calm. A card sits right after the
 * message it came from when that's known and shown; otherwise after the last message written
 * before it was saved, and cards from before the shown messages go first.
 */
export function buildTimeline(messages: Message[], events: ChatEvent[]): TimelineItem[] {
  const shown = new Set(messages.map((message) => message.id))
  const attached = new Map<string, ChatEvent[]>()
  for (const event of events) {
    if (event.messageId && shown.has(event.messageId)) attached.set(event.messageId, [...(attached.get(event.messageId) ?? []), event])
  }
  const sorted = events.filter((event) => !(event.messageId && shown.has(event.messageId))).sort((a, b) => time(a.at) - time(b.at))
  const items: TimelineItem[] = []
  let next = 0
  let lastMood: string | null = null
  const flushBefore = (until: number) => {
    while (next < sorted.length && time(sorted[next]!.at) < until) items.push({ kind: 'event', event: sorted[next++]! })
  }
  for (const message of messages) {
    flushBefore(time(message.created_at))
    if (message.role === 'assistant' && message.mood) {
      const family = moodInfo(message.mood).family
      const changed = lastMood === null ? family !== 'calm' : moodInfo(lastMood).en !== moodInfo(message.mood).en
      if (changed) items.push({ kind: 'mood', key: `mood-${message.id}`, mood: message.mood })
      lastMood = message.mood
    }
    items.push({ kind: 'message', message })
    for (const event of (attached.get(message.id) ?? []).sort((a, b) => time(a.at) - time(b.at))) items.push({ kind: 'event', event })
  }
  flushBefore(Number.POSITIVE_INFINITY)
  return items
}

/** "18:21", the clock time of a moment; '' when it can't be read. */
export function clockTime(iso: string | null | undefined): string {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

/** "Memory, 18:21" / "Notes, 18:21": what kind of thing she saved, and when. */
export function savedLabel(kind: 'Memory' | 'Notes', iso: string): string {
  const at = clockTime(iso)
  return at ? `${kind}, ${at}` : kind
}

/** "21:40" today, "Yesterday", "Mon" this week, then "2 Dec". */
export function chatTime(iso: string | null | undefined, now = new Date()): string {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const days = Math.round((day(now) - day(date)) / 86_400_000)
  if (days <= 0) return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
  if (days === 1) return 'Yesterday'
  if (days < 7) return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][date.getDay()]!
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
  return `${date.getDate()} ${months[date.getMonth()]}`
}
