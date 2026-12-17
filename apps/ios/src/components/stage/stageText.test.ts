import { describe, expect, it } from 'vitest'
import { capsuleParts, clock, liveWordParts, timeOfDay, workProgress } from './stageText'

describe('timeOfDay', () => {
  it('goes by the clock', () => {
    expect(timeOfDay(0).label).toBe('Late night')
    expect(timeOfDay(4).label).toBe('Late night')
    expect(timeOfDay(5)).toEqual({ label: 'Morning', symbol: 'sun.max' })
    expect(timeOfDay(11).label).toBe('Morning')
    expect(timeOfDay(12)).toEqual({ label: 'Afternoon', symbol: 'sun.haze' })
    expect(timeOfDay(17)).toEqual({ label: 'Evening', symbol: 'sunset' })
    expect(timeOfDay(20).label).toBe('Evening')
    expect(timeOfDay(21)).toEqual({ label: 'Night', symbol: 'moon' })
    expect(timeOfDay(23).label).toBe('Night')
  })
})

describe('clock', () => {
  it('reads m:ss', () => {
    expect(clock(0)).toBe('0:00')
    expect(clock(4.7)).toBe('0:04')
    expect(clock(75)).toBe('1:15')
    expect(clock(-3)).toBe('0:00')
  })
})

describe('liveWordParts', () => {
  it('keeps three words or fewer settled', () => {
    expect(liveWordParts('Am I free')).toEqual({ settled: ['Am', 'I', 'free'], settling: [] })
    expect(liveWordParts('  ')).toEqual({ settled: [], settling: [] })
  })
  it('dims the newest two after that', () => {
    expect(liveWordParts('Am I free Friday night')).toEqual({ settled: ['Am', 'I', 'free'], settling: ['Friday', 'night'] })
  })
})

describe('capsuleParts', () => {
  it('is empty before any step', () => {
    expect(capsuleParts(null)).toBeNull()
  })
  it('counts steps when the hub gives a total', () => {
    expect(capsuleParts({ label: 'Checking your calendar…', step: 1, total: 2 })).toEqual({ count: '1 of 2', label: 'Checking your calendar' })
  })
  it('is just the step otherwise', () => {
    expect(capsuleParts({ label: 'Looking it up...', step: 1, total: null })).toEqual({ count: null, label: 'Looking it up' })
    expect(capsuleParts({ label: '', step: 1, total: null })).toEqual({ count: null, label: 'Thinking' })
  })
})

describe('workProgress', () => {
  it('follows the steps when known', () => {
    expect(workProgress({ label: 'Checking your calendar', step: 1, total: 2 })).toBe(0.5)
    expect(workProgress({ label: 'x', step: 5, total: 2 })).toBe(1)
  })
  it('is a third while thinking and two thirds once a tool runs', () => {
    expect(workProgress(null)).toBeCloseTo(1 / 3)
    expect(workProgress({ label: 'Thinking…', step: 1, total: null })).toBeCloseTo(1 / 3)
    expect(workProgress({ label: 'Checking your calendar…', step: 1, total: null })).toBeCloseTo(2 / 3)
  })
})
