import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ToastProvider } from '@ari/ui/toast'
import type { JournalEvent } from '@ari/contracts/events'
import { SessionView, type SessionDefaults } from './SessionView'
import { desktopMachineFixture, desktopSnapshotFixture, catalogFixture } from '../machines/fixtures.test-support'
import { refreshMachineInventory } from './session-machine-access'
import { readReceipt } from '../machines/remote-client'
import { sessionViewKey, SessionClientProvider } from './session-client'
import { invalidateMachineSessionCaches } from './session-scope'

const bridge = vi.hoisted(() => ({ invoke: vi.fn(), subscribe: vi.fn() }))
vi.mock('../../lib/rpc', () => ({ rpc: bridge }))
vi.mock('../transcript/MarkdownBlock', () => ({ MarkdownBlock: ({ text }: { text: string }) => <p>{text}</p> }))
Element.prototype.scrollTo = () => {}
Element.prototype.getBoundingClientRect = () => ({ height: 64 }) as DOMRect
const scope = { kind: 'remote' as const, machineId: 'host-a', sessionId: 'sess_remote' }
const defaults: SessionDefaults = { driverKind: 'codex', modelId: 'gpt-6.1-sol', effort: 'high', permissionMode: 'ask' }
let listener: (frame: unknown) => void
let machines: ReturnType<typeof desktopMachineFixture>[]
let failCommands = false
const commands = () => bridge.invoke.mock.calls.filter(([method]) => method === 'machines.command')
const emit = (frame: unknown) => act(() => listener({ machineId: scope.machineId, message: { type: 'events.desktop.frame', sessionId: scope.sessionId, frame } }))
const journal = (seq: number, value: Record<string, unknown>) => ({ seq, at: seq, sessionId: scope.sessionId, ...value }) as JournalEvent
const message = (seq: number, text: string) => journal(seq, { type: 'user.message.added', message: {
  id: `user_${seq}`, sessionId: scope.sessionId, turnId: null, role: 'user', createdAt: seq, parts: [{ type: 'text', text }],
} })

beforeEach(async () => {
  localStorage.clear()
  machines = [desktopMachineFixture()]
  failCommands = false
  bridge.invoke.mockReset()
  bridge.subscribe.mockReset()
  bridge.subscribe.mockImplementation((name, _params, callback) => {
    if (name === 'machines.events') listener = callback
    return () => {}
  })
  bridge.invoke.mockImplementation(async (method, params) => {
    if (method === 'machines.list') return machines
    if (method === 'machines.connect') return machines[0]
    if (method === 'settings.get') return { notifications: { settleSound: false }, appearance: {} }
    if (method === 'machines.command') {
      if (failCommands) throw new Error('response lost after host execution')
      if (params.command.op === 'pastes.stage') return { ok: true, result: { path: '.ari/pastes/host-paste.txt', bytesWritten: params.command.text.length } }
      return { ok: true, result: { accepted: true } }
    }
    if (method === 'machines.query') {
      const query = params.query
      const results: Record<string, unknown> = {
        'session.desktop.get': desktopSnapshotFixture(), 'models.list': catalogFixture,
        'models.efforts': { efforts: [{ id: 'high', label: 'High' }] },
        'files.index': { paths: ['host.ts'], nextCursor: null, truncated: false },
        'plan.get': { items: null },
      }
      if (query.op === 'command.status') return { ok: false, error: { code: 'not_found', message: 'original result not retained' } }
      if (query.op in results) return { ok: true, result: results[query.op] }
    }
    throw new Error(`Unexpected local call: ${method}`)
  })
  await refreshMachineInventory()
})
afterEach(cleanup)
const view = () => <ToastProvider><SessionView scope={scope} sessionId={scope.sessionId} defaults={defaults} onDefaultsChange={() => {}} /></ToastProvider>
async function mountHistory(events: JournalEvent[] = []) {
  render(view())
  await waitFor(() => expect(bridge.subscribe.mock.calls.some(([name]) => name === 'machines.events')).toBe(true))
  emit({ kind: 'start', replayMode: 'full', fromSeq: null, throughSeq: events.at(-1)?.seq ?? -1 })
  if (events.length) emit({ kind: 'chunk', events })
  emit({ kind: 'terminal', replayOutcome: 'complete', seq: events.at(-1)?.seq ?? -1, liveTurnId: null, reason: null })
  await screen.findByLabelText('Message')
}

