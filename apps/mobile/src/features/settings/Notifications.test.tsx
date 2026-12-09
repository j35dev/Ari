// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NotificationsCard } from './Notifications'

const app = vi.hoisted(() => ({
  origin: 'https://desk.tailnet.example',
  session: { deviceId: 'dev_phone', supports: (_op: string) => true },
}))
const push = vi.hoisted(() => ({
  pushUnavailableReason: vi.fn<() => string | null>(),
  pushEnabled: vi.fn<() => Promise<boolean>>(),
  enablePush: vi.fn<() => Promise<void>>(),
  disablePush: vi.fn<() => Promise<void>>(),
  syncPush: vi.fn<() => Promise<void>>(),
}))
vi.mock('../../lib/app-state', () => ({ useApp: () => app }))
vi.mock('../../lib/push', () => push)

beforeEach(() => {
  push.pushUnavailableReason.mockReturnValue(null)
  push.pushEnabled.mockResolvedValue(false)
  push.enablePush.mockResolvedValue(undefined)
  push.disablePush.mockResolvedValue(undefined)
  push.syncPush.mockResolvedValue(undefined)
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

const toggle = (): HTMLButtonElement => screen.getByRole('switch', { name: 'Notifications' })

describe('notifications card', () => {
  it('is off until the person turns it on, and then says so', async () => {
    render(<NotificationsCard />)
    expect(screen.getByText('Notifications')).toBeTruthy()
    await waitFor(() => expect(push.pushEnabled).toHaveBeenCalled())
    expect(toggle().getAttribute('aria-checked')).toBe('false')
    fireEvent.click(toggle())
    await waitFor(() => expect(toggle().getAttribute('aria-checked')).toBe('true'))
    expect(push.enablePush).toHaveBeenCalledWith(app.origin, app.session)
    fireEvent.click(toggle())
    await waitFor(() => expect(toggle().getAttribute('aria-checked')).toBe('false'))
    expect(push.disablePush).toHaveBeenCalledWith(app.origin, app.session)
  })

  it('reads on for a phone that already opted in, after re-filing its subscription', async () => {
    push.pushEnabled.mockResolvedValue(true)
    render(<NotificationsCard />)
    await waitFor(() => expect(toggle().getAttribute('aria-checked')).toBe('true'))
    expect(push.syncPush.mock.invocationCallOrder[0]).toBeLessThan(
      push.pushEnabled.mock.invocationCallOrder[0]!,
    )
  })

  it.each([
    'Add Ari to your home screen first',
    'Blocked in browser settings',
    'This connection does not support notifications',
  ])('says "%s" and keeps the switch locked', async (reason) => {
    push.pushUnavailableReason.mockReturnValue(reason)
    render(<NotificationsCard />)
    expect(screen.getByText(reason)).toBeTruthy()
    await waitFor(() => expect(push.pushEnabled).toHaveBeenCalled())
    expect(toggle().disabled).toBe(true)
    fireEvent.click(toggle())
    expect(push.enablePush).not.toHaveBeenCalled()
  })

  it('can still be turned off after it became unavailable', async () => {
    push.pushUnavailableReason.mockReturnValue('This connection does not support notifications')
    push.pushEnabled.mockResolvedValue(true)
    render(<NotificationsCard />)
    await waitFor(() => expect(toggle().getAttribute('aria-checked')).toBe('true'))
    expect(toggle().disabled).toBe(false)
    fireEvent.click(toggle())
    await waitFor(() => expect(push.disablePush).toHaveBeenCalled())
  })

  it('shows why turning it on failed and stays off', async () => {
    push.enablePush.mockRejectedValue(new Error('Notifications were not allowed'))
    render(<NotificationsCard />)
    await waitFor(() => expect(push.pushEnabled).toHaveBeenCalled())
    fireEvent.click(toggle())
    expect((await screen.findByRole('alert')).textContent).toBe('Notifications were not allowed')
    expect(toggle().getAttribute('aria-checked')).toBe('false')
  })
})
