import { afterEach, describe, expect, it, vi } from 'vitest'
import { RemoteError } from './gateway-client'
import { TerminalWriter } from './terminal-writer'
afterEach(() => vi.useRealTimers())

describe('terminal input', () => {
  it('batches keystrokes in order and splits bounded writes', async () => {
    vi.useFakeTimers()
    const send = vi.fn().mockResolvedValue(undefined)
    const writer = new TerminalWriter(send, vi.fn(), vi.fn())
    const first = writer.write('git ')
    const second = writer.write('status\r')
    await vi.advanceTimersByTimeAsync(80)
    await Promise.all([first, second])
    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0]?.[0]).toBe('git status\r')
    const large = writer.write('x'.repeat(17000))
    await vi.advanceTimersByTimeAsync(80)
    await large
    expect(send.mock.calls.slice(1).map((args) => (args[0] as string).length)).toEqual([16384, 616])
    writer.dispose()
  })
  it('finds out by itself whether input ran when its answer is lost, and goes on', async () => {
    vi.useFakeTimers()
    const send = vi.fn().mockRejectedValueOnce(new Error('lost')).mockResolvedValue(undefined)
    const find = vi.fn().mockResolvedValue({ is: 'done', result: {} })
    const blocked = vi.fn()
    const writer = new TerminalWriter(send, blocked, find)
    const first = writer.write('npm test\r')
    await vi.advanceTimersByTimeAsync(80)
    await first
    expect(find).toHaveBeenCalledExactlyOnceWith(send.mock.calls[0]?.[1], expect.anything())
    const second = writer.write('ls\r')
    await vi.advanceTimersByTimeAsync(80)
    await second
    expect(send.mock.calls.map((args) => args[0] as string)).toEqual(['npm test\r', 'ls\r'])
    expect(blocked).not.toHaveBeenCalled()
    writer.dispose()
  })
  it('sends nothing more until the user goes on when nobody can say, and never the same input twice', async () => {
    vi.useFakeTimers()
    let answer!: (outcome: { is: 'unknown' }) => void
    const send = vi.fn().mockRejectedValueOnce(new Error('lost')).mockResolvedValue(undefined)
    const find = vi.fn(() => new Promise<{ is: 'unknown' }>((resolve) => (answer = resolve)))
    const blocked = vi.fn()
    const writer = new TerminalWriter(send, blocked, find)
    const failed = [writer.write('cd build\r')]
    await vi.advanceTimersByTimeAsync(80)
    // Typed while the answer is being looked for: it only made sense after the first.
    failed.push(writer.write('rm file\r'))
    const results = Promise.allSettled(failed)
    await vi.advanceTimersByTimeAsync(1000)
    answer({ is: 'unknown' })
    expect((await results).map((entry) => entry.status)).toEqual(['rejected', 'rejected'])
    expect(blocked).toHaveBeenCalledOnce()
    await expect(writer.write('ls\r')).rejects.toThrow('Go on')
    expect(send).toHaveBeenCalledOnce()
    writer.goOn()
    const next = writer.write('ls\r')
    await vi.advanceTimersByTimeAsync(80)
    await next
    expect(send.mock.calls.map((args) => args[0] as string)).toEqual(['cd build\r', 'ls\r'])
    writer.dispose()
  })
  it('reports refused input without stopping the terminal', async () => {
    vi.useFakeTimers()
    const send = vi
      .fn()
      .mockRejectedValueOnce(new RemoteError('not_found', 'Terminal gone'))
      .mockResolvedValue(undefined)
    const find = vi.fn()
    const writer = new TerminalWriter(send, vi.fn(), find)
    const refused = expect(writer.write('ls\r')).rejects.toThrow('Terminal gone')
    await vi.advanceTimersByTimeAsync(80)
    await refused
    expect(find).not.toHaveBeenCalled()
    const next = writer.write('ls\r')
    await vi.advanceTimersByTimeAsync(80)
    await next
    writer.dispose()
  })
})
