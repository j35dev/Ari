// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Message } from '@ari/contracts/message'
import { readPending } from './draft'
import { RemoteError } from './gateway-client'
import { outboxFor, resetOutboxes, type Before, type Letter } from './outbox'

const letter: Letter = { text: 'Ship it', mode: 'send', attachmentIds: [] }
const empty: Before = { messages: [], queued: [] }
const said = (id: string, text: string): Message =>
  ({ id, role: 'user', parts: [{ type: 'text', text }] }) as unknown as Message
const lost = (): RemoteError => new RemoteError('unreachable', 'lost')
const accepted = { ok: true, result: { accepted: true } }

const send = vi.fn()
const query = vi.fn()
const session = { send, query } as unknown as Parameters<ReturnType<typeof outboxFor>['send']>[0]
const box = (): ReturnType<typeof outboxFor> => outboxFor('https://studio.example', 'phone', 'chat')
const states = (): string[] =>
  box()
    .entries()
    .map((entry) => entry.state)
const stored = (): string[] =>
  readPending('https://studio.example', 'phone', 'chat').map((entry) => entry.key)

beforeEach(() => {
  vi.useFakeTimers()
  sessionStorage.clear()
  resetOutboxes()
  send.mockReset().mockResolvedValue({ ok: true })
  query.mockReset().mockRejectedValue(new RemoteError('not_found', 'No such command', 404))
})
afterEach(() => void vi.useRealTimers())

describe('messages on their way', () => {
  it('writes a message down before it leaves and forgets it once it is accepted', async () => {
    send.mockImplementation(async (_command, key: string) => {
      expect(stored()).toEqual([key])
      return { ok: true }
    })
    expect(await box().send(session, letter, empty)).toEqual({ is: 'accepted' })
    expect(stored()).toEqual([])
    expect(states()).toEqual(['accepted'])
  })

  it('does not send what it could not write down', async () => {
    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('full')
    })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(await box().send(session, letter, empty)).toEqual({ is: 'unkept' })
    expect(send).not.toHaveBeenCalled()
    full.mockRestore()
  })

  it('settles a lost answer by itself, without sending again', async () => {
    send.mockRejectedValue(lost())
    query.mockRejectedValueOnce(lost()).mockResolvedValue(accepted)
    expect(await box().send(session, letter, empty)).toEqual({ is: 'open' })
    expect(states()).toEqual(['sending'])
    await vi.advanceTimersByTimeAsync(1000)
    expect(states()).toEqual(['accepted'])
    expect(query).toHaveBeenLastCalledWith('command.status', {
      idempotencyKey: send.mock.calls[0]?.[1] as unknown,
    })
    expect(send).toHaveBeenCalledOnce()
    expect(stored()).toEqual([])
  })

  it('says so when nobody can tell, keeps the message, and still never sends it again', async () => {
    send.mockRejectedValue(lost())
    const moved = vi.fn()
    box().onMoved = moved
    await box().send(session, letter, empty)
    expect(moved).toHaveBeenLastCalledWith('chat', true)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(states()).toEqual(['unconfirmed'])
    expect(moved).toHaveBeenLastCalledWith('chat', false)
    expect(send).toHaveBeenCalledOnce()
    // Reconnecting asks once more, and a late answer still counts.
    query.mockResolvedValue(accepted)
    box().resume(session)
    await vi.advanceTimersByTimeAsync(0)
    expect(states()).toEqual(['accepted'])
    expect(send).toHaveBeenCalledOnce()
  })

  it('hands the words back at once when the computer wrote down that it refused', async () => {
    send.mockRejectedValue(new RemoteError('conflict', 'A turn is already running.', 409))
    query.mockRejectedValue(new RemoteError('conflict', 'That command already failed.', 409))
    expect(await box().send(session, letter, empty)).toEqual({
      is: 'refused',
      reason: 'A turn is already running.',
    })
    expect(box().entries()).toEqual([])
    expect(stored()).toEqual([])
  })

  it('takes the chat itself as proof, but not an older message with the same words', async () => {
    send.mockRejectedValue(lost())
    const before = [said('m1', 'Ship it')]
    await box().send(session, letter, { messages: before, queued: [] })
    box().seen(before, [])
    expect(states()).toEqual(['sending'])
    box().seen([...before, said('m2', 'Ship it')], [])
    expect(box().entries()).toEqual([])
    expect(stored()).toEqual([])
  })

  it('takes the queue as proof, but not a twin that was there before', async () => {
    send.mockRejectedValue(lost())
    const twin = { text: 'Ship it', attachments: [] }
    await box().send(session, { ...letter, mode: 'queue' }, { messages: [], queued: [twin] })
    box().seen([], [twin])
    expect(states()).toEqual(['sending'])
    box().seen([], [twin, twin])
    expect(box().entries()).toEqual([])
  })

  it('lets the next message leave while an earlier one is unconfirmed', async () => {
    send.mockRejectedValueOnce(lost())
    await box().send(session, letter, empty)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(await box().send(session, { ...letter, text: 'Then rest' }, empty)).toEqual({
      is: 'accepted',
    })
    expect(states()).toEqual(['unconfirmed', 'accepted'])
    expect(stored()).toHaveLength(1)
  })

  it('looks for a message a reload left behind', async () => {
    send.mockRejectedValue(lost())
    query.mockRejectedValue(lost())
    await box().send(session, letter, empty)
    const key = send.mock.calls[0]?.[1] as string
    resetOutboxes()
    expect(states()).toEqual(['sending'])
    query.mockReset().mockResolvedValue(accepted)
    box().resume(session)
    await vi.advanceTimersByTimeAsync(0)
    expect(query).toHaveBeenCalledWith('command.status', { idempotencyKey: key })
    expect(states()).toEqual(['accepted'])
    expect(send).toHaveBeenCalledOnce()
  })
})
