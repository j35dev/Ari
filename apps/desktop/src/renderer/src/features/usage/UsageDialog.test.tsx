import { render, screen, waitFor } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import type { RpcResults } from '@ari/contracts/rpc'

type Result = RpcResults['usage.ccusage']
const { invoke } = vi.hoisted(() => ({
  invoke: vi.fn<(method: string, params: { saved?: boolean }) => Promise<Result>>(),
}))
vi.mock('../../lib/rpc', () => ({ rpc: { invoke } }))
import { UsageDialog } from './UsageDialog'

const report = (cost: number, at: number): Result => ({
  ok: true,
  output: JSON.stringify({
    daily: [{ period: new Date().toISOString().slice(0, 10), totalCost: cost }],
  }),
  error: null,
  at,
})
const none: Result = { ok: false, output: '', error: null, at: null }

let saved: Result
let finish: (result: Result) => void
beforeEach(() => {
  saved = none
  invoke.mockReset().mockImplementation((_method, params) =>
    params.saved ? Promise.resolve(saved) : new Promise((resolve) => (finish = resolve)),
  )
})

it('shows the saved report with its age while the current one loads', async () => {
  saved = report(12.34, Date.now() - 3 * 60 * 60_000)
  render(<UsageDialog open onOpenChange={() => {}} />)

  expect(await screen.findByText('$12.34')).toBeInTheDocument()
  expect(screen.getByText(/Updated 3h ago/)).toHaveTextContent('Updating…')

  finish(report(56.78, Date.now()))
  expect(await screen.findByText('$56.78')).toBeInTheDocument()
  expect(screen.queryByText('$12.34')).toBeNull()
  await waitFor(() =>
    expect(screen.getByText(/Updated just now/)).not.toHaveTextContent('Updating…'),
  )
})

it('shows a loading state, not an error, when nothing is saved yet', async () => {
  render(<UsageDialog open onOpenChange={() => {}} />)
  await waitFor(() => expect(invoke).toHaveBeenCalledTimes(2))
  expect(screen.getByRole('status', { name: 'Loading usage' })).toBeInTheDocument()
  expect(screen.getByText(/The first time can take a while/)).toBeInTheDocument()
  expect(screen.queryByRole('alert')).toBeNull()

  finish(report(56.78, Date.now()))
  expect(await screen.findByText('$56.78')).toBeInTheDocument()
  expect(screen.queryByText(/The first time/)).toBeNull()
})

it('keeps the saved numbers and their age when the update fails', async () => {
  saved = report(12.34, Date.now() - 2 * 24 * 60 * 60_000)
  render(<UsageDialog open onOpenChange={() => {}} />)
  await screen.findByText('$12.34')

  finish({ ok: false, output: '', error: 'Could not read local usage.', at: null })
  expect(await screen.findByRole('alert')).toHaveTextContent('Showing the last report.')
  expect(screen.getByText('$12.34')).toBeInTheDocument()
  expect(screen.getByText(/Updated 2d ago/)).not.toHaveTextContent('Updating…')
  expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument()
})
