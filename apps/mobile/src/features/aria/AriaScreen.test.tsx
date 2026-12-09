// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AriaScreen } from './AriaScreen'

const app = vi.hoisted(() => ({
  connection: 'connected',
  aria: null as { id: string } | null,
  openAria: vi.fn<() => Promise<string>>(),
}))
vi.mock('../../lib/app-state', () => ({ useApp: () => app }))
vi.mock('../session/SessionScreen', () => ({
  SessionScreen: ({ sessionId, aria }: { sessionId: string; aria?: boolean }) => (
    <p>{`chat ${sessionId} ${aria === true ? 'as Aria' : 'as a session'}`}</p>
  ),
}))

const handlers = { onBack: vi.fn(), onOpenSession: vi.fn() }
beforeEach(() => {
  app.connection = 'connected'
  app.aria = null
  app.openAria.mockResolvedValue('started-chat')
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('Aria on the phone', () => {
  it('opens the chat the list already names, without asking the computer for one', async () => {
    app.aria = { id: 'live-chat' }
    render(<AriaScreen {...handlers} />)
    expect(await screen.findByText('chat live-chat as Aria')).toBeTruthy()
    expect(app.openAria).not.toHaveBeenCalled()
  })

  it('asks the computer to open her when she has no chat yet', async () => {
    render(<AriaScreen {...handlers} />)
    expect(screen.getByRole('status').textContent).toBe('Opening Aria…')
    expect(await screen.findByText('chat started-chat as Aria')).toBeTruthy()
    expect(app.openAria).toHaveBeenCalledOnce()
  })

  it('says why when the computer will not open her', async () => {
    app.openAria.mockRejectedValue(new Error('Aria is turned off on this computer.'))
    render(<AriaScreen {...handlers} />)
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Aria is turned off on this computer.',
    )
  })

  it('waits for the connection rather than failing while the computer is out of reach', () => {
    app.connection = 'reconnecting'
    render(<AriaScreen {...handlers} />)
    expect(screen.getByRole('status').textContent).toContain('Reconnect to reach Aria')
    expect(app.openAria).not.toHaveBeenCalled()
  })
})
