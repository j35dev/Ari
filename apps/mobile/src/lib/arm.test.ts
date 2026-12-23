// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useArmed } from './arm'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

it('lets a request be answered only once it has been on screen for a moment, each one anew', () => {
  const { result, rerender } = renderHook(({ id }) => useArmed(id), { initialProps: { id: 'a' } })
  expect(result.current).toBe(false)
  act(() => void vi.advanceTimersByTime(500))
  expect(result.current).toBe(true)
  rerender({ id: 'b' })
  expect(result.current).toBe(false)
  act(() => void vi.advanceTimersByTime(500))
  expect(result.current).toBe(true)
})