describe('normal remote SessionView', () => {
  it('uses host journal/composer and exact host approval options without local session or provider RPC', async () => {
    await mountHistory([message(0, 'Host history')])
    expect(await screen.findByText('Host history')).toBeVisible()
    emit({ kind: 'live', event: journal(1, { type: 'turn.started', turnId: 'live-turn' }) })
    emit({ kind: 'live', event: journal(2, { type: 'approval.requested', approvalId: 'approval', toolName: 'shell', summaryJson: '{}',
      options: [{ optionId: 'host-prefix-option', name: 'Allow host prefix', kind: 'allow_always' }] }) })
    // The card's choices sit in a shadow root, out of reach of `screen` and theme CSS.
    const group = await screen.findByRole('group', { name: /^Approval requested/ })
    const card = within(
      (await waitFor(() => group.querySelector('[data-ari-shield]')!.shadowRoot!)) as unknown as HTMLElement,
    )
    fireEvent.click(await card.findByRole('button', { name: /Allow host prefix/ }))
    await waitFor(() => expect(commands()).toHaveLength(1))
    expect(commands()[0]?.[1]).toMatchObject({ machineId: 'host-a', command: { op: 'approval.respond', sessionId: 'sess_remote', optionId: 'host-prefix-option' } })
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Queue on host' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
    await waitFor(() => expect(commands()).toHaveLength(2))
    expect(commands()[1]?.[1]).toMatchObject({ command: { op: 'session.queue', sessionId: 'sess_remote', text: 'Queue on host' } })
    expect(bridge.invoke.mock.calls.every(([method]) => ['machines.list', 'machines.connect', 'machines.query', 'machines.command', 'settings.get'].includes(method))).toBe(true)
  })

  it('keeps uncertain submissions read-only and status checks never send the prompt again', async () => {
    await mountHistory([message(0, 'Previous host prompt')])
    failCommands = true
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Send once' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
    const check = await screen.findByRole('button', { name: 'Check status' })
    const original = readReceipt(scope.machineId, scope.sessionId)!
    expect(original.command.op).toBe('session.prompt')
    expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled()
    fireEvent.click(check)
    await waitFor(() => expect(bridge.invoke.mock.calls.some(([, params]) => params?.query?.op === 'command.status')).toBe(true))
    expect(readReceipt(scope.machineId, scope.sessionId)).toEqual(original)
    expect(commands()).toHaveLength(1)
  })

  it('retains cached transcript while offline and clears it after explicit revocation', async () => {
    await mountHistory([message(0, 'Authorized cached row')])
    expect(await screen.findByText('Authorized cached row')).toBeVisible()
    machines = [{ ...desktopMachineFixture(), status: 'offline' }]
    await act(() => refreshMachineInventory())
    expect(screen.getByText('Authorized cached row')).toBeVisible()
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Later' } })
    expect(screen.getByRole('button', { name: 'Send message' })).toBeEnabled()
    machines = [{ ...desktopMachineFixture(), status: 'revoked' }]
    await act(() => refreshMachineInventory())
    expect(screen.queryByText('Authorized cached row')).toBeNull()
  })

  it('reattaches child views to the inherited host and decodes only recognized navigation keys', async () => {
    render(<ToastProvider><SessionClientProvider scope={scope}>
      <SessionView sessionId="sess_child" defaults={defaults} onDefaultsChange={() => {}} />
    </SessionClientProvider></ToastProvider>)
    await waitFor(() => expect(bridge.subscribe.mock.calls.some(([name, params]) => name === 'machines.events' && params.sessionId === 'sess_child')).toBe(true))
    expect(bridge.subscribe.mock.calls.find(([name]) => name === 'machines.events')?.[1]).toMatchObject({ machineId: 'host-a', sessionId: 'sess_child' })
    cleanup()
    render(<ToastProvider><SessionView sessionId={sessionViewKey(scope)} defaults={defaults} onDefaultsChange={() => {}} /></ToastProvider>)
    await waitFor(() => expect(bridge.subscribe.mock.calls.some(([name, params]) => name === 'machines.events' && params.sessionId === scope.sessionId)).toBe(true))
  })

  it('keeps a newer buffered host turn live after an older replay terminal', async () => {
    render(view())
    await waitFor(() => expect(bridge.subscribe.mock.calls.some(([name]) => name === 'machines.events')).toBe(true))
    emit({ kind: 'start', replayMode: 'full', fromSeq: null, throughSeq: 0 })
    emit({ kind: 'live', event: journal(1, { type: 'turn.started', turnId: 'newer-turn' }) })
    emit({ kind: 'chunk', events: [message(0, 'Earlier prompt')] })
    emit({ kind: 'terminal', replayOutcome: 'complete', seq: 0, liveTurnId: null, reason: null })
    fireEvent.change(await screen.findByLabelText('Message'), { target: { value: 'After the barrier' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
    await waitFor(() => expect(commands()).toHaveLength(1))
    expect(commands()[0]?.[1]).toMatchObject({ command: { op: 'session.queue', sessionId: scope.sessionId, text: 'After the barrier' } })
  })

  it('preserves history and adopts the new live-turn fence on transport resume in the same emitter', async () => {
    await mountHistory([message(0, 'Original prefix')])
    emit({ kind: 'start', replayMode: 'resume', fromSeq: 0, throughSeq: 1 })
    emit({ kind: 'chunk', events: [message(1, 'Reconnect suffix')] })
    emit({ kind: 'terminal', replayOutcome: 'complete', seq: 1, liveTurnId: 'resumed-turn', reason: null })
    expect(await screen.findByText('Original prefix')).toBeVisible()
    expect(screen.getByText('Reconnect suffix')).toBeVisible()
    expect(screen.queryByText('History is incomplete. Some saved messages could not be loaded.')).toBeNull()
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Queue after reconnect' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
    await waitFor(() => expect(commands()).toHaveLength(1))
    expect(commands()[0]?.[1]).toMatchObject({ command: { op: 'session.queue', text: 'Queue after reconnect' } })
  })

  describe('opening from the messages the host has saved', () => {
    const reply = (id: string, text: string) => ({ id, sessionId: scope.sessionId, turnId: null, role: 'assistant', createdAt: 1, parts: [{ type: 'text', text }] })
    const saved = [reply('one', 'First answer'), reply('two', 'Second answer'), reply('three', 'Third answer')]
    const newest = { seq: 5, from: 2, messages: [JSON.stringify(saved[2])], controls: [
      { json: JSON.stringify(journal(4, { type: 'input.requested', inputId: 'question', prompt: 'Which one?', choicesJson: null })), anchor: null },
    ] }
    const older = { seq: 5, from: 0, messages: saved.slice(0, 2).map((message) => JSON.stringify(message)), controls: [] }
    const appended = (seq: number, messageId: string, text: string) => journal(seq, { type: 'assistant.parts.appended', messageId, parts: [{ type: 'text', text }] })
    const shown = () => screen.getAllByText(/ answer/).map((node) => node.textContent)
    const subscribed = () => waitFor(() => expect(bridge.subscribe.mock.calls.some(([name]) => name === 'machines.events')).toBe(true))
    const terminal = (seq: number) => {
      emit({ kind: 'start', replayMode: 'resume', fromSeq: 5, throughSeq: seq })
      emit({ kind: 'terminal', replayOutcome: 'complete', seq, liveTurnId: 'turn', reason: null })
    }
    let pages: Record<string, () => Promise<unknown>>

    beforeEach(async () => {
      // A transcript kept from the last test would stand in for the older messages.
      invalidateMachineSessionCaches(scope.machineId)
      machines[0]!.identity!.transcriptExtension = { version: 1, operations: ['session.desktop.snapshot'] }
      await refreshMachineInventory()
      pages = { newest: async () => newest, 2: async () => older }
      const others = bridge.invoke.getMockImplementation()!
      bridge.invoke.mockImplementation(async (method, params) =>
        method === 'machines.query' && params.query.op === 'session.desktop.snapshot'
          ? { ok: true, result: await pages[params.query.before ?? 'newest']!() }
          : others(method, params))
    })

    it('shows the whole chat, what it waits for, and what is written after', async () => {
      render(view())
      await subscribed()
      terminal(5)
      expect(await screen.findByText('Which one?')).toBeVisible()
      await waitFor(() => expect(shown()).toEqual(['First answer', 'Second answer', 'Third answer']))
      expect(screen.queryByText('Loading earlier messages…')).toBeNull()
      emit({ kind: 'live', event: appended(6, 'three', ', continued') })
      emit({ kind: 'live', event: appended(7, 'four', 'Fourth answer') })
      await waitFor(() => expect(shown()).toEqual(['First answer', 'Second answer', 'Third answer, continued', 'Fourth answer']))
      expect(screen.queryByText(/History is incomplete/)).toBeNull()
    })

    it('shows the newest messages and what is written after while the older ones load', async () => {
      let answer: (page: unknown) => void = () => undefined
      pages[2] = () => new Promise((resolve) => { answer = resolve })
      render(view())
      await subscribed()
      terminal(5)
      expect(await screen.findByText('Loading earlier messages…')).toBeVisible()
      emit({ kind: 'live', event: appended(6, 'three', ', continued') })
      await waitFor(() => expect(shown()).toEqual(['Third answer, continued']))
      answer(older)
      await waitFor(() => expect(shown()).toEqual(['First answer', 'Second answer', 'Third answer, continued']))
      expect(screen.queryByText('Loading earlier messages…')).toBeNull()
    })

    it('offers a retry that replays every event when the older ones cannot be read', async () => {
      pages[2] = async () => { throw new Error('damaged') }
      render(view())
      await subscribed()
      terminal(5)
      const retry = await screen.findByRole('button', { name: 'Retry history' })
      // The line is drawn from a deferred value, so it can go one render after the button comes.
      await waitFor(() => expect(screen.queryByText('Loading earlier messages…')).toBeNull())
      expect(shown()).toEqual(['Third answer'])
      fireEvent.click(retry)
      const streams = () => bridge.subscribe.mock.calls.filter(([name]) => name === 'machines.events').map(([, params]) => params)
      await waitFor(() => expect(streams()).toHaveLength(2))
      expect(streams()[1]).not.toHaveProperty('fromSeq')
    })
  })

  it('uses the host-issued path when the normal remote composer stages a large paste', async () => {
    await mountHistory()
    const text = 'x'.repeat(33 * 1024)
    fireEvent.paste(screen.getByLabelText('Message'), { clipboardData: { files: [], getData: () => text } })
    await waitFor(() => expect(screen.getByLabelText('Message')).toHaveValue('@.ari/pastes/host-paste.txt '))
    expect(commands()[0]?.[1]).toMatchObject({ machineId: 'host-a', command: { op: 'pastes.stage', sessionId: scope.sessionId, text } })
    expect(commands()[0]?.[1].command).not.toHaveProperty('path')
    expect(bridge.invoke.mock.calls.every(([method]) => ['machines.list', 'machines.connect', 'machines.query', 'machines.command', 'settings.get'].includes(method))).toBe(true)
  })
})
