import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextCheckMs, startConnectionChecks } from './connectionCheck'

function deferred() {
  let resolve!: (value: { state: string }) => void
  const promise = new Promise<{ state: string }>((r) => (resolve = r))
  return { promise, resolve }
}

describe('connection checks', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('checks every 3 s while offline, then 10 s, and 30 s once online', () => {
    expect(nextCheckMs('offline', 1)).toBe(3_000)
    expect(nextCheckMs('offline', 11)).toBe(10_000)
    expect(nextCheckMs('online', 0)).toBe(30_000)
  })

  it('keeps checking while the hub is away', async () => {
    const refresh = vi.fn(async () => ({ state: 'offline' }))
    const checks = startConnectionChecks(refresh)
    await vi.advanceTimersByTimeAsync(0)
    expect(refresh).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(refresh).toHaveBeenCalledTimes(2)
    checks.stop()
  })

  it('does nothing in the background and checks at once back in front', async () => {
    const refresh = vi.fn(async () => ({ state: 'offline' }))
    const checks = startConnectionChecks(refresh)
    await vi.advanceTimersByTimeAsync(0)
    checks.pause()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(refresh).toHaveBeenCalledTimes(1)
    checks.checkNow()
    await vi.advanceTimersByTimeAsync(0)
    expect(refresh).toHaveBeenCalledTimes(1)
    checks.resume()
    await vi.advanceTimersByTimeAsync(0)
    expect(refresh).toHaveBeenCalledTimes(2)
    checks.stop()
  })

  it('checks again right after a check under way when asked during it', async () => {
    const first = deferred()
    const refresh = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValue({ state: 'online' })
    const checks = startConnectionChecks(refresh)
    checks.checkNow()
    expect(refresh).toHaveBeenCalledTimes(1)
    first.resolve({ state: 'offline' })
    await vi.advanceTimersByTimeAsync(0)
    expect(refresh).toHaveBeenCalledTimes(2)
    // Online now: the next is 30 s away.
    await vi.advanceTimersByTimeAsync(29_000)
    expect(refresh).toHaveBeenCalledTimes(2)
    checks.stop()
  })

  it('a failed check counts as offline', async () => {
    const refresh = vi.fn().mockRejectedValueOnce(new Error('down')).mockResolvedValue({ state: 'online' })
    const checks = startConnectionChecks(refresh)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(refresh).toHaveBeenCalledTimes(2)
    checks.stop()
  })
})
