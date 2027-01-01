// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { parseSshAddress } from './ssh-address'
import { retryRefused } from './ssh-retry'
import { SshError, sshFailure } from './ssh-tunnel'

const failure = (stderr: string, code = 255, stdout = '') =>
  sshFailure(parseSshAddress('ssh://box'), { code, stdout, stderr })
const refused = failure('Connection closed by UNKNOWN port 65535')

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

it('tries again while the computer wakes up', async () => {
  const attempt = vi.fn(async () => 'in')
  attempt.mockRejectedValueOnce(refused)
  attempt.mockRejectedValueOnce(failure('', 1, '{"error":{"code":"gateway_unavailable"}}'))
  const onRefused = vi.fn()
  const done = retryRefused(attempt, { signal: new AbortController().signal, onRefused })
  await vi.advanceTimersByTimeAsync(10_000)
  await expect(done).resolves.toBe('in')
  expect(attempt).toHaveBeenCalledTimes(3)
  expect(onRefused).toHaveBeenCalledTimes(2)
})

it.each([
  ['sign_in', failure('Permission denied (publickey).')],
  ['host_key', failure('Host key verification failed.')],
  ['other', failure('ssh: Could not resolve hostname box: No such host is known.')],
  ['other', failure('ssh: Could not resolve hostname box: Name or service not known')],
  ['other', failure('sh: ari: not found', 127)],
  ['host_not_running', failure('', 1, '{"error":{"code":"host_not_running"}}')],
])('does not repeat %s', async (reason, error) => {
  expect(error.reason).toBe(reason)
  const attempt = vi.fn(async () => Promise.reject(error))
  const onRefused = vi.fn()
  await expect(
    retryRefused(attempt, { signal: new AbortController().signal, onRefused }),
  ).rejects.toBe(error)
  expect(attempt).toHaveBeenCalledTimes(1)
  expect(onRefused).not.toHaveBeenCalled()
})

it('says that a name was not found, but waits out a name server that is away', () => {
  expect(failure('ssh: Could not resolve hostname box: No such host is known.').message).toMatch(
    /does not know the name.*spelling/,
  )
  expect(
    failure('ssh: Could not resolve hostname box: Temporary failure in name resolution').reason,
  ).toBe('no_answer')
  expect(failure('', 1).reason).toBe('not_ready')
})

it('stops at the time limit with the last failure', async () => {
  const attempt = vi.fn(async () => Promise.reject(refused))
  const done = retryRefused(attempt, { signal: new AbortController().signal, limitMs: 10_000 })
  const failed = expect(done).rejects.toBeInstanceOf(SshError)
  await vi.advanceTimersByTimeAsync(10_000)
  await failed
  const tried = attempt.mock.calls.length
  expect(tried).toBeGreaterThan(2)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(attempt).toHaveBeenCalledTimes(tried)
})

it('stops at once when it is cancelled during a pause', async () => {
  const stop = new AbortController()
  const attempt = vi.fn(async () => Promise.reject(refused))
  const done = retryRefused(attempt, { signal: stop.signal })
  const failed = expect(done).rejects.toThrow('enough')
  await vi.advanceTimersByTimeAsync(100)
  stop.abort(new Error('enough'))
  await failed
  await vi.advanceTimersByTimeAsync(60_000)
  expect(attempt).toHaveBeenCalledTimes(1)
  expect(vi.getTimerCount()).toBe(0)
})
