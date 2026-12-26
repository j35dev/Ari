import { act, render } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import { ScopedTitlebar } from './ScopedTitlebar'

const rpcMock = vi.hoisted(() => ({ invoke: vi.fn(), subscribe: vi.fn(() => () => undefined) }))
vi.mock('../lib/rpc', () => ({ rpc: rpcMock }))
beforeEach(() => {
  rpcMock.invoke.mockReset().mockImplementation(() => new Promise(() => undefined))
})

it('reads Git only while it has a Git control to show', async () => {
  const reads = (): number =>
    rpcMock.invoke.mock.calls.filter(([method]) => method === 'scm.summary').length
  const bar = (hideGit: boolean) => (
    <ScopedTitlebar
      scope={{ kind: 'local', sessionId: 's' }}
      gitScope={{ sessionId: 's' }}
      hideGit={hideGit}
      onReview={() => undefined}
      onRequests={() => undefined}
    />
  )
  const { rerender } = render(bar(true))
  window.dispatchEvent(new Event('focus'))
  await act(() => new Promise((resolve) => setTimeout(resolve, 350)))
  expect(reads()).toBe(0)
  rerender(bar(false))
  expect(reads()).toBe(1)
})
