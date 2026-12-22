import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import { TriageStart } from './TriageStart'

vi.mock('../session/SessionView', () => ({
  PermissionModeChip: () => null,
  SessionModelPicker: () => null,
}))

const agent = {
  driverKind: 'codex' as const,
  modelId: null,
  effort: 'high',
  permissionMode: 'ask' as const,
}
let fail: boolean
let invoke: ReturnType<typeof vi.fn<(method: string, params?: unknown) => Promise<unknown>>>

beforeEach(() => {
  localStorage.clear()
  fail = false
  invoke = vi.fn(async (method: string) => {
    if (method === 'triage.list')
      return [
        { id: 'a', description: 'Old one\nmore', investigationSessionId: 's_old', updatedAt: 1 },
        { id: 'b', description: 'Deleted one', investigationSessionId: 's_gone', updatedAt: 1 },
      ]
    if (method === 'triage.context')
      return {
        appVersion: '0.4.8',
        platform: 'win32',
        osRelease: '11',
        arch: 'x64',
        logs: 'one recent error',
      }
    if (method === 'triage.prepare') return { case: { id: 'case' } }
    if (method === 'triage.start') {
      if (fail) throw new Error('No connection')
      return { case: { id: 'case', investigationSessionId: 'look' } }
    }
    return []
  })
  window.ari = { invoke, subscribe: () => () => undefined }
})

function show(description = 'Ari freezes on session switch') {
  const onOpenSession = vi.fn()
  render(
    <TriageStart
      description={description}
      defaults={agent}
      isKnownSession={(id) => id === 's_old'}
      onOpenSession={onOpenSession}
    />,
  )
  return onOpenSession
}

it('starts from the error that sent the user here, sharing only what they left on', async () => {
  const onOpenSession = show()
  const editor = screen.getByLabelText('Message')
  await waitFor(() => expect(editor).toHaveValue('Ari freezes on session switch'))
  const shared = screen.getByRole('button', { name: 'See what is shared' })
  await waitFor(() => expect(shared).toBeEnabled())
  fireEvent.click(shared)
  expect(screen.getByText('one recent error')).toBeVisible()
  fireEvent.click(screen.getByRole('switch', { name: /Share recent error messages/ }))
  expect(screen.queryByText('one recent error')).toBeNull()
  fireEvent.keyDown(editor, { key: 'Enter' })
  await waitFor(() => expect(onOpenSession).toHaveBeenCalledWith('look'))
  expect(invoke).toHaveBeenCalledWith('triage.start', {
    id: 'case',
    mode: 'investigate',
    agent,
    includeLogs: false,
  })
})

it('takes another report after the first, and keeps it when it cannot start', async () => {
  fail = true
  const onOpenSession = show()
  const editor = screen.getByLabelText('Message')
  await waitFor(() => expect(editor).toHaveValue('Ari freezes on session switch'))
  fireEvent.keyDown(editor, { key: 'Enter' })
  expect(await screen.findByRole('alert')).toHaveTextContent('No connection')
  expect(editor).toHaveValue('Ari freezes on session switch')
  expect(onOpenSession).not.toHaveBeenCalled()
})

it('lists earlier triages whose session is still there', async () => {
  const onOpenSession = show('')
  fireEvent.click(await screen.findByRole('button', { name: /Old one/ }))
  expect(onOpenSession).toHaveBeenCalledWith('s_old')
  expect(screen.queryByText(/Deleted one/)).toBeNull()
})
