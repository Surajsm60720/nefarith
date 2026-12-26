import { clock } from './notifications'

/**
 * A build signed with a free Apple account stops opening 7 days after signing. The phone's own
 * alerts for it are native (Modules/Talk/ios/AppExpiry.swift); this words the Settings row.
 */

const DAY = 86_400_000
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

/** "Stops opening tomorrow at 11:11", from 3 days before; null earlier, or when it never does (0). */
export function expiryLine(expiresAt: number, now = Date.now()): string | null {
  if (!expiresAt || expiresAt - now > 3 * DAY) return null
  const at = new Date(expiresAt)
  if (expiresAt <= now) return 'Won’t open again once it’s closed'
  const day = new Date(now)
  if (at.toDateString() === day.toDateString()) return `Stops opening today at ${clock(at)}`
  day.setDate(day.getDate() + 1)
  if (at.toDateString() === day.toDateString()) return `Stops opening tomorrow at ${clock(at)}`
  return `Stops opening on ${WEEKDAYS[at.getDay()]} at ${clock(at)}`
}
