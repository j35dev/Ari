import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ToastProvider } from '@ari/ui/toast'
import { beforeEach, expect, it, vi } from 'vitest'
import type { CustomFrontend, FrontendLibraryEvent } from '@ari/contracts/frontends'
import { adoptFrontends, useFrontendNotices } from '../frontends'
import { FrontendLibrary } from './FrontendLibrary'

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('../../lib/rpc', () => ({ rpc: { invoke, subscribe: vi.fn(() => () => undefined) } }))

const mine: CustomFrontend = {
  id: 'mine',
  name: 'Mine',
  build: 'mine-1',
  ariVersion: '1.0.0',
  updatedAt: 1,
  problem: null,
}
const library = (over: Partial<FrontendLibraryEvent> = {}): FrontendLibraryEvent => ({
  active: 'mine',
  ariVersion: '1.0.0',
  frontends: [mine],
  ...over,
})

beforeEach(() => {
  localStorage.clear()
  invoke.mockReset().mockResolvedValue(library())
})

it('switches between the user’s frontend and Ari’s own window', async () => {
  const user = userEvent.setup()
  render(<FrontendLibrary />)
  // The section loads its own list.
  expect(await screen.findByText('Active')).toBeInTheDocument()

  invoke.mockResolvedValue(library({ active: null }))
  await user.click(screen.getByRole('button', { name: 'Use Ari’s own window' }))
  expect(invoke).toHaveBeenCalledWith('frontend.select', { id: null })
  await user.click(await screen.findByRole('button', { name: 'Use' }))
  expect(invoke).toHaveBeenCalledWith('frontend.select', { id: 'mine' })
})

it('deletes only on a second press, and says why one was taken out', async () => {
  const user = userEvent.setup()
  render(<FrontendLibrary />)
  act(() =>
    adoptFrontends(library({ active: null, frontends: [{ ...mine, problem: 'It crashed.' }] })),
  )
  expect(screen.getByText(/Taken out of the window. It crashed./)).toBeInTheDocument()

  invoke.mockClear()
  await user.click(screen.getByRole('button', { name: 'Remove Mine' }))
  expect(invoke).not.toHaveBeenCalled()
  await user.click(screen.getByRole('button', { name: 'Delete' }))
  expect(invoke).toHaveBeenCalledWith('frontend.remove', { id: 'mine' })
})

it('says once when Ari has moved on from under a frontend', () => {
  const Notices = () => {
    useFrontendNotices()
    return null
  }
  const app = (
    <ToastProvider>
      <Notices />
    </ToastProvider>
  )
  act(() => adoptFrontends(library({ ariVersion: '1.1.0' })))
  const first = render(app)
  expect(screen.getByText(/was made for Ari 1.0.0/)).toBeInTheDocument()
  first.unmount()
  render(app)
  expect(screen.queryByText(/was made for Ari 1.0.0/)).toBeNull()
})
