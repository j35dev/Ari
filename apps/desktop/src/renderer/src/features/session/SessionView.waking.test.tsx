import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ToastProvider } from '@ari/ui/toast'
import type { JournalEvent } from '@ari/contracts/events'
import { SessionView, type SessionDefaults } from './SessionView'
import {
  catalogFixture,
  desktopMachineFixture,
  desktopSnapshotFixture,
  localSnapshotFixture,
  projectCatalogFixture,
  versionFixture,
} from '../machines/fixtures.test-support'
import { MachinesProvider } from '../machines/use-machines'
import { readReceipt } from '../machines/remote-client'
import { dropDraftIntentMemory } from '../composer/draft-recovery-store'
import { refreshMachineInventory } from './session-machine-access'
import { invalidateMachineSessionCaches } from './session-scope'

const bridge = vi.hoisted(() => ({ invoke: vi.fn(), subscribe: vi.fn() }))
vi.mock('../../lib/rpc', () => ({ rpc: bridge }))
vi.mock('../transcript/MarkdownBlock', () => ({
  MarkdownBlock: ({ text }: { text: string }) => <p>{text}</p>,
}))
Element.prototype.scrollTo = () => {}
Element.prototype.getBoundingClientRect = () => ({ height: 64 }) as DOMRect
URL.createObjectURL = () => 'blob:picture'
URL.revokeObjectURL = () => undefined

const scope = { kind: 'remote' as const, machineId: 'host-a', sessionId: 'sess_remote' }
const defaults: SessionDefaults = {
  driverKind: 'codex',
  modelId: 'gpt-6.1-sol',
  effort: 'high',
  permissionMode: 'ask',
}
const permissions = {
  deviceId: 'device',
  projectScope: { kind: 'all' },
  allowTerminal: false,
  managedLeaseExpiresAt: null,
}
const catalog = {
  ...catalogFixture,
  providers: catalogFixture.providers.map((provider) => ({
    ...provider,
    models: [...provider.models, { id: 'gpt-6.1-terra', label: 'GPT 6.1 Terra', efforts: [] }],
  })),
}
const PAUSED =
  'ssh: connect to host sandbox: Connection refused. If it is a sandbox that was paused or stopped on purpose, start it first, then try again.'

type Host = ReturnType<typeof desktopMachineFixture>
let host: Host
/** What the main process sends whenever something about a machine changes. */
let updates: Set<(machines: Host[]) => void>
let events: Set<(frame: unknown) => void>
/** The calls of `machines.connect` that still wait for the sleeping machine. */
let connecting: ((machine: Host) => void)[]
let remembered: Record<string, unknown>
let onCommand: (command: Record<string, unknown>) => unknown

const calls = (method: string) =>
  bridge.invoke.mock.calls.filter(([name]) => name === method).map(([, params]) => params)
const commands = () => calls('machines.command').map(({ command }) => command)
const change = (next: Partial<Host>) =>
  act(async () => {
    host = { ...host, ...next }
    for (const update of updates) update([host])
    if (next.reaching === undefined) for (const answer of connecting.splice(0)) answer(host)
  })
const reaching = (phase: 'connecting' | 'waking') => change({ reaching: phase })
const wake = () => change({ status: 'connected', error: null, reaching: undefined })
const refuse = (error: string) => change({ status: 'offline', error, reaching: undefined })
const sleep = () => change({ status: 'offline', error: null, reaching: undefined })

const emit = (frame: unknown) =>
  act(async () => {
    for (const listener of events)
      listener({
        machineId: scope.machineId,
        message: { type: 'events.desktop.frame', sessionId: scope.sessionId, frame },
      })
  })
const journal = (seq: number, value: Record<string, unknown>) =>
  ({ seq, at: seq, sessionId: scope.sessionId, ...value }) as JournalEvent
const message = (seq: number, text: string) =>
  journal(seq, {
    type: 'user.message.added',
    message: {
      id: `user_${seq}`,
      sessionId: scope.sessionId,
      turnId: null,
      role: 'user',
      createdAt: seq,
      parts: [{ type: 'text', text }],
    },
  })
