import { describe, expect, it } from 'vitest'
import { expiryLine } from './appExpiry'

const now = new Date(2026, 11, 26, 10, 0).getTime()
const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute).getTime()

describe('expiryLine', () => {
  it('says nothing without a date, or more than 3 days ahead', () => {
    expect(expiryLine(0, now)).toBeNull()
    expect(expiryLine(at(29, 10, 1), now)).toBeNull()
  })
  it('names the day', () => {
    expect(expiryLine(at(26, 11, 11), now)).toBe('Stops opening today at 11:11')
    expect(expiryLine(at(27, 9, 5), now)).toBe('Stops opening tomorrow at 09:05')
    expect(expiryLine(at(28, 23), now)).toBe('Stops opening on Monday at 23:00')
    expect(expiryLine(at(26, 9), now)).toBe('Won’t open again once it’s closed')
  })
})
