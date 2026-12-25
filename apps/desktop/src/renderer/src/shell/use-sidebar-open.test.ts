import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useSidebarOpen } from './use-sidebar-open'

let matches = false
let change: () => void = () => undefined

beforeEach(() => {
  localStorage.clear()
  matches = false
  vi.stubGlobal('matchMedia', () => ({
    get matches() {
      return matches
    },
    addEventListener: (_: string, listener: () => void) => (change = listener),
    removeEventListener: () => undefined,
  }))
})
afterEach(() => vi.unstubAllGlobals())

const resize = (narrow: boolean): void => {
  matches = narrow
  act(() => change())
}

it('folds away in a narrow window and comes back in a wide one', () => {
  const { result } = renderHook(() => useSidebarOpen())
  expect(result.current.sidebarOpen).toBe(true)
  resize(true)
  expect(result.current.sidebarOpen).toBe(false)
  resize(false)
  expect(result.current.sidebarOpen).toBe(true)
})

it('opens in a narrow window when asked, and closing it there is not remembered', () => {
  matches = true
  const { result } = renderHook(() => useSidebarOpen())
  expect(result.current.sidebarOpen).toBe(false)
  act(() => result.current.toggleSidebar())
  expect(result.current.sidebarOpen).toBe(true)
  act(() => result.current.toggleSidebar())
  resize(false)
  expect(result.current.sidebarOpen).toBe(true)
})

it('stays closed in a wide window once closed there', () => {
  const { result } = renderHook(() => useSidebarOpen())
  act(() => result.current.toggleSidebar())
  resize(true)
  resize(false)
  expect(result.current.sidebarOpen).toBe(false)
})

it('tucks away over a covered stage without forgetting the choice, and stays put beside one', () => {
  const { result } = renderHook(() => useSidebarOpen())
  act(() => result.current.tuckSidebar())
  expect(result.current.sidebarOpen).toBe(true)
  matches = true
  act(() => result.current.tuckSidebar())
  expect(result.current.sidebarOpen).toBe(false)
  resize(false)
  expect(result.current.sidebarOpen).toBe(true)
})