const replay = async (all: JournalEvent[], liveTurnId: string | null = null) => {
  const last = all.at(-1)?.seq ?? -1
  await emit({ kind: 'start', replayMode: 'full', fromSeq: null, throughSeq: last })
  if (all.length) await emit({ kind: 'chunk', events: all })
  await emit({ kind: 'terminal', replayOutcome: 'complete', seq: last, liveTurnId, reason: null })
}

beforeEach(async () => {
  localStorage.clear()
  dropDraftIntentMemory()
  invalidateMachineSessionCaches(scope.machineId)
  host = { ...desktopMachineFixture(), name: 'sandbox', status: 'offline' }
  updates = new Set()
  events = new Set()
  connecting = []
  remembered = {}
  onCommand = ({ op }) =>
    op === 'attachments.stage'
      ? { attachments: [{ id: 'staged', name: 'picture.png', mimeType: 'image/png', size: 3 }] }
      : { accepted: true }
  bridge.invoke.mockReset()
  bridge.subscribe.mockReset()
  bridge.subscribe.mockImplementation((name, _params, callback) => {
    const listeners = name === 'machines.updates' ? updates : events
    if (name === 'machines.updates' || name === 'machines.events') listeners.add(callback)
    return () => listeners.delete(callback)
  })
  bridge.invoke.mockImplementation(async (method, params) => {
    if (method === 'machines.list') return [host]
    if (method === 'machines.localSnapshot') return localSnapshotFixture()
    if (method === 'machines.preferences')
      return { autoEnabled: false, hostTiers: {}, projectHosts: {} }
    if (method === 'settings.get') return { notifications: { settleSound: false }, appearance: {} }
    if (method === 'machines.remembered') return remembered[params.query.op] ?? null
    if (method === 'machines.connect')
      return host.status === 'connected'
        ? host
        : new Promise((answer: (machine: Host) => void) => connecting.push(answer))
    if (method === 'machines.stopConnecting') {
      // Answers later, as the main process does, and not within the click.
      await new Promise((resolve) => setTimeout(resolve))
      return void (await sleep())
    }
    if (host.status !== 'connected') throw new Error('The sandbox is asleep.')
    if (method === 'machines.command')
      return { ok: true, result: await onCommand(params.command as Record<string, unknown>) }
    const results: Record<string, unknown> = {
      'session.desktop.get': desktopSnapshotFixture(),
      'models.list': catalog,
      'models.efforts': { efforts: [{ id: 'high', label: 'High' }] },
      'plan.get': { items: null },
      'session.list': [],
      'project.catalog': projectCatalogFixture(),
      'host.version': versionFixture,
      'host.permissions': permissions,
    }
    if (method === 'machines.query' && params.query.op in results)
      return { ok: true, result: results[params.query.op] }
    throw new Error(`Unexpected call: ${method} ${params?.query?.op ?? ''}`)
  })
  await refreshMachineInventory()
})
afterEach(cleanup)

const show = () =>
  render(
    <ToastProvider>
      <MachinesProvider>
        <SessionView
          scope={scope}
          sessionId={scope.sessionId}
          defaults={defaults}
          onDefaultsChange={() => {}}
        />
      </MachinesProvider>
    </ToastProvider>,
  )
const field = () => screen.getByLabelText('Message')
const send = async (text: string) => {
  fireEvent.change(await screen.findByLabelText('Message'), { target: { value: text } })
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Send message' })))
}
const asked = () => waitFor(() => expect(connecting.length).toBeGreaterThan(0))
/** What a quick look at the screen says about the machine. */
const line = () => screen.queryAllByRole('status').map((node) => node.textContent?.trim())

