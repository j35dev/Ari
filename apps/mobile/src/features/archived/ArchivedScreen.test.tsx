// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { SessionSummary } from '@ari/contracts/rpc'
import { agentsFirst, ArchivedScreen } from './ArchivedScreen'

function summary(id: string, fields: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id,
    projectId: 'ari',
    title: id,
    updatedAt: 1,
    messageCount: 1,
    archived: true,
    ...fields,
  }
}
const app = vi.hoisted(() => ({
  connection: 'connected',
  projects: [{ id: 'ari', name: 'Ari' }],
  sessions: [] as SessionSummary[],
  session: {
    supports: vi.fn((_op: string) => true),
    send: vi.fn(async (_command: object): Promise<unknown> => ({ ok: true })),
  },
  refresh: vi.fn(async () => {}),
}))
vi.mock('../../lib/app-state', () => ({ useApp: () => app }))

const handlers = { onBack: vi.fn(), onOpen: vi.fn() }
beforeEach(() => {
  app.session.supports.mockImplementation(() => true)
  app.sessions = [
    summary('Old spike', { updatedAt: 1 }),
    summary('Newer spike', { updatedAt: 2 }),
    summary('Helper', { parentSessionId: 'Old spike' }),
    summary('Still here', { archived: false }),
  ]
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})
const options = (title: string): void => {
  fireEvent.click(screen.getByRole('button', { name: `Options for ${title}` }))
}

it('lists archived chats, the latest first, and opens one', () => {
  render(<ArchivedScreen {...handlers} />)
  const rows = within(screen.getByRole('list')).getAllByRole('button', { name: /^Open / })
  expect(rows.map((row) => row.getAttribute('aria-label'))).toEqual([
    'Open Newer spike',
    'Open Old spike',
  ])
  fireEvent.click(rows[1]!)
  expect(handlers.onOpen).toHaveBeenCalledWith('Old spike')
})

it('restores a chat', async () => {
  render(<ArchivedScreen {...handlers} />)
  options('Old spike')
  fireEvent.click(screen.getByRole('button', { name: 'Restore' }))
  await waitFor(() => expect(app.refresh).toHaveBeenCalledOnce())
  expect(app.session.send).toHaveBeenCalledWith({ op: 'session.restore', sessionId: 'Old spike' })
})

it('asks before deleting a chat, saying what goes with it', async () => {
  render(<ArchivedScreen {...handlers} />)
  options('Old spike')
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
  expect(app.session.send).not.toHaveBeenCalled()
  expect(screen.getByText(/and the agent it started will be deleted/)).toBeTruthy()
  app.session.send.mockRejectedValueOnce(new Error('No answer.'))
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
  expect((await screen.findByRole('alert')).textContent).toBe('No answer.')
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(app.session.send).toHaveBeenLastCalledWith({
    op: 'session.destroy',
    sessionId: 'Old spike',
  })
})

it('deletes everything archived, agents before their chat, and says what was kept', async () => {
  app.session.send.mockResolvedValueOnce({ deletedIds: ['Helper', 'Newer spike'] })
  render(<ArchivedScreen {...handlers} />)
  fireEvent.click(screen.getByRole('button', { name: 'Delete all' }))
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
  expect((await screen.findByRole('status')).textContent).toContain('One chat was kept')
  expect(app.session.send).toHaveBeenCalledExactlyOnceWith({
    op: 'session.emptyArchive',
    sessionIds: ['Helper', 'Old spike', 'Newer spike'],
  })
})

it('orders a chain of agents from the bottom up', () => {
  const chain = [
    summary('a'),
    summary('b', { parentSessionId: 'a' }),
    summary('c', { parentSessionId: 'b' }),
  ]
  expect(agentsFirst(chain)).toEqual(['c', 'b', 'a'])
})

it('says what is missing when the computer is too old to manage them', () => {
  app.session.supports.mockImplementation((op) => op === 'session.update')
  render(<ArchivedScreen {...handlers} />)
  expect(screen.queryByRole('button', { name: 'Delete all' })).toBeNull()
  expect(screen.getByText(/Update Ari on your computer/)).toBeTruthy()
})
