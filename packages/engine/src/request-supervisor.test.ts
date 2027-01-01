import { access, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { delegationSettingsSchema, type ChildTask } from '@ari/contracts/agent-control'
import type { MessageOrigin } from '@ari/contracts/message'
import type { Session } from '@ari/contracts/session'
import { AgentControlService, type ControlHost } from './agent-control'
import { RequestSupervisor, type RequestHost } from './request-supervisor'
import { SessionStore } from './session-store'
import { decideCommand } from './dispatcher'
import { helmRow, helmSnapshot, turnRequester } from './helm'

let dir: string
let store: SessionStore
let service: AgentControlService
let host: RequestHost
let supervisor: RequestSupervisor
let seq = 0
const session = (id: string, parentSessionId?: string): Session => ({
  id,
  projectId: id === 'aria' ? 'helm' : 'project',
  title: id,
  driverKind: 'codex',
  modelId: 'model',
  permissionMode: 'full',
  status: 'idle',
  createdAt: 1,
  updatedAt: 1,
  ...(parentSessionId
    ? {
        parentSessionId,
        rootSessionId: 'lead',
        createdBy: { kind: 'session', sessionId: parentSessionId },
      }
    : id === 'lead'
      ? { createdBy: { kind: 'session', sessionId: 'aria' }, lead: true }
      : {}),
})
const notices = async (id: string) =>
  (await store.load(id)).messages.filter((message) => message.origin?.kind === 'coordination')
const inbox = async (id: string) => Object.values((await store.load(id)).inbox ?? {})

async function start(id: string, origin?: MessageOrigin): Promise<string> {
  await host.dispatch({ type: 'turn.start', sessionId: id, text: 'work', attachments: [] }, origin)
  return (await store.load(id)).activeTurnId!
}
async function settle(
  id: string,
  stopReason: 'completed' | 'interrupted' | 'error' = 'completed',
  errorMessage: string | null = null,
): Promise<void> {
  await store.append(id, {
    type: 'turn.settled',
    turnId: (await store.load(id)).activeTurnId!,
    stopReason,
    errorMessage,
  })
}
async function question(id = 'worker', inputId = 'question'): Promise<void> {
  await store.append(id, {
    type: 'input.requested',
    inputId,
    prompt: 'Which storage?',
    choicesJson: '["Settings","JSON"]',
  })
}
async function ready(): Promise<void> {
  await expect.poll(async () => (await inbox('aria')).length).toBe(1)
}
async function restart(): Promise<void> {
  await supervisor.close()
  for (const row of await store.listSessions()) await store.closeJournal(row.id)
  store = new SessionStore({ storage: 'jsonl', rootDir: dir })
  host.store = store
  service = new AgentControlService({ ...service.host, store })
  supervisor = new RequestSupervisor(host)
  supervisor.start()
}

/** Compare the real control and snapshot surfaces over the same saved journals. */
async function surfaces(callerId: string, targetId: string) {
  const context = await service.invoke(callerId, 'session.read', { targetSessionId: targetId })
  expect(context.ok).toBe(true)
  const read = (
    context as {
      result: Pick<
        ChildTask,
        'questionOwnerSessionId' | 'pendingInputs' | 'pendingApprovals' | 'lastSeq'
      >
    }
  ).result
  const status = await service.invoke(callerId, 'session.status', { recursive: true })
  expect(status.ok).toBe(true)
  const task = (status as { result: { tasks: ChildTask[] } }).result.tasks.find(
    (task) => task.sessionId === targetId,
  )!
  expect(task).toBeDefined()
  const rows = (await store.listSessions()).map((row) => ({ ...row, status: 'idle' as const }))
  const load = (id: string) => store.load(id)
  const view = { rows, state: load, load, projectName: () => 'Project' }
  const row = await helmRow(
    view,
    rows.find((row) => row.id === targetId)!,
  )
  const current = {
    questionOwnerSessionId: read.questionOwnerSessionId,
    pendingInputs: read.pendingInputs,
    pendingApprovals: read.pendingApprovals,
    lastSeq: read.lastSeq,
  }
  expect(task).toMatchObject(current)
  expect(row).toMatchObject({ ...current, workState: task.workState })
  const snapshot = await helmSnapshot(view, await store.load(callerId), [])
  return { read, task, row, snapshot }
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ari-request-sync-'))
  store = new SessionStore({ storage: 'jsonl', rootDir: dir })
  for (const row of [session('aria'), session('lead'), session('worker', 'lead')])
    await store.append(row.id, { type: 'session.created', session: row })
  host = {
    store,
    policy: () => delegationSettingsSchema.parse({ approvalMode: 'never' }),
    endCutOffTurn: async () => ({ accepted: false }),
    record: (id, event) => store.append(id, event),
    subscribe: (listener) => store.subscribe(listener),
    requestDelayMs: 60_000,
    dispatch: async (command, origin) => {
      if (!('sessionId' in command)) return { accepted: false }
      const decision = decideCommand(
        await store.load(command.sessionId),
        command,
        { turnId: `turn-${++seq}`, messageId: `message-${seq}` },
        origin,
      )
      for (const event of decision.events) await store.append(command.sessionId, event)
      return decision
    },
  }
  const controlHost: ControlHost = {
    ...host,
    store,
    version: 'test',
    providers: async () => [],
    create: async (row) => {
      await store.append(row.id, { type: 'session.created', session: row })
    },
    workspace: async () => dir,
    isolate: async () => ({ kind: 'project' }),
    diff: async () => ({}),
    integrate: async () => ({}),
    approve: async () => true,
    release: async () => undefined,
  }
  service = new AgentControlService(controlHost)
  host.notifyRequest = (senderId, recipientId, text, request, key) =>
    service.notifyRequest(senderId, recipientId, text, request, key)
  supervisor = new RequestSupervisor(host)
  await start('aria')
  await settle('aria')
  await start('lead', { kind: 'session', sessionId: 'aria' })
  await settle('lead')
  await start('worker', { kind: 'session', sessionId: 'lead' })
})

