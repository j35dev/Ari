// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Composer } from './Composer'
import { ReviewIntegration } from './ReviewIntegration'
import { RemoteError } from '../../lib/gateway-client'
import { outboxFor, resetOutboxes } from '../../lib/outbox'

const app = vi.hoisted(() => ({
  origin: 'https://computer.example',
  connection: 'connected',
  projects: [{ id: 'project-1', name: 'Ari' }],
  catalog: null,
  refresh: vi.fn(),
  session: {
    deviceId: 'phone-1',
    supports: vi.fn(() => true),
    send: vi.fn<(command: Record<string, unknown>, key?: string) => Promise<unknown>>(),
    query: vi.fn<(op: string, params?: Record<string, unknown>) => Promise<unknown>>(),
  },
}))
vi.mock('../../lib/app-state', () => ({ useApp: () => app }))
let root: Root
let host: HTMLDivElement
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  sessionStorage.clear()
  resetOutboxes()
  app.session.send.mockReset()
  app.session.query.mockReset()
  app.refresh.mockReset().mockResolvedValue(undefined)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})
async function click(label: string): Promise<void> {
  const button = Array.from(document.querySelectorAll('button')).find(
    (entry) => entry.textContent === label || entry.getAttribute('aria-label') === label,
  )
  expect(button, label).toBeDefined()
  await act(async () => button?.click())
}
async function type(text: string): Promise<void> {
  const area = host.querySelector('textarea')
  if (area === null) throw new Error('Composer not rendered')
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(area, text)
    area.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const preview = {
  sessionId: 'child-1',
  parentSessionId: 'parent-1',
  snapshotCommit: 'a'.repeat(40),
  expectedParentSnapshot: 'b'.repeat(40),
  files: [{ path: 'src/main.ts', status: 'modified', additions: 3, deletions: 1, binary: false }],
}

describe('mobile command decisions', () => {
  it('keeps offline drafts editable without sending them automatically', async () => {
    await act(async () =>
      root.render(
        <Composer
          outbox={outboxFor(app.origin, 'phone-1', 'session-1')}
          before={() => ({ messages: [], queued: [] })}
          sessionId="session-1"
          status="idle"
          controls={null}
          disabled
          onSent={vi.fn()}
          onError={vi.fn()}
        />,
      ),
    )
    await type('Keep this for later')
    expect(host.querySelector('textarea')?.value).toBe('Keep this for later')
    expect(sessionStorage.getItem('ari.draft:https://computer.example:phone-1:session-1')).toBe(
      'Keep this for later',
    )
    expect(app.session.send).not.toHaveBeenCalled()
  })
  const stored = (): string | null =>
    sessionStorage.getItem('ari.integration:https://computer.example:phone-1:child-1')
  const later = async (ms: number): Promise<void> => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms)
    })
  }
  const show = async (onChanged = vi.fn().mockResolvedValue(undefined)): Promise<void> => {
    await act(async () =>
      root.render(<ReviewIntegration sessionId="child-1" onChanged={onChanged} />),
    )
  }
  it('adds exactly the two sides that were reviewed, and finds a lost answer by itself', async () => {
    app.session.query
      .mockResolvedValueOnce({ preview, error: null })
      .mockResolvedValue({ ok: true, result: { status: 'integrated' } })
    app.session.send.mockRejectedValue(new RemoteError('unreachable', 'lost'))
    const changed = vi.fn().mockResolvedValue(undefined)
    await show(changed)
    await click('Review and add changes')
    expect(document.body.textContent).toContain('src/main.ts')
    await click('Add these changes')
    const first = app.session.send.mock.calls[0]
    expect(first?.[0]).toEqual({
      op: 'changes.integrate',
      sessionId: 'child-1',
      snapshotCommit: preview.snapshotCommit,
      expectedParentSnapshot: preview.expectedParentSnapshot,
    })
    expect(app.session.send).toHaveBeenCalledOnce()
    expect(app.session.query).toHaveBeenLastCalledWith('command.status', {
      idempotencyKey: first?.[1],
    })
    expect(document.body.textContent).toContain('The changes were added')
    expect(changed).toHaveBeenCalledOnce()
    expect(stored()).toBeNull()
  })
  it.each([
    null,
    { ok: true, result: {} },
    new RemoteError('not_found', 'History absent'),
    // Said even when the files were written and only the note about it failed.
    new RemoteError('conflict', 'That command already failed.'),
  ])('never adds twice or claims nothing happened when nobody can say: %j', async (outcome) => {
    vi.useFakeTimers()
    try {
      app.session.query.mockResolvedValueOnce({ preview, error: null })
      app.session.send.mockRejectedValue(new RemoteError('conflict', 'It could not finish.'))
      await show()
      await click('Review and add changes')
      if (outcome instanceof Error) app.session.query.mockRejectedValue(outcome)
      else app.session.query.mockResolvedValue(outcome)
      await click('Add these changes')
      const key = app.session.send.mock.calls[0]?.[1]
      await later(30_000)
      expect(document.body.textContent).toContain('It could not finish. Couldn’t confirm')
      expect(app.session.send).toHaveBeenCalledOnce()
      expect(stored()).toContain(key)
      // After a reload it is looked for again, still without sending.
      await act(async () => root.unmount())
      root = createRoot(host)
      app.session.query.mockClear()
      await show()
      expect(app.session.query).toHaveBeenCalledWith('command.status', { idempotencyKey: key })
      await later(30_000)
      expect(app.session.send).toHaveBeenCalledOnce()
      // The way on is a new look at both sides, which replaces the old request.
      app.session.query.mockResolvedValue({ preview, error: null })
      await click('Review and add changes')
      expect(stored()).toBeNull()
      expect(document.body.textContent).toContain('src/main.ts')
      expect(app.session.send).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
    }
  })
  it('requires a fresh preview after a confirmed non-applied conflict result', async () => {
    app.session.query.mockResolvedValue({ preview, error: null })
    app.session.send.mockResolvedValue({
      ok: true,
      result: { status: 'conflict', files: ['src/main.ts'] },
    })
    await act(async () =>
      root.render(<ReviewIntegration sessionId="child-1" onChanged={vi.fn()} />),
    )
    await click('Review and add changes')
    await click('Add these changes')
    expect(document.body.textContent).toContain('Nothing was added')
    expect(
      sessionStorage.getItem('ari.integration:https://computer.example:phone-1:child-1'),
    ).toBeNull()
    await click('Review again')
    expect(app.session.query).toHaveBeenCalledTimes(2)
    expect(app.session.send).toHaveBeenCalledTimes(1)
  })
  it('refuses to send if the browser cannot keep the message', async () => {
    const failure = vi.fn()
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('storage quota')
    })
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    await act(async () =>
      root.render(
        <Composer
          outbox={outboxFor(app.origin, 'phone-1', 'session-1')}
          before={() => ({ messages: [], queued: [] })}
          sessionId="session-1"
          status="idle"
          controls={null}
          disabled={false}
          onSent={vi.fn()}
          onError={failure}
        />,
      ),
    )
    await type('Do the task')
    await click('Send message')
    expect(app.session.send).not.toHaveBeenCalled()
    expect(failure).toHaveBeenCalledWith(expect.stringContaining('was not sent'))
    vi.restoreAllMocks()
  })
})
