import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { KeepAwake } from './keep-awake'

describe('KeepAwake', () => {
  const blocker = { start: vi.fn(() => 7), stop: vi.fn() }

  beforeEach(() => {
    vi.useFakeTimers()
    blocker.start.mockClear()
    blocker.stop.mockClear()
  })
  afterEach(() => vi.useRealTimers())

  it('holds once while agents run and releases after the grace', () => {
    const awake = new KeepAwake(blocker, 1_000)
    awake.setEnabled(true)
    expect(blocker.start).not.toHaveBeenCalled()

    awake.setRunningCount(1)
    awake.setRunningCount(2)
    expect(blocker.start).toHaveBeenCalledTimes(1)

    awake.setRunningCount(0)
    vi.advanceTimersByTime(999)
    expect(blocker.stop).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(blocker.stop).toHaveBeenCalledExactlyOnceWith(7)
  })

  it('holds for phones without a turn, whatever the agent setting says', () => {
    const awake = new KeepAwake(blocker, 1_000)
    awake.setAlways(true)
    expect(blocker.start).toHaveBeenCalledTimes(1)
    awake.setEnabled(false)
    vi.advanceTimersByTime(5_000)
    expect(blocker.stop).not.toHaveBeenCalled()
    awake.setAlways(false)
    vi.advanceTimersByTime(1_000)
    expect(blocker.stop).toHaveBeenCalledExactlyOnceWith(7)
  })

  it('keeps the same hold when a turn starts inside the grace', () => {
    const awake = new KeepAwake(blocker, 1_000)
    awake.setEnabled(true)
    awake.setRunningCount(1)
    awake.setRunningCount(0)
    vi.advanceTimersByTime(500)
    awake.setRunningCount(1)
    vi.advanceTimersByTime(5_000)
    expect(blocker.start).toHaveBeenCalledTimes(1)
    expect(blocker.stop).not.toHaveBeenCalled()
  })

  it('releases at once when turned off, and picks up running work when turned on', () => {
    const awake = new KeepAwake(blocker, 1_000)
    awake.setRunningCount(1)
    expect(blocker.start).not.toHaveBeenCalled()
    awake.setEnabled(true)
    expect(blocker.start).toHaveBeenCalledTimes(1)
    awake.setEnabled(false)
    expect(blocker.stop).toHaveBeenCalledTimes(1)
    awake.stop()
    expect(blocker.stop).toHaveBeenCalledTimes(1)
  })
})
