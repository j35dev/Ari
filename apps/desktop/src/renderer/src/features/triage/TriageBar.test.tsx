import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TriageCase } from '@ari/contracts/triage'
import { TriageBar } from './TriageBar'

const agent = {
  driverKind: 'codex' as const,
  modelId: null,
  effort: 'high',
  permissionMode: 'ask' as const,
}
const OUTLINE =
  '## What happened\n\nIt froze\n\n## Steps to reproduce\n\n1. \n\n## Expected\n\n## Actual\n'

let item: TriageCase
let diff: { diff: string; branch: string; verificationCurrent: boolean; revision: string }
let invoke: ReturnType<typeof vi.fn<(method: string, params?: unknown) => Promise<unknown>>>

beforeEach(() => {
  item = {
    version: 1,
    id: `triage_${'a'.repeat(32)}`,
    description: 'Ari freezes on session switch',
    createdAt: 1,
    updatedAt: 1,
    phase: 'investigating',
    projectId: 'p',
    fixProjectId: null,
    investigationSessionId: 'look',
    fixSessionId: null,
    agent,
    fixAgent: null,
    includeLogs: false,
    source: { revision: 'a'.repeat(40), match: 'exact' },
    sourceError: null,
    fixBase: null,
    fixBranch: null,
    issueDraft: { title: 'Session switch freezes', body: 'Initial report' },
    prDraft: { title: 'Fix switch', body: 'Fix details' },
    issue: null,
    pr: null,
    issueReceipt: null,
    prReceipt: null,
    verification: null,
  }
  diff = { diff: '', branch: 'fix', verificationCurrent: false, revision: 'b'.repeat(40) }
  invoke = vi.fn(async (method: string, raw?: unknown) => {
    const params = (raw ?? {}) as { kind?: string; draft?: TriageCase['issueDraft'] }
    if (method === 'triage.account') return { account: 'contributor', error: null }
    if (method === 'triage.search')
      return [{ number: 9, title: 'Slow switch', url: 'https://x.test/9', state: 'open' }]
    if (method === 'triage.diff') return diff
    if (method === 'triage.start') {
      item = { ...item, fixSessionId: 'fix' }
      return { case: item }
    }
    if (method === 'triage.saveDraft') {
      item = { ...item, issueDraft: params.draft! }
      return item
    }
    if (method === 'triage.publishIssue')
      return { ...item, issue: { number: 5, url: 'https://github.com/j35dev/Ari/issues/5' } }
    if (method === 'triage.verify') {
      diff = { ...diff, verificationCurrent: true }
      return item
    }
    return item
  })
  window.ari = { invoke, subscribe: () => () => undefined }
})

function show(props: Partial<React.ComponentProps<typeof TriageBar>> = {}) {
  const onChange = vi.fn()
  const view = render(
    <TriageBar
      item={item}
      onChange={onChange}
      sessionId="look"
      running={false}
      agent={agent}
      {...props}
    />,
  )
  return { ...view, onChange }
}

describe('triage bar', () => {
  it('only says what the agent is doing while it works', () => {
    show({ running: true, onOpenSession: vi.fn() })
    expect(screen.getByRole('status')).toHaveTextContent('Looking into it')
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('picks up the report the agent left when it stops', async () => {
    const outline = { ...item, issueDraft: { title: 'It froze', body: OUTLINE } }
    const { onChange } = show({ item: outline })
    expect(screen.getByRole('status')).toHaveTextContent('No report yet')
    await waitFor(() => expect(onChange).toHaveBeenCalledWith(item))
    expect(invoke).toHaveBeenCalledWith('triage.refreshDraft', { id: item.id, kind: 'issue' })
  })

  it('posts only the reviewed text, with the account it showed', async () => {
    const { onChange } = show()
    fireEvent.click(screen.getByRole('button', { name: 'Review report' }))
    await screen.findByText('Posts publicly to j35dev/Ari as contributor')
    expect(await screen.findByRole('link', { name: /Slow switch/ })).toBeVisible()
    expect(invoke.mock.calls.some(([method]) => method === 'triage.publishIssue')).toBe(false)
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Reviewed title' } })
    fireEvent.click(screen.getByRole('button', { name: 'Post to GitHub' }))
    await waitFor(() =>
      expect(onChange).toHaveBeenCalledWith(
        expect.objectContaining({ issue: expect.objectContaining({ number: 5 }) }),
      ),
    )
    expect(invoke).toHaveBeenCalledWith('triage.publishIssue', {
      id: item.id,
      draft: { title: 'Reviewed title', body: 'Initial report' },
      account: 'contributor',
    })
  })

  it('keeps the last edit when it closes before the pause that saves it', async () => {
    const view = show()
    fireEvent.click(screen.getByRole('button', { name: 'Review report' }))
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Last edit' } })
    await act(async () => view.unmount())
    expect(invoke).toHaveBeenCalledWith('triage.saveDraft', {
      id: item.id,
      kind: 'issue',
      draft: { title: 'Last edit', body: 'Initial report' },
    })
  })

  it('starts a fix with the same agent and the same choice about error messages', async () => {
    const onOpenSession = vi.fn()
    show({ onOpenSession })
    fireEvent.click(screen.getByRole('button', { name: 'Try a fix' }))
    await waitFor(() => expect(onOpenSession).toHaveBeenCalledWith('fix'))
    expect(invoke).toHaveBeenCalledWith('triage.start', {
      id: item.id,
      mode: 'fix',
      agent,
      includeLogs: false,
    })
  })

  it('offers the pull request only once the fix has passed its checks', async () => {
    item = { ...item, fixSessionId: 'fix' }
    diff = { ...diff, diff: 'diff --git a/a b/a' }
    show({ sessionId: 'fix' })
    const check = await screen.findByRole('button', { name: 'Check the fix' })
    expect(screen.queryByRole('button', { name: 'Review pull request' })).toBeNull()
    fireEvent.click(check)
    expect(await screen.findByRole('button', { name: 'Review pull request' })).toBeVisible()
  })
})