afterEach(async () => {
  await supervisor.close()
  for (const row of await store.listSessions()) await store.closeJournal(row.id)
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

it('holds disabled Aria attention across restart while its ordinary lead still wakes', async () => {
  host.ariaEnabled = () => false
  await question()
  supervisor.start()
  await ready()
  await supervisor.evaluate('aria')
  expect(await notices('aria')).toHaveLength(0)
  expect((await inbox('aria'))[0]?.status).toBe('pending')
  await supervisor.evaluate('lead')
  expect(await notices('lead')).toHaveLength(1)
  await restart()
  await supervisor.evaluate('aria')
  expect(await notices('aria')).toHaveLength(0)
  host.ariaEnabled = () => true
  await supervisor.evaluate('aria')
  expect(await notices('aria')).toHaveLength(1)
})

it('recovers an idle lead and Aria from a descendant question without granting Aria the lead answer', async () => {
  await question()
  supervisor.start()
  await ready()
  await supervisor.evaluate('aria')
  await supervisor.evaluate('lead')
  expect(await notices('aria')).toHaveLength(1)
  expect(await notices('lead')).toHaveLength(1)
  expect((await inbox('aria'))[0]).toMatchObject({
    status: 'delivering',
    consumedAt: null,
    request: { kind: 'input', ownerSessionId: 'lead', resolvedAt: null },
  })
  const current = await surfaces('aria', 'worker')
  expect(current.row).toMatchObject({ state: 'needs_agent', questionOwnerSessionId: 'lead' })
  expect(current.snapshot).toContain('question question, owner lead')
  expect(
    await service.invoke('aria', 'session.answer', {
      targetSessionId: 'worker',
      inputId: 'question',
      value: 'Settings',
      idempotencyKey: 'wrong-owner',
    }),
  ).toMatchObject({ ok: false, error: { code: 'scope_denied' } })
  expect(
    await service.invoke('lead', 'session.answer', {
      targetSessionId: 'worker',
      inputId: 'question',
      value: 'Settings',
      idempotencyKey: 'right-owner',
    }),
  ).toMatchObject({ ok: true })
  await expect.poll(async () => (await inbox('aria'))[0]?.request?.resolvedAt).not.toBeNull()
  expect((await inbox('aria'))[0]?.status).toBe('delivering')
})

it('holds a request behind a busy coordinator, then wakes once after settlement and ignores repeats', async () => {
  await start('aria')
  supervisor.start()
  await question()
  await ready()
  await supervisor.evaluate('aria')
  expect(await notices('aria')).toHaveLength(0)
  expect((await inbox('aria'))[0]?.status).toBe('pending')
  await settle('aria')
  await supervisor.evaluate('aria')
  await settle('aria')
  await question()
  await supervisor.evaluate('aria')
  expect(await notices('aria')).toHaveLength(1)
  expect(await inbox('aria')).toHaveLength(1)
})

it('routes questions on completion turns to their original requester and lets that requester answer', async () => {
  await start('lead', { kind: 'completion', sessionIds: ['worker'] })
  const current = (await store.load('lead')).activeTurnId!
  expect(turnRequester(await store.load('lead'), current)).toBe('aria')
  supervisor.start()
  await question('lead')
  await ready()
  await supervisor.evaluate('aria')
  expect(
    await service.invoke('aria', 'session.answer', {
      targetSessionId: 'lead',
      inputId: 'question',
      value: 'Settings',
      idempotencyKey: 'completion-answer',
    }),
  ).toMatchObject({ ok: true })
  expect((await store.load('lead')).pendingInputs).toHaveLength(0)
})

it('surfaces descendant approvals with human ownership and never answers them', async () => {
  supervisor.start()
  await store.append('worker', {
    type: 'approval.requested',
    approvalId: 'permission',
    toolName: 'shell',
    summaryJson: 'Run deployment?',
    options: [{ optionId: 'allow', name: 'Allow', kind: 'allow-once' }],
  })
  await ready()
  await supervisor.evaluate('aria')
  expect((await inbox('aria'))[0]).toMatchObject({
    request: { kind: 'approval', ownerSessionId: null },
  })
  expect((await inbox('aria'))[0]?.text).toContain('Do not answer it')
  const current = await surfaces('aria', 'worker')
  expect(current.row).toMatchObject({ state: 'needs_user', workState: 'blocked_on_user' })
  expect(current.snapshot).toContain('human approval permission: shell')
  expect(
    await service.invoke('lead', 'session.answer', {
      targetSessionId: 'worker',
      inputId: 'permission',
      value: 'allow',
      idempotencyKey: 'refuse-approval',
    }),
  ).toMatchObject({ ok: false, error: { code: 'invalid_request' } })
  expect((await store.load('worker')).pendingApprovals).toHaveLength(1)
})

it('cancels a stale wake when the request resolves during delivery preparation', async () => {
  supervisor.start()
  await question()
  await ready()
  const record = host.record.bind(host)
  host.record = async (id, event) => {
    const result = await record(id, event)
    if (
      id === 'aria' &&
      event.type === 'orchestration.operation.updated' &&
      event.operation.status === 'started'
    )
      await store.append('worker', {
        type: 'input.responded',
        inputId: 'question',
        value: 'Settings',
      })
    return result
  }
  await supervisor.evaluate('aria')
  expect(await notices('aria')).toHaveLength(0)
  await expect.poll(async () => (await inbox('aria'))[0]?.request?.resolvedAt).not.toBeNull()
})

it('cancels a wake when its inbox notice becomes resolved during preparation while the source question stays pending', async () => {
  supervisor.start()
  await question()
  await ready()
  const notice = (await inbox('aria'))[0]!
  const sourceTurnId = (await store.load('worker')).activeTurnId
  const record = host.record.bind(host)
  host.record = async (id, event) => {
    const result = await record(id, event)
    if (
      id === 'aria' &&
      event.type === 'orchestration.operation.updated' &&
      event.operation.method === 'request.notice.delivery' &&
      event.operation.status === 'started'
    )
      await record(id, {
        type: 'coordination.updated',
        message: { ...notice, request: { ...notice.request!, resolvedAt: Date.now() } },
      })
    return result
  }
  await supervisor.evaluate('aria')
  host.record = record
  expect(await notices('aria')).toHaveLength(0)
  expect(await store.load('worker')).toMatchObject({
    activeTurnId: sourceTurnId,
    pendingInputs: [{ inputId: 'question' }],
  })
  expect(
    Object.values((await store.load('aria')).orchestration?.operations ?? {}).find(
      (operation) => operation.method === 'request.notice.delivery',
    ),
  ).toMatchObject({ status: 'completed', result: { accepted: false } })
})

it('retains other pending batch notices for a later wake after one becomes consumed during preparation', async () => {
  supervisor.start()
  await question()
  await ready()
  const notice = (await inbox('aria'))[0]!
  await question('worker', 'other-question')
  await expect.poll(async () => (await inbox('aria')).length).toBe(2)
  const other = (await inbox('aria')).find((message) => message.messageId !== notice.messageId)!
  const record = host.record.bind(host)
  host.record = async (id, event) => {
    const result = await record(id, event)
    if (
      id === 'aria' &&
      event.type === 'orchestration.operation.updated' &&
      event.operation.method === 'request.notice.delivery' &&
      event.operation.status === 'started'
    )
      await record(id, {
        type: 'coordination.updated',
        message: { ...notice, status: 'consumed', consumedAt: Date.now() },
      })
    return result
  }
  await supervisor.evaluate('aria')
  host.record = record
  expect(await notices('aria')).toHaveLength(0)
  expect((await store.load('aria')).inbox?.[other.messageId]?.status).toBe('pending')
  expect(
    Object.values((await store.load('aria')).orchestration?.operations ?? {}).find(
      (operation) => operation.method === 'request.notice.delivery',
    ),
  ).toMatchObject({
    status: 'completed',
    result: { messageIds: [notice.messageId, other.messageId], accepted: false },
  })
  await supervisor.evaluate('aria')
  expect(await notices('aria')).toHaveLength(1)
  expect((await notices('aria'))[0]?.origin).toMatchObject({ messageIds: [other.messageId] })
  expect(JSON.stringify((await notices('aria'))[0]?.parts)).not.toContain(
    `[Inbox ${notice.messageId}]`,
  )
  expect((await store.load('aria')).inbox?.[other.messageId]?.status).toBe('delivering')
  await settle('aria')
  await supervisor.evaluate('aria')
  expect(await notices('aria')).toHaveLength(1)
})

it('rechecks the inbox after source eligibility reads yield to an acknowledgement', async () => {
  supervisor.start()
  await question()
  await ready()
  const notice = (await inbox('aria'))[0]!
  const sourceTurnId = (await store.load('worker')).activeTurnId
  let prepared = false
  const record = host.record.bind(host)
  host.record = async (id, event) => {
    const result = await record(id, event)
    if (
      id === 'aria' &&
      event.type === 'orchestration.operation.updated' &&
      event.operation.method === 'request.notice.delivery' &&
      event.operation.status === 'started'
    )
      prepared = true
    return result
  }
  const loadOutline = store.loadOutline.bind(store)
  const read = vi.spyOn(store, 'loadOutline').mockImplementation(async (id) => {
    const result = await loadOutline(id)
    if (prepared && id === 'worker') {
      prepared = false
      await record('aria', {
        type: 'coordination.updated',
        message: { ...notice, status: 'consumed', consumedAt: Date.now() },
      })
    }
    return result
  })
  await supervisor.evaluate('aria')
  read.mockRestore()
  host.record = record
  expect(await notices('aria')).toHaveLength(0)
  expect(await store.load('worker')).toMatchObject({
    activeTurnId: sourceTurnId,
    pendingInputs: [{ inputId: 'question' }],
  })
  expect((await inbox('aria'))[0]?.status).toBe('consumed')
})

it('reconciles an accepted wake after a lost delivery receipt without a duplicate provider submission', async () => {
  supervisor.start()
  await question()
  await ready()
  const record = host.record.bind(host)
  host.record = async (id, event) => {
    if (
      id === 'aria' &&
      event.type === 'coordination.updated' &&
      event.message.status === 'delivering'
    )
      throw new Error('crash before receipt')
    return record(id, event)
  }
  await supervisor.evaluate('aria')
  expect(await notices('aria')).toHaveLength(1)
  expect((await inbox('aria'))[0]?.status).toBe('pending')
  host.record = record
  await restart()
  await supervisor.evaluate('aria')
  expect(await notices('aria')).toHaveLength(1)
  expect((await inbox('aria'))[0]?.status).toBe('delivering')
})

it('retains uncertain submission state across restart and never resends it automatically', async () => {
  supervisor.start()
  await question()
  await ready()
  const dispatch = host.dispatch.bind(host)
  host.dispatch = async (command, origin) => {
    if ('sessionId' in command && command.sessionId === 'aria')
      throw new Error('connection lost during submission')
    return dispatch(command, origin)
  }
  await supervisor.evaluate('aria')
  host.dispatch = dispatch
  await restart()
  await supervisor.evaluate('aria')
  await supervisor.evaluate('aria')
  expect(await notices('aria')).toHaveLength(0)
  expect((await inbox('aria'))[0]?.status).toBe('uncertain')
  expect(
    Object.values((await store.load('aria')).orchestration?.operations ?? {}).some(
      (operation) => operation.status === 'uncertain',
    ),
  ).toBe(true)
})

it('exposes descendants, request ids and journal freshness through Aria status and context', async () => {
  await question()
  const status = await service.invoke('aria', 'session.status', { recursive: true })
  expect(status.ok).toBe(true)
  const tasks = (status as { result: { tasks: { sessionId: string }[] } }).result.tasks
  expect(tasks.find((task) => task.sessionId === 'worker')).toMatchObject({
    sessionId: 'worker',
    workState: 'blocked_on_parent',
    questionOwnerSessionId: 'lead',
    pendingInputs: [
      { inputId: 'question', prompt: 'Which storage?', choicesJson: '["Settings","JSON"]' },
    ],
    lastSeq: (await store.load('worker')).lastSeq,
  })
  const context = await service.invoke('aria', 'session.read', { targetSessionId: 'worker' })
  expect(context).toMatchObject({
    ok: true,
    result: {
      pendingInputs: [{ inputId: 'question' }],
      questionOwnerSessionId: 'lead',
      lastSeq: (await store.load('worker')).lastSeq,
    },
  })
  const rows = await store.listSessions()
  const staleRows = rows.map((row) => ({ ...row, status: 'idle' as const }))
  const snapshot = await helmSnapshot(
    {
      rows: staleRows,
      state: (id) => store.load(id),
      load: (id) => store.load(id),
      projectName: () => 'Project',
    },
    await store.load('aria'),
    [],
  )
  expect(snapshot).toContain('question question, owner lead')
  expect(snapshot).toContain('waiting for delegated work')
})

it('keeps human-started questions with the human and refuses a stopped coordinator wake', async () => {
  await settle('worker')
  await start('worker')
  supervisor.start()
  await question()
  await supervisor.evaluate('aria')
  expect(await inbox('aria')).toHaveLength(0)
  const current = await surfaces('aria', 'worker')
  expect(current.row).toMatchObject({ state: 'needs_user', questionOwnerSessionId: null })
  expect(current.snapshot).toContain('question question, owner human')
  expect(
    await service.invoke('aria', 'session.answer', {
      targetSessionId: 'worker',
      inputId: 'question',
      value: 'Settings',
      idempotencyKey: 'human-question',
    }),
  ).toMatchObject({ ok: false, error: { code: 'scope_denied' } })
  await store.append('aria', {
    type: 'turn.settled',
    turnId: 'stop',
    stopReason: 'interrupted',
    errorMessage: null,
  })
  await supervisor.evaluate('aria')
  expect(await notices('aria')).toHaveLength(0)
})

it('keeps approved live delivery separate from consumption and never wakes again for it', async () => {
  await start('aria')
  const deliveries: string[] = []
  service.host.canDeliverCoordination = (id) => id === 'aria'
  service.host.deliverCoordination = async (message) => {
    deliveries.push(message.messageId)
    expect(await service.invoke('aria', 'session.inbox', {})).toMatchObject({
      ok: true,
      result: { messages: [{ status: 'delivering' }] },
    })
    return true
  }
  supervisor.start()
  await question()
  await ready()
  await expect.poll(async () => (await inbox('aria'))[0]?.status).toBe('delivered')
  expect(deliveries).toHaveLength(1)
  await settle('aria')
  await supervisor.evaluate('aria')
  expect(await notices('aria')).toHaveLength(0)
  expect((await inbox('aria'))[0]?.consumedAt).toBeNull()
})

it('wakes an idle coordinator for an explicit parent note but keeps downstream notes for the next assignment', async () => {
  supervisor.start()
  await start('lead', { kind: 'session', sessionId: 'aria' })
  const parentNote = await service.invoke('lead', 'session.message', {
    targetSessionId: 'parent',
    text: 'Need a storage decision from you.',
    idempotencyKey: 'parent-note',
  })
  expect(parentNote).toMatchObject({ ok: true, result: { status: 'pending' } })
  await supervisor.evaluate('aria')
  expect(await notices('aria')).toHaveLength(1)
  expect((await inbox('aria'))[0]).toMatchObject({ status: 'delivering', consumedAt: null })
  await settle('worker')
  await service.invoke('aria', 'session.message', {
    targetSessionId: 'worker',
    text: 'Use Settings when you continue.',
    idempotencyKey: 'downstream-note',
  })
  await supervisor.evaluate('worker')
  expect(await notices('worker')).toHaveLength(0)
  expect((await inbox('worker'))[0]?.status).toBe('pending')
})

it('holds attention at the automatic-turn cap until a human returns', async () => {
  for (let index = 0; index < 8; index++) {
    await start('aria', {
      kind: 'coordination',
      deliveryId: `cap-${index}`,
      messageIds: [`cap-inbox-${index}`],
    })
    await settle('aria')
  }
  supervisor.start()
  await question()
  await ready()
  await supervisor.evaluate('aria')
  expect((await inbox('aria'))[0]?.status).toBe('pending')
  expect(await notices('aria')).toHaveLength(8)
  await start('aria')
  await settle('aria')
  await supervisor.evaluate('aria')
  expect(await notices('aria')).toHaveLength(9)
})

it('refuses a stale answer if a later human turn reuses the provider input id', async () => {
  await start('lead', { kind: 'session', sessionId: 'aria' })
  await question('lead')
  const dispatch = service.host.dispatch.bind(service.host)
  service.host.dispatch = async (command, origin) => {
    if (command.type === 'input.respond') {
      await settle('lead')
      await start('lead')
      await question('lead')
    }
    return dispatch(command, origin)
  }
  expect(
    await service.invoke('aria', 'session.answer', {
      targetSessionId: 'lead',
      inputId: 'question',
      value: 'Settings',
      idempotencyKey: 'stale-answer',
    }),
  ).toMatchObject({ ok: false, error: { code: 'invalid_request' } })
  expect((await store.load('lead')).pendingInputs).toHaveLength(1)
})

it.each(['deleted', 'archived'] as const)(
  'keeps notice, read, status and snapshot owners consistent after the old Aria topic was %s',
  async (removed) => {
    await start('lead', { kind: 'session', sessionId: 'aria' })
    await store.append('aria2', {
      type: 'session.created',
      session: { ...session('aria'), id: 'aria2' },
    })
    await start('aria2')
    await settle('aria2')
    if (removed === 'deleted') await store.destroy('aria')
    else await store.append('aria', { type: 'session.updated', archived: true })
    supervisor.start()
    await question('lead')
    await expect.poll(async () => (await inbox('aria2')).length).toBe(1)
    expect((await inbox('aria2'))[0]?.request?.ownerSessionId).toBe('aria2')
    const load = vi.spyOn(store, 'load')
    const current = await surfaces('aria2', 'lead')
    expect(current.row).toMatchObject({ state: 'needs_agent', questionOwnerSessionId: 'aria2' })
    expect(current.snapshot).toContain('question question, owner aria2')
    expect(current.snapshot).not.toContain('question question, owner aria:')
    if (removed === 'deleted') {
      expect(load.mock.calls.some(([id]) => id === 'aria')).toBe(false)
      await expect(access(join(dir, 'aria'))).rejects.toMatchObject({ code: 'ENOENT' })
    }
    load.mockRestore()
    expect(
      await service.invoke('aria2', 'session.answer', {
        targetSessionId: 'lead',
        inputId: 'question',
        value: 'Settings',
        idempotencyKey: 'new-topic-answer',
      }),
    ).toMatchObject({ ok: true })
  },
)

it('keeps a root waiting for its queued descendants instead of reporting a final result', async () => {
  await settle('worker')
  await service.invoke('lead', 'session.prompt', {
    targetSessionId: 'worker',
    text: 'Queued continuation',
    idempotencyKey: 'queued-worker',
  })
  const tasks = await service.tasks('aria', true)
  expect(tasks.find((task) => task.sessionId === 'lead')?.workState).toBe('waiting_for_children')
  expect(tasks.find((task) => task.sessionId === 'worker')?.queuedMessages).toBe(1)
})

it.each([
  ['completed', 'completed'],
  ['error', 'failed'],
] as const)(
  'keeps a %s root outcome behind descendant work and newer assignments',
  async (stopReason, label) => {
    const turnId = await start('lead', { kind: 'session', sessionId: 'aria' })
    await store.append('lead', {
      type: 'assistant.parts.appended',
      messageId: 'old-root-reply',
      parts: [{ type: 'text', text: 'Old root reply' }],
    })
    await settle('lead', stopReason, stopReason === 'error' ? 'Old root error' : null)
    await store.append('aria', {
      type: 'child.session.settled',
      childSessionId: 'lead',
      turnId,
      stopReason,
    })
    const waiting = async () => {
      const current = await surfaces('aria', 'lead')
      expect(current.row).toMatchObject({
        state: 'idle',
        workState: 'waiting_for_children',
        latestTurn: null,
        preview: null,
      })
      expect(current.snapshot).toContain('waiting for delegated work')
      expect(current.snapshot).not.toContain('Old root error')
      expect(current.snapshot).not.toContain('Finished in the last day')
    }
    // A settled root still coordinates a live, parent-owned question.
    supervisor.start()
    await question()
    await ready()
    expect((await inbox('aria'))[0]?.request?.ownerSessionId).toBe('lead')
    expect((await surfaces('aria', 'worker')).row.questionOwnerSessionId).toBe('lead')
    await waiting()

    await settle('worker')
    expect(
      await service.invoke('lead', 'session.prompt', {
        targetSessionId: 'worker',
        text: 'Queued continuation',
        idempotencyKey: 'joint-queued-worker',
      }),
    ).toMatchObject({ ok: true })
    await waiting()
    await host.dispatch({
      type: 'message.dequeue',
      sessionId: 'worker',
      text: 'Queued continuation',
      attachments: [],
    })

    // An undelivered descendant completion also keeps the root waiting.
    await store.append('lead', {
      type: 'child.session.settled',
      childSessionId: 'worker',
      turnId: (await store.load('worker')).lastTurn!.turnId,
      stopReason: 'completed',
    })
    await waiting()
    expect(
      await service.invoke('lead', 'session.read', { targetSessionId: 'worker' }),
    ).toMatchObject({ ok: true })
    const finished = await surfaces('aria', 'lead')
    expect(finished.row).toMatchObject({
      state: 'idle',
      workState: 'result_available',
      latestTurn: { turnId, stopReason },
      preview: 'Old root reply',
    })
    expect(finished.snapshot).toContain(`started by you: ${label}`)

    await host.dispatch(
      {
        type: 'message.enqueue',
        sessionId: 'lead',
        text: 'New assignment',
        attachments: [],
        hold: true,
      },
      { kind: 'session', sessionId: 'aria' },
    )
    const queued = await surfaces('aria', 'lead')
    expect(queued.row).toMatchObject({ state: 'queued', latestTurn: null, preview: null })
    expect(queued.snapshot).not.toContain('Old root error')
    await host.dispatch({
      type: 'message.dequeue',
      sessionId: 'lead',
      text: 'New assignment',
      attachments: [],
    })
    await start('lead', { kind: 'session', sessionId: 'aria' })
    await question('lead', 'new-question')
    const active = await surfaces('aria', 'lead')
    expect(active.row).toMatchObject({
      state: 'needs_agent',
      questionOwnerSessionId: 'aria',
      latestTurn: null,
      preview: null,
    })
    expect(active.snapshot).toContain('question new-question, owner aria')
    expect(active.snapshot).not.toContain('Old root error')
  },
)

it('awaits in-flight request persistence on shutdown and starts no late coordinator turn', async () => {
  let entered!: () => void
  let release!: () => void
  const blocked = new Promise<void>((resolve) => {
    entered = resolve
  })
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const record = host.record.bind(host)
  delete host.notifyRequest
  host.record = async (id, event) => {
    if (event.type === 'coordination.updated' && event.message.status === 'pending') {
      entered()
      await gate
    }
    return record(id, event)
  }
  supervisor.start()
  await question()
  await blocked
  let closed = false
  const closing = supervisor.close().then(() => {
    closed = true
  })
  await Promise.resolve()
  expect(closed).toBe(false)
  release()
  await closing
  expect(await notices('aria')).toHaveLength(0)
  expect(await inbox('lead')).toHaveLength(1)
})

it.each([
  ['cut off by Ari', 'from another machine', true, 'box', 1],
  ['cut off by Ari', 'from here', true, undefined, 0],
  ['stopped by the user', 'from another machine', false, 'box', 0],
] as const)(
  'after a turn that was %s, a question %s that comes in later starts a turn or not',
  async (_, __, cutOff, machine, count) => {
    await start('aria')
    if (machine)
      await store.append('worker', {
        type: 'session.created',
        session: { ...session('worker', 'lead'), machine: { id: 'm', name: machine } },
      })
    await question('worker', 'before')
    supervisor.start()
    await ready()
    const turnId = (await store.load('aria')).activeTurnId!
    await store.append('aria', {
      type: 'turn.settled',
      turnId,
      stopReason: 'interrupted',
      errorMessage: null,
      ...(cutOff ? { cutOff } : {}),
    })
    await restart()
    await supervisor.evaluate('aria')
    // It waited already when Ari ended, and nothing starts only because Ari opened.
    expect(await notices('aria')).toHaveLength(0)
    await question('worker', 'after')
    await expect.poll(async () => (await inbox('aria')).length).toBe(2)
    await supervisor.evaluate('aria')
    await supervisor.evaluate('aria')
    const sent = await notices('aria')
    expect(sent).toHaveLength(count)
    for (const { origin } of sent)
      expect(origin).toMatchObject({ messageIds: [expect.any(String)] })
    await start('aria')
    await settle('aria')
    await supervisor.evaluate('aria')
    expect(await notices('aria')).toHaveLength(count + 1)
  },
)