describe('a chat on a machine that is asleep', () => {
  it('shows the message at once, says it wakes the machine, and sends it once', async () => {
    show()
    await send('Run the tests')
    await asked()
    await reaching('connecting')
    expect(screen.getByText('Run the tests')).toBeVisible()
    expect(line()).toContain('Connecting to sandbox…')
    expect(field()).toHaveValue('')
    await reaching('waking')
    expect(line()).toContain('Waking up sandbox…')
    expect(commands()).toEqual([])
    await wake()
    await waitFor(() => expect(commands()).toHaveLength(1))
    expect(commands()[0]).toMatchObject({ op: 'session.prompt', text: 'Run the tests' })
    await replay(
      [message(0, 'Run the tests'), journal(1, { type: 'turn.started', turnId: 't' })],
      't',
    )
    await waitFor(() => expect(screen.getAllByText('Run the tests')).toHaveLength(1))
    expect(line()).not.toContain('Sending…')
    expect(commands()).toHaveLength(1)
    expect(readReceipt(scope.machineId, scope.sessionId)).toBeNull()
  })

  it('puts the text back when the user cancels, and sends nothing', async () => {
    show()
    await send('Never mind')
    await asked()
    await reaching('waking')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(field()).toHaveValue('Never mind'))
    expect(calls('machines.stopConnecting')).toHaveLength(1)
    await wake()
    expect(commands()).toEqual([])
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
  })

  it('says plainly why a machine did not come, and tries again', async () => {
    show()
    await send('Build it')
    await asked()
    await reaching('waking')
    await refuse(PAUSED)
    await waitFor(() => expect(field()).toHaveValue('Build it'))
    expect(line()).toContain(PAUSED)
    expect(commands()).toEqual([])
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Try again' })))
    await asked()
    await wake()
    await waitFor(() => expect(commands()).toHaveLength(1))
    expect(commands()[0]).toMatchObject({ op: 'session.prompt', text: 'Build it' })
    expect(field()).toHaveValue('')
  })

  it.each(['tries again', 'cancels'])(
    'waits in the same way when the machine is lost just before the message leaves, and %s',
    async (then) => {
      await wake()
      const usual = bridge.invoke.getMockImplementation()!
      let looks = 0
      bridge.invoke.mockImplementation((method, params) => {
        if (method !== 'machines.connect' || looks++ > 0) return usual(method, params)
        const there = host
        host = { ...host, status: 'offline' }
        return Promise.resolve(there)
      })
      show()
      await send('Build it')
      await asked()
      await reaching('waking')
      expect(await screen.findByText('Build it')).toBeVisible()
      expect(line()).toContain('Waking up sandbox…')
      if (then === 'cancels') {
        fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }))
        await waitFor(() => expect(field()).toHaveValue('Build it'))
        expect(calls('machines.stopConnecting')).toHaveLength(1)
        expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
        await wake()
        return expect(commands()).toEqual([])
      }
      await refuse(PAUSED)
      await waitFor(() => expect(field()).toHaveValue('Build it'))
      expect(screen.queryByText('Couldn’t send message')).toBeNull()
      expect(commands()).toEqual([])
      await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Try again' })))
      await asked()
      await wake()
      await waitFor(() => expect(commands()).toHaveLength(1))
    },
  )

  it('shows the reason at once where waiting does not help', async () => {
    show()
    await send('Build it')
    await asked()
    await refuse('The host key of sandbox has changed.')
    expect(line()).toContain('The host key of sandbox has changed.')
    await waitFor(() => expect(field()).toHaveValue('Build it'))
  })

  it('takes the pictures along', async () => {
    show()
    const picture = new File(['png'], 'picture.png', { type: 'image/png' })
    fireEvent.paste(await screen.findByLabelText('Message'), {
      clipboardData: { files: [picture], getData: () => '' },
    })
    await send('Look at this')
    await asked()
    expect(await screen.findByAltText('picture.png')).toBeVisible()
    await wake()
    await waitFor(() => expect(commands()).toHaveLength(2))
    expect(commands()[0]).toMatchObject({ op: 'attachments.stage' })
    expect(commands()[1]).toMatchObject({
      op: 'session.prompt',
      text: 'Look at this',
      attachmentIds: ['staged'],
    })
  })

  it('still sends after the user went to another chat', async () => {
    const view = show()
    await send('Keep going')
    await asked()
    view.unmount()
    await wake()
    await waitFor(() => expect(commands()).toHaveLength(1))
    expect(commands()[0]).toMatchObject({ op: 'session.prompt', text: 'Keep going' })
    show()
    await waitFor(() => expect(events.size).toBe(1))
    await replay([message(0, 'Keep going')])
    await waitFor(() => expect(screen.getAllByText('Keep going')).toHaveLength(1))
    expect(field()).toHaveValue('')
    expect(commands()).toHaveLength(1)
  })

  it('has the text in the composer if the machine did not come meanwhile', async () => {
    const view = show()
    await send('Keep going')
    await asked()
    view.unmount()
    await refuse(PAUSED)
    show()
    await waitFor(() => expect(field()).toHaveValue('Keep going'))
    expect(screen.getByRole('button', { name: 'Try again' })).toBeVisible()
    expect(commands()).toEqual([])
  })

  it('brings the text back as a draft after a restart, and does not send it', async () => {
    const view = show()
    await send('Before the restart')
    await asked()
    // The process is gone: only what is on disk is left.
    const disk = { ...localStorage } as Record<string, string>
    view.unmount()
    await sleep()
    localStorage.clear()
    for (const [key, value] of Object.entries(disk)) localStorage.setItem(key, value)
    dropDraftIntentMemory()
    bridge.invoke.mockClear()
    show()
    await waitFor(() => expect(field()).toHaveValue('Before the restart'))
    await wake()
    expect(calls('machines.connect')).toEqual([])
    expect(commands()).toEqual([])
  })

  it('never sends again once it is unknown whether the message arrived', async () => {
    show()
    await send('Only once')
    await asked()
    onCommand = () => Promise.reject(new Error('the connection was lost'))
    await wake()
    expect(await screen.findByRole('button', { name: 'Check status' })).toBeVisible()
    await sleep()
    await wake()
    expect(commands()).toHaveLength(1)
  })

  it('shows what is remembered of it, and the fresh chat takes its place once it is awake', async () => {
    const said = message(0, 'What was said before') as unknown as { message: unknown }
    remembered = {
      'session.desktop.get': desktopSnapshotFixture(),
      'session.desktop.snapshot': {
        seq: 2,
        from: 4,
        messages: [JSON.stringify(said.message)],
        // Its turn ran when this was read, which is nothing to show now.
        controls: [
          { json: JSON.stringify(journal(1, { type: 'turn.started', turnId: 't' })), anchor: null },
        ],
      },
    }
    show()
    expect(await screen.findByText('What was said before')).toBeVisible()
    expect(screen.queryByText(/Reconnect to read it/)).toBeNull()
    expect(line().filter(Boolean)).toEqual(['Not connected to sandbox.'])
    expect(calls('machines.query')).toEqual([])
    expect(calls('machines.connect')).toEqual([])

    await send('And now?')
    await asked()
    await reaching('waking')
    expect(screen.getByText('What was said before')).toBeVisible()
    expect(line()).toContain('Waking up sandbox…')
    await wake()
    await waitFor(() => expect(commands()).toHaveLength(1))
    expect(screen.getByText('What was said before')).toBeVisible()
    await replay([
      message(0, 'What was said before'),
      journal(1, { type: 'turn.started', turnId: 't' }),
      journal(2, { type: 'turn.settled', turnId: 't', stopReason: 'completed' }),
      message(3, 'And now?'),
    ])
    await waitFor(() => expect(screen.getAllByText('And now?')).toHaveLength(1))
    expect(screen.getAllByText('What was said before')).toHaveLength(1)
  })

  it('is not woken by opening, reading, focusing or refreshing its chat', async () => {
    show()
    await screen.findByText('This chat is on sandbox. Reconnect to read it.')
    expect(line()).toContain('Not connected to sandbox.')
    await act(async () => {
      fireEvent.focus(window)
      fireEvent(document, new Event('visibilitychange'))
      fireEvent.change(field(), { target: { value: 'Only typing' } })
      await refreshMachineInventory()
    })
    expect(calls('machines.connect')).toEqual([])
    expect(calls('machines.query')).toEqual([])
    expect(calls('machines.command')).toEqual([])
  })

  it('wakes for Reconnect, and then reads the chat', async () => {
    show()
    fireEvent.click(await screen.findByRole('button', { name: 'Reconnect' }))
    await asked()
    await reaching('waking')
    expect(line()).toContain('Waking up sandbox…')
    await wake()
    await replay([message(0, 'What was said before')])
    expect(await screen.findByText('What was said before')).toBeVisible()
  })
})

