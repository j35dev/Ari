// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { outcomeOf, PATIENCE_MS, type Asker } from './command-outcome'
import { RemoteError } from './gateway-client'

const done = { ok: true, result: { accepted: true } }
const session = (query: ReturnType<typeof vi.fn>): Asker => ({ query }) as unknown as Asker

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

describe('finding out what became of a command', () => {
  it('asks at once, under the key it was sent with', async () => {
    const query = vi.fn().mockResolvedValue(done)
    expect(await outcomeOf(session(query), 'original')).toEqual({ is: 'done', result: done })
    expect(query).toHaveBeenCalledExactlyOnceWith('command.status', { idempotencyKey: 'original' })
  })

  it.each([
    null,
    {},
    { ok: false, result: {} },
    { ok: true },
    { ok: true, result: null },
    { ok: true, result: 'corrupt' },
    new RemoteError('not_found', 'No such command', 404),
    new RemoteError('conflict', 'That command cannot be replayed.', 409),
    new RemoteError('access_revoked', 'Not yours', 403),
  ])('never takes silence for a refusal, and gives up after a while: %j', async (answer) => {
    const query = vi.fn()
    if (answer instanceof Error) query.mockRejectedValue(answer)
    else query.mockResolvedValue(answer)
    const settled = vi.fn()
    void outcomeOf(session(query), 'original').then(settled)
    await vi.advanceTimersByTimeAsync(PATIENCE_MS - 1000)
    expect(settled).not.toHaveBeenCalled()
    expect(query.mock.calls.length).toBeGreaterThan(3)
    await vi.advanceTimersByTimeAsync(8000)
    expect(settled).toHaveBeenCalledWith({ is: 'unknown' })
  })

  it('tells a command that was turned away from one still running', async () => {
    const query = vi
      .fn()
      .mockRejectedValueOnce(new RemoteError('conflict', 'That command is still running.', 409))
      .mockRejectedValue(new RemoteError('conflict', 'That command already failed.', 409))
    const outcome = outcomeOf(session(query), 'original')
    await vi.advanceTimersByTimeAsync(1000)
    expect(await outcome).toEqual({ is: 'refused' })
  })

  it('does not count the time a computer could not be reached, and asks as soon as it can', async () => {
    let online = (): void => {}
    const query = vi.fn().mockResolvedValue(done)
    const asker = {
      usable: false,
      query,
      watch: (watcher: () => void) => {
        online = watcher
        return () => {}
      },
    }
    const settled = vi.fn()
    void outcomeOf(asker as unknown as Asker, 'original').then(settled)
    await vi.advanceTimersByTimeAsync(PATIENCE_MS * 10)
    expect(settled).not.toHaveBeenCalled()
    expect(query).not.toHaveBeenCalled()
    asker.usable = true
    online()
    await vi.advanceTimersByTimeAsync(0)
    expect(settled).toHaveBeenCalledWith({ is: 'done', result: done })
  })

  it('asks again the moment the app is back on screen', async () => {
    const query = vi.fn().mockRejectedValue(new RemoteError('unreachable', 'asleep'))
    void outcomeOf(session(query), 'original')
    await vi.advanceTimersByTimeAsync(10_000)
    const before = query.mock.calls.length
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(0)
    expect(query).toHaveBeenCalledTimes(before + 1)
  })
})
