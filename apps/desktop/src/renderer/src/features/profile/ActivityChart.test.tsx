import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { ActivityChart, levels, streaks } from './ActivityChart'

describe('ActivityChart', () => {
  it('splits busy days into quarters, so one huge day does not wash out the rest', () => {
    const level = levels([0, 1, 2, 3, 4, 5, 6, 7, 400])
    expect([0, 1, 3, 5, 7, 400].map(level)).toEqual([0, 1, 1, 2, 3, 4])
    expect(levels([2])(2)).toBe(4)
  })

  it('counts a streak up to today, or yesterday while today is still quiet', () => {
    const today = new Date(2026, 11, 19)
    const busy = new Set(['2026-12-14', '2026-12-16', '2026-12-17', '2026-12-18'])
    expect(streaks(busy, today)).toEqual({ current: 3, best: 3 })
    expect(streaks(new Set(['2026-12-10']), today)).toEqual({ current: 0, best: 1 })
  })

  it('sums the year and names a day when it is pointed at', async () => {
    const user = userEvent.setup()
    const { container } = render(
      <ActivityChart
        today={new Date(2026, 11, 19)}
        noun={['thing', 'things']}
        days={[
          {
            date: '2026-12-18',
            total: 5,
            parts: [
              ['prompts', 4],
              ['sessions', 1],
            ],
          },
          { date: '2025-01-01', total: 9, parts: [['prompts', 9]] },
        ]}
      />,
    )
    // A day from before the year shown is left out.
    expect(screen.getByRole('img', { name: '5 things in the last year' })).toBeInTheDocument()
    expect(screen.getByText(/Busiest day/)).toBeInTheDocument()
    const days = container.querySelectorAll('svg[role=img] g')
    expect(days.length).toBeGreaterThan(360)
    await user.hover(days[days.length - 2] as Element)
    expect(screen.getByText(/4 prompts, 1 sessions/)).toBeInTheDocument()
  })
})
