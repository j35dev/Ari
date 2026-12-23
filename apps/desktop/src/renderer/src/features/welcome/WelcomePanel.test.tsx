import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { WelcomePanel } from './WelcomePanel'

describe('WelcomePanel', () => {
  it('starts a session from under its button', () => {
    const onCreateSession = vi.fn()
    render(<WelcomePanel onCreateSession={onCreateSession} />)
    fireEvent.click(screen.getByRole('button', { name: 'Start a new session' }))
    expect(onCreateSession).toHaveBeenCalledWith(
      expect.objectContaining({ x: expect.any(Number), y: expect.any(Number) }),
    )
  })

  it('waits while a session is starting', () => {
    render(<WelcomePanel onCreateSession={() => undefined} startPending />)
    expect(screen.getByRole('button', { name: 'Start a new session' })).toBeDisabled()
  })

  it('names the platform’s modifier key, never "Mod"', () => {
    render(<WelcomePanel onCreateSession={() => undefined} />)
    const mod = /mac|iphone|ipad|ipod/i.test(navigator.platform) ? 'Cmd' : 'Ctrl'
    expect(screen.getByText(`${mod}+N`)).toBeInTheDocument()
  })
})
