import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import {
  ContextMeter,
  SessionStatusCapsule,
  contextTone,
  formatCompactTokens,
  type SessionStatusCapsuleProps,
} from './SessionStatusCapsule'

const TYPICAL: SessionStatusCapsuleProps = {
  machine: 'Studio',
  branch: 'feature/tabs',
  additions: 128,
  deletions: 14,
  inputTokens: 37_900,
  cachedInputTokens: 21_000,
  outputTokens: 12_400,
  hidden: false,
}

function renderTab(overrides: Partial<SessionStatusCapsuleProps> = {}) {
  return render(<SessionStatusCapsule {...TYPICAL} {...overrides} />)
}

describe('SessionStatusCapsule', () => {
  it('reads the branch, uncommitted lines, session tokens and cache share', () => {
    renderTab()

    expect(screen.getByTitle('feature/tabs')).toHaveTextContent('feature/tabs')
    expect(screen.getByTitle('Uncommitted: 128 lines added, 14 removed')).toHaveTextContent(
      '+128−14',
    )
    expect(
      screen.getByTitle('Input tokens this session: 37,900 (21,000 read from cache)'),
    ).toHaveTextContent('↑ 37.9K')
    expect(screen.getByTitle('Output tokens this session: 12,400')).toHaveTextContent('↓ 12.4K')
    expect(screen.getByText('55% cached')).toBeInTheDocument()
  })

  it('names the computer running the session, when it is given one', () => {
    renderTab()
    expect(screen.getByTitle('Running on Studio')).toHaveTextContent('Studio')
    renderTab({ machine: null, branch: null })
    expect(screen.getAllByTitle(/^Running on/)).toHaveLength(1)
  })

  it('carries no turn count or turn latency', () => {
    renderTab()
    expect(screen.queryByText(/turn/)).not.toBeInTheDocument()
    expect(screen.queryByText(/\d+(\.\d)?s$/)).not.toBeInTheDocument()
  })

  it('leaves line counts out when nothing is uncommitted or the summary has none', () => {
    renderTab({ additions: 0, deletions: 0 })
    expect(screen.queryByTitle(/Uncommitted/)).not.toBeInTheDocument()
    renderTab({ additions: undefined, deletions: undefined })
    expect(screen.queryByTitle(/Uncommitted/)).not.toBeInTheDocument()
  })

  it('leaves token totals and the cache share out when the agent reports none', () => {
    renderTab({ inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 })
    expect(screen.queryByText(/↑|↓/)).not.toBeInTheDocument()
    expect(screen.queryByText(/cached/)).not.toBeInTheDocument()
    expect(screen.getByTitle('feature/tabs')).toBeInTheDocument()
  })

  it('holds its height with nothing to say yet, and is absent on the welcome canvas', () => {
    const { container } = renderTab({
      machine: null,
      branch: null,
      additions: undefined,
      deletions: undefined,
      inputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 0,
    })
    expect(container).toHaveTextContent('')
    expect(container.firstChild).toHaveClass('h-8')
    const { container: welcome } = renderTab({ hidden: true })
    expect(welcome.firstChild).toBeNull()
  })
})

describe('context meter', () => {
  it('turns amber at 75% and red at 90% of the window', () => {
    expect(contextTone(74)).toBe('accent')
    expect(contextTone(75)).toBe('warning')
    expect(contextTone(89)).toBe('warning')
    expect(contextTone(90)).toBe('danger')
    expect(contextTone(100)).toBe('danger')
    expect(contextTone(null)).toBe('accent')
  })

  it('draws the ring alone, with the counts in its name', () => {
    render(<ContextMeter used={37_900} contextWindow={200_000} />)
    const meter = screen.getByRole('img', { name: 'Context: 37.9K of 200K tokens (19%)' })
    expect(meter).toHaveAttribute('title', 'Context: 37.9K of 200K tokens (19%)')
    expect(meter.textContent).toBe('')
  })

  it('fills by proportion and clamps an over-full window', () => {
    const fillOf = (root: HTMLElement) =>
      root
        .querySelector<HTMLElement>('.ari-status-capsule-fill')
        ?.style.getPropertyValue('--ari-context-fill')
    const { container } = render(<ContextMeter used={50_000} contextWindow={200_000} />)
    expect(fillOf(container)).toBe('25')
    const { container: over } = render(<ContextMeter used={400_000} contextWindow={200_000} />)
    expect(fillOf(over)).toBe('100')
  })

  it('tones the ring only once the window is nearly full', () => {
    const toneOf = (used: number) =>
      render(<ContextMeter used={used} contextWindow={100} />)
        .container.querySelector('.ari-status-capsule-fill')
        ?.getAttribute('data-tone')
    expect(toneOf(74)).toBeNull()
    expect(toneOf(75)).toBe('warning')
    expect(toneOf(90)).toBe('danger')
  })

  it('shows the used count, not a ring, without a window to fill', () => {
    const { container } = render(<ContextMeter used={33_587} contextWindow={null} />)
    expect(container.querySelector('.ari-status-capsule-fill')).toBeNull()
    expect(screen.getByRole('img', { name: 'Context: 33.6K tokens' })).toHaveTextContent('33.6K')
  })
})

describe('status formatting', () => {
  it('formats compact token counts', () => {
    expect(formatCompactTokens(999)).toBe('999')
    expect(formatCompactTokens(12_500)).toBe('12.5K')
    expect(formatCompactTokens(200_000)).toBe('200K')
    expect(formatCompactTokens(999_960)).toBe('1M')
    expect(formatCompactTokens(3_412_900)).toBe('3.4M')
  })
})
