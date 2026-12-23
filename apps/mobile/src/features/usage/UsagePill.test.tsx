// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { UsagePill } from './UsagePill'

const query = vi.fn()
let offered = true
let origin = ''
vi.mock('../../lib/app-state', () => ({
  useApp: () => ({
    session: { supports: () => offered, query },
    catalog: { defaults: { driverKind: 'codex' }, providers: [] },
    connection: 'connected',
    origin,
  }),
}))
vi.mock('./UsageSheet', () => ({
  UsageSheet: ({ current }: { current?: string }) => <div role="dialog">{current}</div>,
}))
let computer = 0
beforeEach(() => {
  offered = true
  origin = `computer-${++computer}`
  query.mockReset().mockResolvedValue({
    driverKind: 'codex',
    status: 'ready',
    windows: [{ id: 'five_hour', label: '5-hour limit', usedPercent: 78 }],
  })
})
afterEach(cleanup)

it('shows how much of the default agent’s limit is used and opens every limit', async () => {
  render(<UsagePill active />)
  const pill = await screen.findByRole('button', { name: 'Usage: Codex, 78% of 5-hour limit used' })
  expect(pill.textContent).toBe('78%')
  expect(query).toHaveBeenCalledExactlyOnceWith('usage.allowance', { driverKind: 'codex' })
  fireEvent.click(pill)
  expect((await screen.findByRole('dialog')).textContent).toBe('codex')
  expect(pill.textContent).toBe('78%')
})

it('does not ask the computer while Home is behind another screen', async () => {
  render(<UsagePill active={false} />)
  await act(async () => {})
  expect(query).not.toHaveBeenCalled()
  expect(screen.getByRole('button', { name: 'Usage' })).toBeTruthy()
})

it('is absent where the computer cannot say', () => {
  offered = false
  const { container } = render(<UsagePill active />)
  expect(container.childElementCount).toBe(0)
})
