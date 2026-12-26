import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { SessionActivityMark } from './SessionActivityMark'

describe('SessionActivityMark', () => {
  it('announces queued with a quiet ring, then starts folding on execution', () => {
    const { container, rerender } = render(
      <SessionActivityMark activity={{ phase: 'queued', startedAt: null }} />,
    )
    expect(screen.getByRole('status', { name: 'Queued' })).toHaveAttribute('title', 'Queued')
    expect(container.querySelector('[data-fold]')).toBeNull()
    rerender(<SessionActivityMark activity={{ phase: 'working', startedAt: 100 }} />)
    expect(screen.queryByRole('status', { name: 'Queued' })).not.toBeInTheDocument()
    expect(container.querySelector('[data-fold="steady"]')).not.toBeNull()
  })

  it('announces turn complete and turn failed', () => {
    const { rerender } = render(
      <SessionActivityMark activity={{ phase: 'done', startedAt: null, settledAt: Date.now() }} />,
    )
    expect(screen.getByRole('status', { name: 'Turn complete' })).toBeInTheDocument()
    rerender(
      <SessionActivityMark activity={{ phase: 'error', startedAt: null, settledAt: Date.now() }} />,
    )
    expect(screen.getByRole('status', { name: 'Turn failed' })).toBeInTheDocument()
  })
})