describe('a machine that goes away while its chat is open', () => {
  const question = journal(2, {
    type: 'approval.requested',
    approvalId: 'approval',
    toolName: 'shell',
    summaryJson: '{}',
    options: [{ optionId: 'allow', name: 'Allow once', kind: 'allow_once' }],
  })
  const earlier = [message(0, 'Deploy it'), journal(1, { type: 'turn.started', turnId: 'turn' })]
  const open = async () => {
    host = { ...host, status: 'connected' }
    await refreshMachineInventory()
    show()
    await waitFor(() => expect(events.size).toBe(1))
    await replay([...earlier, question], 'turn')
    await screen.findByText('Deploy it')
  }
  const allow = async () => {
    const group = await screen.findByRole('group', { name: /^Approval requested/ })
    const root = await waitFor(() => group.querySelector('[data-ari-shield]')!.shadowRoot!)
    return within(root as unknown as HTMLElement).findByRole('button', { name: /Allow once/ })
  }

  it('stays readable and calm, and the next answer wakes it once', async () => {
    await open()
    await sleep()
    expect(screen.getByText('Deploy it')).toBeVisible()
    expect(line()).toContain('Not connected to sandbox.')
    expect(calls('machines.connect')).toEqual([])
    fireEvent.click(await allow())
    await asked()
    await reaching('waking')
    expect(line()).toContain('Waking up sandbox…')
    await wake()
    await waitFor(() => expect(commands()).toHaveLength(1))
    expect(commands()[0]).toMatchObject({ op: 'approval.respond', optionId: 'allow' })
  })

  it('wakes it to stop the turn', async () => {
    await open()
    await sleep()
    fireEvent.click(screen.getByRole('button', { name: /^Stop/ }))
    await asked()
    await wake()
    await waitFor(() => expect(commands()).toHaveLength(1))
    expect(commands()[0]).toMatchObject({ op: 'session.interrupt' })
  })

  it('sets a model chosen while it was away before the message goes out', async () => {
    host = { ...host, status: 'connected' }
    await refreshMachineInventory()
    show()
    await waitFor(() => expect(events.size).toBe(1))
    await replay([message(0, 'Deploy it')])
    const model = await screen.findByRole('button', { name: /^Model: / })
    await waitFor(() => expect(calls('machines.query').length).toBeGreaterThan(4))
    await sleep()
    fireEvent.click(model)
    await act(async () =>
      fireEvent.click(
        within(await screen.findByRole('listbox', { name: 'Models' })).getByText('GPT 6.1 Terra'),
      ),
    )
    await send('With the other model')
    await asked()
    await wake()
    await waitFor(() => expect(commands()).toHaveLength(2))
    expect(commands()[0]).toMatchObject({ op: 'session.update', modelId: 'gpt-6.1-terra' })
    expect(commands()[1]).toMatchObject({ op: 'session.prompt', text: 'With the other model' })
  })

  it('catches up with no message twice and none missing', async () => {
    await open()
    await sleep()
    await wake()
    await waitFor(() => expect(events.size).toBe(1))
    await replay([...earlier, question, message(3, 'Written meanwhile')], 'turn')
    await waitFor(() => expect(screen.getAllByText('Written meanwhile')).toHaveLength(1))
    expect(screen.getAllByText('Deploy it')).toHaveLength(1)
    expect(line()).not.toContain('Not connected to sandbox.')
  })
})
