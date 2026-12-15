/**
 * How the reply pill reads her words: sentences paired with their English, and her working
 * step without its ellipsis (the pill draws its own dots). Pure, tested in replyText.test.ts.
 */

const ENDS = new Set(['。', '！', '？', '!', '?'])
const CLOSERS = new Set(['」', '』', '）', ')', '"', '”', '’', '。', '！', '？', '!', '?'])

/** Sentences, each with its closing mark: 。！？ for Japanese, . ! ? (then a space) for English. */
export function sentences(text: string): string[] {
  const chars = [...text.trim()]
  const out: string[] = []
  let current = ''
  for (let index = 0; index < chars.length; index++) {
    const char = chars[index]!
    current += char
    const next = chars[index + 1]
    // A "." ends a sentence only before a space or the end ("3.5" and "a.m." don't).
    const ends = ENDS.has(char) || (char === '.' && (next === undefined || /\s/.test(next)))
    if (!ends) continue
    while (chars[index + 1] !== undefined && CLOSERS.has(chars[index + 1]!)) current += chars[++index]!
    if (current.trim()) out.push(current.trim())
    current = ''
  }
  if (current.trim()) out.push(current.trim())
  return out
}

export type Line = { line: string; gloss: string | null }

/**
 * The pieces she said a reply in: the hub puts a space between them in the Japanese (after a
 * closing mark, so spaces inside a line stay) and a line break between them in the English.
 */
function pieces(text: string, japanese: boolean): string[] {
  const marked = japanese ? text.replace(/([。！？!?」』）)])[^\S\n]+/g, '$1\n') : text
  return marked.split(/\s*\n\s*/).map((piece) => piece.trim()).filter(Boolean)
}

/**
 * A Japanese reply as lines with their English under each. When the English splits into as many
 * sentences as the Japanese, they pair one to one; else, when it has as many pieces (the hub
 * glosses each spoken piece), piece by piece; otherwise the whole English goes under the whole
 * reply.
 */
export function pairLines(reply: string, gloss: string | null): Line[] {
  const lines = sentences(reply)
  if (!gloss) return lines.length ? lines.map((line) => ({ line, gloss: null })) : []
  const english = sentences(gloss)
  if (lines.length > 1 && english.length === lines.length) return lines.map((line, index) => ({ line, gloss: english[index]! }))
  const spoken = pieces(reply, true)
  const glossed = pieces(gloss, false)
  if (spoken.length > 1 && glossed.length === spoken.length) return spoken.map((line, index) => ({ line, gloss: glossed[index]! }))
  return [{ line: reply.trim(), gloss: gloss.trim() }]
}

/** "Checking your calendar…" → "Checking your calendar": the pill's dots follow it. */
export function statusWords(label: string): string {
  return label.replace(/\s*(?:…|\.{3})\s*$/, '').trim()
}

/** Her step in her reply's language: the Japanese label when she answers in Japanese and has one. */
export function statusLabel(status: { label: string; labelJa: string | null }, japanese: boolean): string {
  return statusWords(japanese && status.labelJa ? status.labelJa : status.label) || (japanese ? '考えてる' : 'Thinking')
}

/** The step bar's marks: done, now, still to come. Nothing for a one-step answer. */
export function stepMarks(step: number, total: number | null): ('done' | 'now' | 'next')[] {
  const count = Math.max(total ?? 0, step)
  if (count <= 1) return []
  return Array.from({ length: Math.min(count, 8) }, (_, index) => (index + 1 < step ? 'done' : index + 1 === step ? 'now' : 'next'))
}
