// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionSummary } from '@ari/contracts/rpc'
import { LOOSE_PROJECT_ID } from '@ari/contracts/loose'
import { SearchScreen } from './SearchScreen'

function summary(id: string, fields: Partial<SessionSummary> = {}): SessionSummary {
  return { id, projectId: 'ari', title: id, updatedAt: Date.now(), messageCount: 1, ...fields }
}
const app = vi.hoisted(() => ({
  projects: [
    { id: 'ari', name: 'Ari' },
    { id: 'site', name: '🌱 Website' },
  ],
  sessions: [] as SessionSummary[],
  session: null,
  refresh: vi.fn(async () => {}),
}))
vi.mock('../../lib/app-state', () => ({ useApp: () => app }))

const handlers = { onBack: vi.fn(), onOpen: vi.fn() }
beforeEach(() => {
  app.sessions = [
    summary('Refactor shell', { status: 'running' }),
    summary('Landing page', { projectId: 'site' }),
    summary('Name my cat', { projectId: LOOSE_PROJECT_ID }),
    summary('Old spike', { archived: true }),
  ]
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})
const type = (value: string): void => {
  fireEvent.change(screen.getByRole('textbox', { name: 'Search sessions' }), { target: { value } })
}
const results = (): string[] =>
  within(screen.getByRole('list', { name: 'Results' }))
    .getAllByRole('button')
    .map((button) => button.getAttribute('aria-label') ?? '')

describe('finding a session', () => {
  it('starts from the projects, with chats and archived sessions as places of their own', () => {
    render(<SearchScreen {...handlers} />)
    const places = within(screen.getByRole('list', { name: 'Projects' }))
    expect(places.getAllByRole('button').map((button) => button.textContent)).toEqual([
      'Ari1',
      '🌱Website1',
      'Chats1',
      'Archived1',
    ])
  })

  it('finds a session by name wherever it is, archived ones included', () => {
    render(<SearchScreen {...handlers} />)
    type('spike')
    expect(results()).toEqual(['Open Old spike'])
    fireEvent.click(screen.getByRole('button', { name: 'Open Old spike' }))
    expect(handlers.onOpen).toHaveBeenCalledWith('Old spike')
  })

  it('narrows to one project, and back out', () => {
    render(<SearchScreen {...handlers} />)
    fireEvent.click(screen.getByRole('button', { name: /Website/ }))
    expect(results()).toEqual(['Open Landing page'])
    type('refactor')
    expect(screen.getByRole('status').textContent).toBe('Nothing called “refactor” in Website.')
    fireEvent.click(screen.getByRole('button', { name: /^Search everywhere/ }))
    expect(results()).toEqual(['Open Refactor shell'])
  })

  it('clears what was typed first, then closes', () => {
    render(<SearchScreen {...handlers} />)
    type('page')
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
    expect(handlers.onBack).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Close search' }))
    expect(handlers.onBack).toHaveBeenCalledOnce()
  })
})
