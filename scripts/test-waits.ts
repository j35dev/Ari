import { vi } from 'vitest'

// `waitFor` gives up after one second by default. On a busy CI runner real
// sockets, SQLite and git take longer than that, which was the most common
// reason a correct change went red. A wait still returns as soon as it passes,
// so the longer limit only costs time when a test is about to fail anyway.
const WAIT_TIMEOUT = 10_000

type Options = number | { timeout?: number; interval?: number }

const withTimeout = (options?: Options) =>
  typeof options === 'number' ? options : { timeout: WAIT_TIMEOUT, ...options }

const { waitFor, waitUntil } = vi
vi.waitFor = (callback, options) => waitFor(callback, withTimeout(options))
vi.waitUntil = (callback, options) => waitUntil(callback, withTimeout(options))

// The same limit for Testing Library's `waitFor` and `findBy*` queries.
if (typeof document !== 'undefined') {
  const { configure } = await import('@testing-library/react')
  configure({ asyncUtilTimeout: WAIT_TIMEOUT })
}
