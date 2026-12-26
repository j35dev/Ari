// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { computerAddress } from '../../lib/computers'
import { PairScreen } from './PairScreen'

const app = vi.hoisted(() => ({
  connection: 'unpaired',
  session: null,
  error: null,
  addComputer: vi.fn<(address: string) => void>(),
}))
vi.mock('../../lib/app-state', () => ({ useApp: () => app }))
vi.mock('../computers/ComputerSwitcher', () => ({ ComputerButton: () => null }))
beforeEach(() => {
  app.addComputer.mockImplementation((address) => {
    computerAddress(address)
  })
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

it('uses the computer switcher for the complete private destination', () => {
  const address = 'https://studio.tailnet.ts.net:8443/#pair=invitation'
  render(<PairScreen invitationId={null} onInvitation={vi.fn()} />)
  fireEvent.click(screen.getByText('Already have your computer’s link?'))
  fireEvent.change(screen.getByRole('textbox', { name: 'Your computer’s link' }), {
    target: { value: address },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Open' }))
  expect(app.addComputer).toHaveBeenCalledExactlyOnceWith(address)
  expect(screen.queryByRole('alert')).toBeNull()
})

it('shows the common destination-policy error for a refused address', () => {
  render(<PairScreen invitationId={null} onInvitation={vi.fn()} />)
  fireEvent.click(screen.getByText('Already have your computer’s link?'))
  fireEvent.change(screen.getByRole('textbox', { name: 'Your computer’s link' }), {
    target: { value: 'https://external.example/' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Open' }))
  expect(screen.getByRole('alert')).toBeTruthy()
})
