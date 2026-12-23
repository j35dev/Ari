import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BotDetails } from '../bot-details'
import { viewFixture } from '../test-fixtures'
import { BotPanel } from './BotPanel'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('../../../lib/rpc', () => ({ rpc: { invoke, subscribe: () => () => undefined } }))

const done = async () => true
const details: BotDetails = {
  routines: [],
  facts: [],
  runs: [],
  error: null,
  busy: false,
  saveRoutine: done,
  setRoutineEnabled: done,
  removeRoutine: done,
  runRoutine: done,
  addFact: done,
  removeFact: done,
}

const shot = {
  url: 'ari-shared-file://f/t/home.png',
  name: 'home.png',
  path: 'C:/bots/scout/home.png',
  size: 2048,
  modifiedAt: 1,
}

beforeEach(() => {
  invoke.mockReset()
  invoke.mockResolvedValue([])
})

describe('BotPanel', () => {
  it('resizes from its handle and keeps the width for the next bot', () => {
    localStorage.clear()
    const props = {
      view: viewFixture(),
      details,
      needsYou: [],
      projectNameOf: () => null,
      onOpenSession: () => undefined,
      onOpenProfile: () => undefined,
    }
    const first = render(<BotPanel {...props} />)
    const panel = () => screen.getByRole('complementary')
    expect(panel()).toHaveStyle({ width: '380px' })
    // Docked right: moving the handle left makes the panel wider.
    fireEvent.keyDown(screen.getByRole('separator', { name: 'Resize panel' }), { key: 'ArrowLeft' })
    expect(panel()).toHaveStyle({ width: '396px' })
    first.unmount()

    render(<BotPanel {...props} />)
    expect(panel()).toHaveStyle({ width: '396px' })
    fireEvent.doubleClick(screen.getByRole('separator', { name: 'Resize panel' }))
    expect(panel()).toHaveStyle({ width: '380px' })
  })

  it('shows a file opened from the chat in its own Preview tab', async () => {
    const props = {
      view: viewFixture(),
      details,
      needsYou: [],
      projectNameOf: () => null,
      onOpenSession: () => undefined,
      onOpenProfile: () => undefined,
    }
    const { rerender } = render(<BotPanel {...props} />)
    expect(screen.queryByRole('tab', { name: 'Preview' })).toBeNull()

    rerender(<BotPanel {...props} preview={shot} />)
    expect(screen.getByRole('tab', { name: 'Preview' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('img', { name: 'home' })).toHaveAttribute('src', shot.url)

    await userEvent.click(screen.getByRole('tab', { name: 'Overview' }))
    expect(screen.queryByRole('img', { name: 'home' })).toBeNull()
    // A newer file brings the preview forward again.
    rerender(<BotPanel {...props} preview={{ ...shot, modifiedAt: 2 }} />)
    expect(screen.getByRole('tab', { name: 'Preview' })).toHaveAttribute('aria-selected', 'true')
  })
})
