import { beforeEach, describe, expect, it } from 'vitest'
import {
  SIDEBAR_VIEW_STORAGE_KEY,
  leaveBotsView,
  setSidebarView,
  sidebarView,
} from './use-sidebar-view'

beforeEach(() => {
  localStorage.clear()
})

describe('sidebar view', () => {
  it('defaults to projects and remembers bots as a third view', () => {
    expect(sidebarView()).toBe('projects')
    setSidebarView('bots')
    expect(sidebarView()).toBe('bots')
    expect(localStorage.getItem(SIDEBAR_VIEW_STORAGE_KEY)).toBe('bots')
    localStorage.setItem(SIDEBAR_VIEW_STORAGE_KEY, 'nonsense')
    expect(sidebarView()).toBe('projects')
  })

  it('returns to the list that was showing when a session opens from the Bots view', () => {
    setSidebarView('sessions')
    setSidebarView('bots')
    leaveBotsView()
    expect(sidebarView()).toBe('sessions')
    // Outside Bots it changes nothing.
    leaveBotsView()
    expect(sidebarView()).toBe('sessions')
  })
})
