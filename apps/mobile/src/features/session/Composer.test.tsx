// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { outboxFor, resetOutboxes } from '../../lib/outbox'
import { heldPictures, holdPictures } from '../../lib/new-pictures'
import { Composer } from './Composer'
import { WorkingIndicator } from './WorkingIndicator'

const app = vi.hoisted(() => ({
  origin: 'https://phone.test',
  session: { deviceId: 'phone', send: vi.fn<() => Promise<unknown>>(), supports: () => true },
}))
vi.mock('../../lib/app-state', () => ({ useApp: () => app }))
beforeEach(() => {
  sessionStorage.clear()
  resetOutboxes()
  props.outbox = box()
  app.session.send.mockResolvedValue(undefined)
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})
const box = () => outboxFor(app.origin, 'phone', 'session')
const props = {
  outbox: box(),
  before: () => ({ messages: [], queued: [] }),
  sessionId: 'session',
  controls: null,
  disabled: false,
  onSent: async () => {},
  onError: vi.fn(),
}
it('takes one send at a time, and offers Stop only while a turn is running', async () => {
  let accepted: (() => void) | undefined
  app.session.send.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        accepted = resolve
      }),
  )
  const view = render(<Composer {...props} status="idle" />)
  fireEvent.change(screen.getByRole('textbox', { name: 'Message the agent' }), {
    target: { value: 'Build it' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
  expect(app.session.send).toHaveBeenCalledOnce()
  await act(async () => {
    accepted?.()
  })
  view.rerender(<Composer {...props} status="running" />)
  expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy()
  // A draft adds Send beside Stop; it never replaces it, and there is one way to send.
  fireEvent.change(screen.getByRole('textbox', { name: 'Message the agent' }), {
    target: { value: 'And test it' },
  })
  expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: /queue|steer/i })).toBeNull()
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
    accepted?.()
  })
  expect(app.session.send).toHaveBeenCalledTimes(2)
  view.rerender(<Composer {...props} status="idle" />)
  expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull()
})
it('hands a message to the chat at once, and lets the next one be typed meanwhile', async () => {
  let accepted: (() => void) | undefined
  app.session.send.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        accepted = resolve
      }),
  )
  render(<Composer {...props} status="idle" />)
  const field = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message the agent' })
  fireEvent.change(field, { target: { value: 'Build it' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
  // Before any answer: the words left the field and wait in the conversation.
  expect(field.value).toBe('')
  expect(box().entries()).toMatchObject([{ text: 'Build it', mode: 'send', state: 'sending' }])
  expect(field.disabled).toBe(false)
  await act(async () => {
    accepted?.()
  })
  expect(box().entries()).toMatchObject([{ state: 'accepted' }])
  expect(sessionStorage.length).toBe(0)
})
it('hands a refused message back to the field', async () => {
  const { RemoteError } = await import('../../lib/gateway-client')
  app.session.send.mockRejectedValueOnce(new RemoteError('access_revoked', 'Refused'))
  render(<Composer {...props} status="idle" />)
  const field = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message the agent' })
  fireEvent.change(field, { target: { value: 'Try this' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
  await waitFor(() => expect(field.value).toBe('Try this'))
  expect(props.onError).toHaveBeenCalledWith('Refused')
  expect(box().entries()).toEqual([])
})
it('settles a message whose composer has gone before the answer came', async () => {
  let accepted: (() => void) | undefined
  app.session.send.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        accepted = resolve
      }),
  )
  const view = render(<Composer {...props} status="idle" />)
  fireEvent.change(screen.getByRole('textbox', { name: 'Message the agent' }), {
    target: { value: 'Build it' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
  // An approval takes the composer's place, or the user goes back to Home.
  view.unmount()
  await act(async () => {
    accepted?.()
  })
  expect(box().entries()).toMatchObject([{ state: 'accepted' }])
  expect(sessionStorage.length).toBe(0)
})
it('gives refused words back as the draft when the composer has gone', async () => {
  const { RemoteError } = await import('../../lib/gateway-client')
  let refuse: ((error: Error) => void) | undefined
  app.session.send.mockImplementation(
    () =>
      new Promise<void>((_resolve, reject) => {
        refuse = reject
      }),
  )
  const view = render(<Composer {...props} status="idle" />)
  fireEvent.change(screen.getByRole('textbox', { name: 'Message the agent' }), {
    target: { value: 'Try this' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
  view.unmount()
  await act(async () => refuse?.(new RemoteError('access_revoked', 'Refused')))
  render(<Composer {...props} status="idle" />)
  expect(
    screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message the agent' }).value,
  ).toBe('Try this')
})
it('shows how long the agent has been working when it knows when the turn began', () => {
  vi.useFakeTimers()
  try {
    vi.setSystemTime(100_000)
    render(<WorkingIndicator since={100_000 - 65_000} />)
    expect(screen.getByRole('status', { name: 'Working' }).textContent).toBe('1:05')
    act(() => {
      vi.advanceTimersByTime(2000)
    })
    expect(screen.getByRole('status', { name: 'Working' }).textContent).toBe('1:07')
  } finally {
    vi.useRealTimers()
  }
})
it('takes over the pictures a new chat could not send with its first words', async () => {
  app.session.send.mockResolvedValue({ attachments: [{ id: 'pic', name: 'one.png' }] })
  holdPictures(app.origin, 'phone', 'session', [new File(['x'], 'one.png', { type: 'image/png' })])
  render(<Composer {...props} status="idle" />)
  expect(await screen.findByRole('button', { name: 'Remove one.png' })).toBeTruthy()
  expect(heldPictures(app.origin, 'phone', 'session')).toEqual([])
})
