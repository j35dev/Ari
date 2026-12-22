import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import {
  onTurnStepRequested,
  requestTurnStep,
  toggleEveryStep,
  useOpenOverride,
} from './transcript-requests'

describe('requestTurnStep', () => {
  it('reaches only the transcript of the named session, while it is on screen', () => {
    const step = vi.fn()
    const leave = onTurnStepRequested('a', step)
    expect(requestTurnStep('b', 1)).toBe(false)
    expect(requestTurnStep(null, 1)).toBe(false)
    expect(requestTurnStep('a', -1)).toBe(true)
    expect(step).toHaveBeenCalledExactlyOnceWith(-1)
    leave()
    expect(requestTurnStep('a', 1)).toBe(false)
  })
})

describe('useOpenOverride', () => {
  it('forgets a row the reader opened when the whole transcript switches', () => {
    const { result } = renderHook(() => useOpenOverride())
    expect(result.current[0]).toBeNull()
    act(() => result.current[1](true))
    expect(result.current[0]).toBe(true)
    act(() => toggleEveryStep())
    expect(result.current[0]).toBeNull()
    expect(result.current[2]).toBe(true)
    act(() => toggleEveryStep())
    expect(result.current[2]).toBe(false)
  })
})
