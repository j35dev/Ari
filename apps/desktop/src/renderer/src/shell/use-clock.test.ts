import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useClock } from './use-clock'

afterEach(() => vi.useRealTimers())

it('renders only when what it reads changes, on one timer that ends with its last reader', () => {
  vi.useFakeTimers({ now: 0 })
  const renders = vi.fn()
  const read = () => useClock((now) => Math.floor(now / 60_000))
  const first = renderHook(() => {
    renders()
    return read()
  })
  const second = renderHook(read)
  expect(vi.getTimerCount()).toBe(1)
  renders.mockClear()

  act(() => vi.advanceTimersByTime(30_000))
  expect(renders).not.toHaveBeenCalled()
  act(() => vi.advanceTimersByTime(30_000))
  expect(renders).toHaveBeenCalledOnce()
  expect(first.result.current).toBe(1)

  first.unmount()
  expect(vi.getTimerCount()).toBe(1)
  second.unmount()
  expect(vi.getTimerCount()).toBe(0)
})
