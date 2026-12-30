import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  ControlFailure,
  delegationSettingsSchema,
  type ScheduledRoutine,
} from '@ari/contracts/agent-control'
import type { Session } from '@ari/contracts/session'
import { AgentControlService, type ControlHost } from './agent-control'
import { SessionStore } from './session-store'
import { decideCommand } from './dispatcher'
import { neonThemeExample } from '@ari/contracts/themes'
import { weatherWidgetExample } from '@ari/contracts/widgets'

it('installs a widget once per key and refuses one that breaks the schema', async () => {
  const install = vi.fn(async () => ({ widgets: [weatherWidgetExample] }))
  host.widgets = {
    schema: () => ({}),
    list: () => ({ widgets: [] }),
    validate: () => ({ valid: true }),
    install,
    remove: async () => ({ widgets: [] }),
  }
  const params = { widget: weatherWidgetExample, idempotencyKey: 'widget-one' }
  expect(await service.invoke(root.id, 'widget.install', params)).toMatchObject({ ok: true })
  expect(await service.invoke(root.id, 'widget.install', params)).toMatchObject({ ok: true })
  expect(install).toHaveBeenCalledOnce()
  const refused = await service.invoke(root.id, 'widget.install', {
    widget: { ...weatherWidgetExample, network: ['https://evil.example/x'] },
    idempotencyKey: 'widget-two',
  })
  expect(refused).toMatchObject({ ok: false, error: { code: 'invalid_request' } })
  if (!refused.ok) expect(refused.error.message).toContain('bare host name')
  expect(install).toHaveBeenCalledOnce()
  delete host.widgets
  expect(await service.invoke(root.id, 'widget.list', {})).toMatchObject({
    ok: false,
    error: { code: 'unsupported' },
  })
})

it('allows authenticated theme authoring and deduplicates installs without exposing renderer code', async () => {
  const install = vi.fn(async () => ({ installed: true }))
  const screenshot = vi.fn(async () => ({ path: '/tmp/ari.png', width: 10, height: 10 }))
  const themes: NonNullable<ControlHost['themes']> = {
    schema: () => ({}),
    list: () => ({ themes: [] }),
    validate: async () => ({ valid: true }),
    install,
    preview: () => ({}),
    remove: async () => ({}),
    reset: async () => ({}),
    screenshot,
  }
  host.themes = themes
  const params = { theme: neonThemeExample, preview: true, idempotencyKey: 'theme-one' }
  expect(await service.invoke(root.id, 'theme.install', params)).toMatchObject({ ok: true })
  expect(await service.invoke(root.id, 'theme.install', params)).toMatchObject({ ok: true })
  expect(install).toHaveBeenCalledOnce()
  expect(
    await service.invoke(root.id, 'theme.install', {
      ...params,
      theme: { ...neonThemeExample, css: 'body{background:url(https://example.com/x.png)}' },
    }),
  ).toMatchObject({ ok: false, error: { code: 'invalid_request' } })
  expect(install).toHaveBeenCalledOnce()
  themes.validate = async () => {
    throw new Error('fg on surface-1 needs 4.5:1 contrast.')
  }
  const invalid = await service.invoke(root.id, 'theme.validate', { theme: neonThemeExample })
  expect(invalid).toMatchObject({ ok: false, error: { code: 'invalid_request' } })
  if (!invalid.ok) expect(invalid.error.message).toContain('contrast')
  expect(await service.invoke(root.id, 'theme.screenshot', {})).toMatchObject({
    ok: true,
    result: { path: '/tmp/ari.png' },
  })
  themes.validate = async () => ({ valid: true })
  expect(
    await service.invoke(root.id, 'theme.install', {
      ...params,
      idempotencyKey: 'theme-two',
      assetsDir: '/themes/one-piece',
    }),
  ).toMatchObject({ ok: true })
  expect(install).toHaveBeenLastCalledWith(neonThemeExample, true, {
    assetsDir: '/themes/one-piece',
  })
})

let dir: string
let store: SessionStore
let host: ControlHost
let service: AgentControlService
let seq = 0
/** The unit host has no engine drain; tests turn this off to observe the hold. */
let drainHeld = true
const root: Session = {
  id: 'root',
  projectId: 'p',
  title: 'Root',
  driverKind: 'claude',
  modelId: null,
  permissionMode: 'ask',
  status: 'idle',
  createdAt: 1,
  updatedAt: 1,
}
const routines: ScheduledRoutine[] = []
const spawn = {
  title: 'Worker',
  driverKind: 'claude',
  workspaceMode: 'shared',
  prompt: 'Implement',
  idempotencyKey: 'one',
}

it('keeps ordinary worker control available while refusing Aria callers when the experiment is off', async () => {
  host.ariaEnabled = () => false
  await store.append('aria', {
    type: 'session.created',
    session: { ...root, id: 'aria', projectId: 'helm' },
  })
  expect(await service.invoke('aria', 'runtime.info', {})).toMatchObject({
    ok: false,
    error: { code: 'scope_denied' },
  })
  expect(await service.invoke(root.id, 'runtime.info', {})).toMatchObject({
    ok: true,
    result: { caller: { aria: false } },
  })
  const launched = await service.invoke(root.id, 'session.spawn', spawn)
  expect(launched).toMatchObject({ ok: true, result: { child: { parentSessionId: root.id } } })
  expect(await service.invoke(root.id, 'session.status', {})).toMatchObject({ ok: true })
})

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ari-control-'))
  store = new SessionStore({ storage: 'jsonl', rootDir: dir })
  await store.append(root.id, { type: 'session.created', session: root })
  host = {
    store,
    version: 'test',
    policy: () =>
      delegationSettingsSchema.parse({ approvalMode: 'never', allowSharedWorkspace: true }),
    providers: async () => [
      { driverKind: 'claude', available: true, models: [{ id: 'model', label: 'Model' }] },
    ],
    create: async (session) => {
      await store.append(session.id, { type: 'session.created', session })
    },
    dispatch: async (command, origin) => {
      if (!('sessionId' in command)) return { accepted: false }
      const decision = decideCommand(
        await store.load(command.sessionId),
        command,
        { turnId: `t${++seq}`, messageId: `m${seq}` },
        origin,
      )
      for (const event of decision.events) await store.append(command.sessionId, event)
      if (drainHeld && command.type === 'message.enqueue' && command.hold === true) {
        const fresh = await store.load(command.sessionId)
        if (fresh.session && fresh.activeTurnId === null) {
          // Starting a queued message consumes it, as the engine's drain does.
          await store.append(command.sessionId, {
            type: 'message.dequeued',
            text: command.text,
            attachments: command.attachments ?? [],
            ...(origin ? { origin } : {}),
          })
          const drained = await store.load(command.sessionId)
          const started = decideCommand(
            drained,
            {
              type: 'turn.start',
              sessionId: command.sessionId,
              text: command.text,
              attachments: command.attachments ?? [],
            },
            { turnId: `t${++seq}`, messageId: `m${seq}` },
            origin,
          )
          for (const event of started.events) await store.append(command.sessionId, event)
        }
      }
      return decision
    },
    record: (id, event) => store.append(id, event),
    subscribe: (listener) => store.subscribe(listener),
    workspace: async () => dir,
    isolate: async () => {
      throw new Error('unexpected isolated spawn')
    },
    diff: async () => ({}),
    integrate: async () => ({}),
    approve: async () => true,
    release: async () => undefined,
    routines: {
      add: async (input) => {
        const entry: ScheduledRoutine = {
          id: `routine-${String(routines.length + 1)}`,
          sessionId: input.sessionId,
          prompt: input.prompt,
          at: input.at,
          everyMs: input.everyMs ?? null,
        }
        routines.push(entry)
        return entry
      },
      list: () => routines,
      remove: async (id) => {
        const index = routines.findIndex((entry) => entry.id === id)
        if (index === -1) return false
        routines.splice(index, 1)
        return true
      },
    },
  }
  routines.length = 0
  drainHeld = true
  service = new AgentControlService(host)
})
afterEach(async () => {
  for (const row of await store.listSessions()) await store.closeJournal(row.id)
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

it('creates projects for Aria only and persists idempotent results across runtime restarts', async () => {
  const aria = { ...root, id: 'aria', projectId: 'helm' }
  await store.append(aria.id, { type: 'session.created', session: aria })
  let calls = 0
  host.createProject = async (input) => {
    calls++
    return { projectId: 'new-project', name: input.name, path: input.path ?? dir, created: true }
  }
  const params = { name: 'Garden', path: dir, idempotencyKey: 'garden' }
  expect(await service.invoke('root', 'projects.create', params)).toMatchObject({
    ok: false,
    error: { code: 'scope_denied' },
  })
  expect(calls).toBe(0)
  const results = await Promise.all(
    Array.from({ length: 3 }, () => service.invoke('aria', 'projects.create', params)),
  )
  expect(results[0]).toEqual({
    ok: true,
    result: { projectId: 'new-project', name: 'Garden', path: dir, created: true },
  })
  expect(results.every((result) => JSON.stringify(result) === JSON.stringify(results[0]))).toBe(
    true,
  )
  expect(await new AgentControlService(host).invoke('aria', 'projects.create', params)).toEqual(
    results[0],
  )
  expect(calls).toBe(1)
  expect(
    await service.invoke('aria', 'projects.create', { ...params, name: 'Other' }),
  ).toMatchObject({ ok: false, error: { code: 'invalid_request' } })
})

it('rejects invalid project creation input and reports hosts without project creation support', async () => {
  await store.append('aria', {
    type: 'session.created',
    session: { ...root, id: 'aria', projectId: 'helm' },
  })
  expect(
    await service.invoke('aria', 'projects.create', { name: ' ', idempotencyKey: 'empty' }),
  ).toMatchObject({ ok: false, error: { code: 'invalid_request' } })
  expect(
    await service.invoke('aria', 'projects.create', {
      name: 'Garden',
      idempotencyKey: 'unsupported',
    }),
  ).toMatchObject({ ok: false, error: { code: 'unsupported' } })
})

it('deduplicates concurrent spawn retries and sends the assignment exactly once', async () => {
  const replies = await Promise.all(
    Array.from({ length: 5 }, () => service.invoke('root', 'session.spawn', spawn)),
  )
  expect(replies.every((r) => r.ok)).toBe(true)
  expect(new Set(replies.map((r) => JSON.stringify(r))).size).toBe(1)
  const child = (await store.listSessions()).find((s) => s.parentSessionId === 'root')!
  const model = await store.load(child.id)
  expect(model.messages).toHaveLength(1)
  expect(model.messages[0]?.origin).toEqual({ kind: 'session', sessionId: 'root' })
  expect(
    await service.invoke('root', 'session.spawn', { ...spawn, title: 'Different' }),
  ).toMatchObject({ ok: false, error: { code: 'invalid_request' } })
})

it('spawns workers without a delegation approval under the default policy', async () => {
  host.policy = () => delegationSettingsSchema.parse({ allowSharedWorkspace: true })
  host.approve = async () => {
    throw new Error('The default policy must not ask for delegation approval')
  }
  expect(await service.invoke('root', 'session.spawn', spawn)).toMatchObject({ ok: true })
  expect(
    await service.invoke('root', 'session.spawn', { ...spawn, idempotencyKey: 'two' }),
  ).toMatchObject({ ok: true })
  expect((await store.listSessions()).filter((row) => row.parentSessionId === 'root')).toHaveLength(
    2,
  )
})

it('queues delegated work at the cap and prevents recursion and escalation', async () => {
  drainHeld = false
  host.policy = () =>
    delegationSettingsSchema.parse({
      approvalMode: 'never',
      allowSharedWorkspace: true,
      maxConcurrentChildren: 1,
    })
  const replies = await Promise.all(
    ['one', 'two'].map((idempotencyKey) =>
      service.invoke('root', 'session.spawn', { ...spawn, idempotencyKey }),
    ),
  )
  expect(replies.every((reply) => reply.ok)).toBe(true)
  const children = (await store.listSessions()).filter((s) => s.parentSessionId === 'root')
  expect(children).toHaveLength(2)
  for (const child of children) {
    const model = await store.load(child.id)
    expect(model.activeTurnId).toBeNull()
    expect(model.queuedMessages).toMatchObject([{ text: 'Implement', held: true }])
  }
  // Stopping a child that never got a slot drops its held work for good.
  await service.invoke('root', 'session.stop', {
    targetSessionId: children[0]!.id,
    idempotencyKey: 'stop',
  })
  expect((await store.load(children[0]!.id)).queuedMessages).toHaveLength(0)
  const child = children[0]!
  expect(await service.invoke(child.id, 'session.spawn', spawn)).toMatchObject({
    error: { code: 'max_depth' },
  })
  expect(
    await service.invoke('root', 'session.spawn', {
      ...spawn,
      idempotencyKey: 'full',
      permissionMode: 'full',
    }),
  ).toMatchObject({ error: { code: 'scope_denied' } })
})

it('refuses a spawn once the tree is over its budget', async () => {
  host.policy = () =>
    delegationSettingsSchema.parse({
      approvalMode: 'never',
      allowSharedWorkspace: true,
      maxTreeTokens: 100,
    })
  host.treeSpend = async () => ({ tokens: 100, costUsd: 0, unpricedSessions: 0, sessions: 1 })
  expect(await service.invoke('root', 'session.spawn', spawn)).toMatchObject({
    error: { code: 'budget_exceeded' },
  })
  expect(await store.listSessions()).toHaveLength(1)
  expect(await service.invoke('root', 'runtime.info', {})).toMatchObject({
    ok: true,
    result: { limits: { spend: { tokens: 100 } } },
  })
})

it('reports approval-pending distinctly and never mints an orphan child', async () => {
  host.policy = () =>
    delegationSettingsSchema.parse({ approvalMode: 'first-per-root', allowSharedWorkspace: true })
  let resolveApproval!: (allowed: boolean) => void
  let approvals = 0
  host.approve = async () => {
    approvals++
    return new Promise<boolean>((resolve) => {
      resolveApproval = resolve
    })
  }
  const controller = new AbortController()
  const waiting = service.invoke('root', 'session.spawn', spawn, controller.signal)
  while (approvals === 0) await new Promise((resolve) => setTimeout(resolve, 5))
  controller.abort()
  await expect(waiting).resolves.toMatchObject({
    ok: false,
    error: { code: 'delegation_approval_pending' },
  })
  // The user grants after the caller went away: no orphan child is created…
  resolveApproval(true)
  await new Promise((resolve) => setTimeout(resolve, 10))
  expect((await store.listSessions()).filter((s) => s.parentSessionId === 'root')).toHaveLength(0)
  // …and the retry rides the cached grant without opening a second card.
  await expect(service.invoke('root', 'session.spawn', spawn)).resolves.toMatchObject({
    ok: true,
  })
  expect(approvals).toBe(1)
  expect((await store.listSessions()).filter((s) => s.parentSessionId === 'root')).toHaveLength(1)
})

it('denies unrelated transcripts, forged senders and unavailable models', async () => {
  await host.create({ ...root, id: 'other' })
  expect(await service.invoke('root', 'session.read', { targetSessionId: 'other' })).toMatchObject({
    error: { code: 'scope_denied' },
  })
  expect(
    await service.invoke('root', 'session.message', {
      targetSessionId: 'self',
      text: 'Hi',
      origin: { kind: 'human' },
      idempotencyKey: 'fake',
    }),
  ).toMatchObject({ error: { code: 'invalid_request' } })
  expect(
    await service.invoke('root', 'session.spawn', { ...spawn, modelId: 'missing' }),
  ).toMatchObject({ error: { code: 'model_unavailable' } })
})

it('requires approval, rechecks changed policy and denies sibling/cross-project access', async () => {
  host.policy = () =>
    delegationSettingsSchema.parse({ approvalMode: 'first-per-root', allowSharedWorkspace: true })
  host.approve = async () => false
  expect(await service.invoke('root', 'session.spawn', spawn)).toMatchObject({
    error: { code: 'delegation_approval_required' },
  })
  expect(await store.listSessions()).toHaveLength(1)
  host.approve = async () => {
    host.policy = () => delegationSettingsSchema.parse({ enabled: false })
    return true
  }
  expect(
    await service.invoke('root', 'session.spawn', { ...spawn, idempotencyKey: 'changed-policy' }),
  ).toMatchObject({ error: { code: 'delegation_disabled' } })
  await host.create({ ...root, id: 'sibling-a', parentSessionId: 'root', rootSessionId: 'root' })
  await host.create({ ...root, id: 'sibling-b', parentSessionId: 'root', rootSessionId: 'root' })
  await host.create({ ...root, id: 'foreign', projectId: 'elsewhere' })
  for (const targetSessionId of ['sibling-b', 'foreign']) {
    expect(await service.invoke('sibling-a', 'session.read', { targetSessionId })).toMatchObject({
      error: { code: 'scope_denied' },
    })
  }
})

it('stores coordination in the parent inbox without queueing assignments', async () => {
  await service.invoke('root', 'session.spawn', spawn)
  const child = (await store.listSessions()).find((s) => s.parentSessionId === 'root')!
  for (const key of ['first', 'second'])
    expect(
      await service.invoke(child.id, 'session.message', {
        targetSessionId: 'parent',
        text: key,
        idempotencyKey: key,
      }),
    ).toMatchObject({ ok: true, result: { status: 'pending', senderSessionId: child.id } })
  const parent = await store.load('root')
  expect(Object.values(parent.inbox ?? {})).toHaveLength(2)
  expect(parent.queuedMessages).toEqual([])
  expect(parent.activeTurnId).toBeNull()
})

it('waits for a captured child set and cancels on disconnect', async () => {
  await service.invoke('root', 'session.spawn', spawn)
  const child = (await store.listSessions()).find((s) => s.parentSessionId === 'root')!
  const turn = (await store.load(child.id)).activeTurnId!
  const waiting = service.invoke('root', 'session.wait', { targetSessionIds: [child.id] })
  await store.append(child.id, {
    type: 'turn.settled',
    turnId: turn,
    stopReason: 'completed',
    errorMessage: null,
  })
  expect(await waiting).toMatchObject({
    ok: true,
    result: [{ sessionId: child.id, turnId: turn, stopReason: 'completed' }],
  })
  await service.invoke('root', 'session.prompt', {
    targetSessionId: child.id,
    text: 'More',
    idempotencyKey: 'more',
  })
  const controller = new AbortController()
  const cancelled = service.invoke(
    'root',
    'session.wait',
    { targetSessionIds: [child.id] },
    controller.signal,
  )
  controller.abort()
  expect(await cancelled).toMatchObject({ error: { code: 'wait_cancelled' } })
})

it('lets a parent destroy a child and refuses self or unrelated sessions', async () => {
  await service.invoke('root', 'session.spawn', spawn)
  const child = (await store.listSessions()).find((s) => s.parentSessionId === 'root')!
  await host.create({
    ...root,
    id: 'grand',
    parentSessionId: child.id,
    rootSessionId: 'root',
  })
  expect(
    await service.invoke('root', 'session.destroy', {
      targetSessionId: 'self',
      idempotencyKey: 'me',
    }),
  ).toMatchObject({ error: { code: 'scope_denied' } })
  await host.create({ ...root, id: 'other' })
  expect(
    await service.invoke('root', 'session.destroy', {
      targetSessionId: 'other',
      idempotencyKey: 'foreign',
    }),
  ).toMatchObject({ error: { code: 'scope_denied' } })
  expect(
    await service.invoke('root', 'session.destroy', {
      targetSessionId: child.id,
      idempotencyKey: 'done',
    }),
  ).toMatchObject({ ok: true, result: { destroyed: true, count: 2 } })
  expect((await store.listSessions()).map((s) => s.id).sort()).toEqual(['other', 'root'])
  expect(
    await service.invoke('root', 'session.destroy', {
      targetSessionId: child.id,
      idempotencyKey: 'done',
    }),
  ).toMatchObject({ ok: true, result: { destroyed: true, count: 2 } })
})

it('preserves an isolated orphan for inspection when session create outcome is uncertain', async () => {
  const released: string[] = []
  host.isolate = async (_parent, id) => ({
    kind: 'managed-worktree',
    path: '/tmp/child',
    branch: `ari/${id}`,
    baseRef: 'refs/ari/child/base',
    baseCommit: 'a'.repeat(40),
  })
  host.release = async (child) => {
    released.push(child.id)
  }
  host.create = async () => {
    throw new Error('create failed')
  }
  expect(
    await service.invoke('root', 'session.spawn', {
      ...spawn,
      workspaceMode: 'isolated',
      idempotencyKey: 'iso-fail',
    }),
  ).toMatchObject({
    ok: false,
    error: {
      code: 'uncertain_outcome',
      details: {
        childSessionId: expect.any(String) as string,
        stage: 'session_creating',
        workspace: { kind: 'managed-worktree' },
      },
    },
  })
  expect(released).toHaveLength(0)
  expect((await store.listSessions()).map((s) => s.id)).toEqual(['root'])
})

it('shares a chat’s own folder with its children, or says why it cannot', async () => {
  const chat = { ...root, id: 'chat', projectId: 'chat_2026-12-23-aaaa' }
  await store.append(chat.id, { type: 'session.created', session: chat })
  host.isolate = async () => {
    throw new ControlFailure('workspace_not_git', 'Isolated workers require a Git repository.')
  }
  const { workspaceMode: _mode, ...unspecified } = spawn
  expect(await service.invoke('chat', 'session.spawn', unspecified)).toMatchObject({
    ok: true,
    result: { child: { projectId: chat.projectId }, workspace: { kind: 'project' } },
  })
  host.policy = () => delegationSettingsSchema.parse({ approvalMode: 'never' })
  expect(
    await service.invoke('chat', 'session.spawn', { ...unspecified, idempotencyKey: 'two' }),
  ).toMatchObject({
    ok: false,
    error: { code: 'workspace_not_git', message: expect.stringContaining('This chat') as string },
  })
})

it('awaits the host stopping a parked child before destroying its session and releasing its workspace', async () => {
  await host.create({ ...root, id: 'parked-child', parentSessionId: root.id })
  const effects: string[] = []
  let finish!: () => void
  host.revoke = async (id) => {
    expect((await store.load(id)).session?.id).toBe(id)
    effects.push('stopping')
    await new Promise<void>((resolve) => {
      finish = resolve
    })
    effects.push('stopped')
  }
  host.release = async (session) => {
    expect((await store.load(session.id)).session).toBeNull()
    effects.push('released')
  }
  const destroyed = service.invoke('root', 'session.destroy', {
    targetSessionId: 'parked-child',
    idempotencyKey: 'parked',
  })
  await vi.waitFor(() => expect(effects).toEqual(['stopping']))
  finish()
  expect(await destroyed).toMatchObject({ ok: true, result: { destroyed: true } })
  expect(effects).toEqual(['stopping', 'stopped', 'released'])
})

it('logs failed workspace removal without failing session destroy', async () => {
  await host.create({ ...root, id: 'locked-child', parentSessionId: root.id })
  host.release = async () => {
    throw new Error('workspace locked')
  }
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  try {
    expect(
      await service.invoke('root', 'session.destroy', {
        targetSessionId: 'locked-child',
        idempotencyKey: 'locked',
      }),
    ).toMatchObject({ ok: true, result: { destroyed: true } })
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('cleanup deferred'),
      expect.objectContaining({ sessionId: 'locked-child', error: 'Error: workspace locked' }),
    )
    expect((await store.load('locked-child')).session).toBeNull()
  } finally {
    warn.mockRestore()
  }
})

it('still destroys and releases a child when interruption or parked-process cleanup fails', async () => {
  await host.create({ ...root, id: 'cleanup-child', parentSessionId: root.id })
  host.isRunning = () => true
  host.quiesce = async () => {
    throw new Error('quiesce failed')
  }
  const revoke = vi.fn<NonNullable<ControlHost['revoke']>>(async () => {
    throw new Error('parked process failed')
  })
  const release = vi.fn<ControlHost['release']>(async (session) => {
    expect((await store.load(session.id)).session).toBeNull()
  })
  host.revoke = revoke
  host.release = release
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  try {
    expect(
      await service.invoke('root', 'session.destroy', {
        targetSessionId: 'cleanup-child',
        idempotencyKey: 'cleanup-failed',
      }),
    ).toMatchObject({ ok: true, result: { destroyed: true } })
    expect(revoke).toHaveBeenCalledWith('cleanup-child')
    expect(release).toHaveBeenCalledWith(expect.objectContaining({ id: 'cleanup-child' }))
    expect(warn).toHaveBeenCalled()
  } finally {
    warn.mockRestore()
  }
})

it('retries the same spawn key after a transient provider failure', async () => {
  let once = true
  host.providers = async () => {
    if (once) {
      once = false
      return []
    }
    return [{ driverKind: 'claude', available: true, models: [{ id: 'model', label: 'Model' }] }]
  }
  expect(await service.invoke('root', 'session.spawn', spawn)).toMatchObject({
    error: { code: 'provider_unavailable' },
  })
  expect(await service.invoke('root', 'session.spawn', spawn)).toMatchObject({ ok: true })
})

it('replays a spawn from the parent journal after the service is reconstructed', async () => {
  await service.invoke('root', 'session.spawn', spawn)
  const child = (await store.listSessions()).find((s) => s.parentSessionId === 'root')!
  const replayed = await new AgentControlService(host).invoke('root', 'session.spawn', spawn)
  expect(replayed).toMatchObject({ ok: true, result: { child: { id: child.id } } })
  expect((await store.listSessions()).filter((s) => s.parentSessionId === 'root')).toHaveLength(1)
})

it('returns per-target timeout instead of failing the whole wait', async () => {
  await service.invoke('root', 'session.spawn', spawn)
  const child = (await store.listSessions()).find((s) => s.parentSessionId === 'root')!
  expect(
    await service.invoke('root', 'session.wait', { targetSessionIds: [child.id], timeoutMs: 20 }),
  ).toMatchObject({
    ok: true,
    result: [{ status: 'timeout', sessionId: child.id }],
  })
})

it('records child.session.destroyed rather than stopped', async () => {
  await service.invoke('root', 'session.spawn', spawn)
  const child = (await store.listSessions()).find((s) => s.parentSessionId === 'root')!
  await service.invoke('root', 'session.destroy', {
    targetSessionId: child.id,
    idempotencyKey: 'wipe',
  })
  expect((await store.load('root')).childEvents?.map((e) => e.type)).toContain(
    'child.session.destroyed',
  )
  expect(
    (await store.load('root')).childEvents?.some(
      (e) => e.type === 'child.session.stopped' && e.childSessionId === child.id,
    ),
  ).toBe(false)
})

it('keeps the newest messages when read truncation hits the budget', async () => {
  await service.invoke('root', 'session.spawn', spawn)
  const child = (await store.listSessions()).find((s) => s.parentSessionId === 'root')!
  await store.append(child.id, {
    type: 'assistant.parts.appended',
    messageId: 'old',
    parts: [{ type: 'text', text: 'AAAAAAAAAA' }],
  })
  await store.append(child.id, {
    type: 'assistant.parts.appended',
    messageId: 'new',
    parts: [{ type: 'text', text: 'BBBBBBBBBB' }],
  })
  const read = await service.invoke('root', 'session.read', {
    targetSessionId: child.id,
    maxChars: 10,
    tailMessages: 10,
  })
  expect(read).toMatchObject({
    ok: true,
    result: { latestAssistantText: 'BBBBBBBBBB', truncated: true },
  })
})

async function spawnChild(idempotencyKey = 'one', extra: Record<string, unknown> = {}) {
  await service.invoke('root', 'session.spawn', { ...spawn, idempotencyKey, ...extra })
  const rows = (await store.listSessions()).filter((s) => s.parentSessionId === 'root')
  const child = rows.find((row) => !spawned.has(row.id))!
  spawned.add(child.id)
  return child
}
const spawned = new Set<string>()

/** Settles the child's active turn the way the desktop engine journals it. */
async function settleChild(
  childId: string,
  stopReason: 'completed' | 'interrupted' | 'error' = 'completed',
) {
  const turnId = (await store.load(childId)).activeTurnId!
  await store.append(childId, { type: 'turn.settled', turnId, stopReason, errorMessage: null })
  await store.append('root', {
    type: 'child.session.settled',
    childSessionId: childId,
    turnId,
    stopReason,
  })
  return turnId
}

it('acknowledges a result the parent received through wait, not one it missed', async () => {
  spawned.clear()
  const child = await spawnChild()
  const waiting = service.invoke('root', 'session.wait', { targetSessionIds: [child.id] })
  await expect.poll(() => service.isWaiting('root', child.id)).toBe(true)
  const turnId = await settleChild(child.id)
  expect(await waiting).toMatchObject({ ok: true, result: [{ status: 'settled', turnId }] })
  expect(service.isWaiting('root', child.id)).toBe(false)
  expect((await store.load('root')).childCompletions?.[child.id]).toMatchObject({
    turnId,
    acknowledged: true,
  })

  await service.invoke('root', 'session.prompt', {
    targetSessionId: child.id,
    text: 'More',
    idempotencyKey: 'more',
  })
  const controller = new AbortController()
  const gone = service.invoke(
    'root',
    'session.wait',
    { targetSessionIds: [child.id] },
    controller.signal,
  )
  controller.abort()
  await gone
  const next = await settleChild(child.id)
  expect((await store.load('root')).childCompletions?.[child.id]).toMatchObject({
    turnId: next,
    acknowledged: false,
  })
})

it('returns from an any-mode wait when the first child settles', async () => {
  spawned.clear()
  const first = await spawnChild('a')
  const second = await spawnChild('b')
  const ended: string[] = []
  host.waitEnded = (id) => ended.push(id)
  const waiting = service.invoke('root', 'session.wait', {
    targetSessionIds: [first.id, second.id],
    mode: 'any',
  })
  await expect.poll(() => service.isWaiting('root', second.id)).toBe(true)
  await settleChild(second.id)
  expect(await waiting).toMatchObject({
    ok: true,
    result: [
      { status: 'pending', sessionId: first.id },
      { status: 'settled', sessionId: second.id },
    ],
  })
  expect(ended).toEqual(['root'])
})

it('reports each child with its work state and final report', async () => {
  spawned.clear()
  const done = await spawnChild('a', { role: 'review' })
  const busy = await spawnChild('b')
  await store.append(done.id, {
    type: 'assistant.parts.appended',
    messageId: 'reply',
    parts: [
      { type: 'text', text: 'Looking. ' },
      { type: 'tool-call', callId: 'c', name: 'Read', argsJson: '{}' },
      { type: 'text', text: 'Two ' },
      { type: 'text', text: 'findings.' },
    ],
  })
  await settleChild(done.id)
  await store.append(done.id, {
    type: 'usage.recorded',
    inputTokens: 1_200,
    outputTokens: 300,
    costUsd: 0.02,
  })
  // The desktop UI reads the same rows without marking them seen by the agent.
  expect(await service.tasks('root')).toHaveLength(2)
  expect((await store.load('root')).childCompletions?.[done.id]?.acknowledged).toBe(false)
  const status = await service.invoke('root', 'session.status', {})
  expect(status).toMatchObject({
    ok: true,
    result: { sessionId: 'root', summary: { total: 2, working: 1, resultAvailable: 1 } },
  })
  const tasks = (status as { result: { tasks: { sessionId: string }[] } }).result.tasks
  expect(tasks.find((task) => task.sessionId === done.id)).toMatchObject({
    role: 'review',
    workState: 'result_available',
    report: 'Two findings.',
    delivered: false,
    usage: { inputTokens: 1_200, outputTokens: 300, costUsd: 0.02 },
  })
  expect(tasks.find((task) => task.sessionId === busy.id)).toMatchObject({
    workState: 'working',
    report: null,
  })
  expect((await store.load('root')).childCompletions?.[done.id]?.acknowledged).toBe(true)
  expect(
    await service.invoke(done.id, 'session.status', { targetSessionId: busy.id }),
  ).toMatchObject({ error: { code: 'scope_denied' } })
})

it('rejoins streamed deltas when reading a child and acknowledges the report', async () => {
  spawned.clear()
  const child = await spawnChild()
  await store.append(child.id, {
    type: 'assistant.parts.appended',
    messageId: 'reply',
    parts: [
      { type: 'text', text: 'Half a sen' },
      { type: 'text', text: 'tence.' },
    ],
  })
  const turnId = await settleChild(child.id)
  const read = await service.invoke('root', 'session.read', { targetSessionId: child.id })
  expect(read).toMatchObject({ ok: true, result: { latestAssistantText: 'Half a sentence.' } })
  expect((read as { result: { renderedText: string } }).result.renderedText).toContain(
    'assistant: Half a sentence.',
  )
  expect((await store.load('root')).childCompletions?.[child.id]).toMatchObject({
    turnId,
    acknowledged: true,
  })
})

it('schedules, lists and removes prompts within the caller subtree only', async () => {
  const child = await spawnChild()
  const own = await service.invoke('root', 'routine.add', {
    prompt: 'Check CI.',
    at: 1_000,
    idempotencyKey: 'r1',
  })
  expect(own).toMatchObject({
    ok: true,
    result: { sessionId: 'root', prompt: 'Check CI.', at: 1_000, everyMs: null },
  })
  const nested = await service.invoke('root', 'routine.add', {
    targetSessionId: child.id,
    prompt: 'Rerun the flaky test.',
    at: 2_000,
    everyMs: 600_000,
    idempotencyKey: 'r2',
  })
  expect(nested).toMatchObject({ ok: true, result: { sessionId: child.id, everyMs: 600_000 } })
  expect(await service.invoke('root', 'routine.list', {})).toMatchObject({
    ok: true,
    result: { routines: [{ prompt: 'Check CI.' }] },
  })
  expect(await service.invoke('root', 'routine.list', { recursive: true })).toMatchObject({
    ok: true,
    result: { routines: [{ prompt: 'Check CI.' }, { prompt: 'Rerun the flaky test.' }] },
  })
  expect(await service.invoke(child.id, 'routine.list', {})).toMatchObject({
    ok: true,
    result: { routines: [{ prompt: 'Rerun the flaky test.' }] },
  })
  expect(
    await service.invoke(child.id, 'routine.remove', {
      routineId: 'routine-1',
      idempotencyKey: 'r3',
    }),
  ).toMatchObject({ ok: false, error: { code: 'scope_denied' } })
  expect(
    await service.invoke('root', 'routine.remove', {
      routineId: 'routine-1',
      idempotencyKey: 'r4',
    }),
  ).toMatchObject({ ok: true, result: { removed: true } })
  expect(
    await service.invoke('root', 'routine.remove', {
      routineId: 'routine-9',
      idempotencyKey: 'r5',
    }),
  ).toMatchObject({ ok: false, error: { code: 'routine_not_found' } })
})

it('refuses a repeat faster than the floor', async () => {
  expect(
    await service.invoke('root', 'routine.add', {
      prompt: 'Too often.',
      at: 1_000,
      everyMs: 1_000,
      idempotencyKey: 'r6',
    }),
  ).toMatchObject({ ok: false, error: { code: 'invalid_request' } })
})

it('does not wake the parent about a child it stopped itself', async () => {
  spawned.clear()
  const child = await spawnChild()
  const turnId = (await store.load(child.id)).activeTurnId!
  await service.invoke('root', 'session.stop', { targetSessionId: child.id, idempotencyKey: 's' })
  await store.append('root', {
    type: 'child.session.settled',
    childSessionId: child.id,
    turnId,
    stopReason: 'interrupted',
  })
  expect((await store.load('root')).childCompletions?.[child.id]).toMatchObject({
    turnId,
    acknowledged: true,
  })
})

it('gives a bot its own commands and Aria-style reach into projects, and keeps both from other sessions', async () => {
  const chat: Session = { ...root, id: 'chat', projectId: 'bot_abcdef', modelId: 'model', permissionMode: 'full' }
  await store.append(chat.id, { type: 'session.created', session: chat })
  const calls: unknown[] = []
  host.bots = async (callerId, method, params) => {
    calls.push([callerId, method, params])
    if (method === 'bot.memory.remove') throw new Error('No fact has that id.')
    return { ok: method }
  }
  host.projects = async () => [
    { projectId: 'p2', name: 'Shop', path: dir, available: true },
    { projectId: 'bot_other1', name: 'Another bot', path: dir, available: true },
    { projectId: 'helm', name: 'Aria', path: dir, available: true },
  ]

  expect(await service.invoke(chat.id, 'bot.memory.add', { text: 'Ships on Fridays' })).toEqual({
    ok: true,
    result: { ok: 'bot.memory.add' },
  })
  expect(calls).toEqual([[chat.id, 'bot.memory.add', { text: 'Ships on Fridays' }]])
  expect(await service.invoke(chat.id, 'bot.memory.remove', { factId: 'nope' })).toMatchObject({
    ok: false,
    error: { code: 'invalid_request', message: 'No fact has that id.' },
  })
  // An ordinary session, and Aria, have no bot to act on.
  expect(await service.invoke(root.id, 'bot.list', {})).toMatchObject({
    ok: false,
    error: { code: 'scope_denied' },
  })
  expect(await service.invoke(chat.id, 'bot.routine.add', { routine: { name: 'x' } })).toMatchObject({
    ok: false,
    error: { code: 'invalid_request' },
  })

  // A bot sees the user's projects, never Aria's home or another bot's.
  const listed = await service.invoke(chat.id, 'projects.list', {})
  expect(listed).toMatchObject({ ok: true })
  expect(
    (listed as { result: { projects: { projectId: string }[] } }).result.projects.map((p) => p.projectId),
  ).toEqual(['p2'])
  expect(await service.invoke(root.id, 'projects.list', {})).toMatchObject({
    ok: false,
    error: { code: 'scope_denied' },
  })
  expect(await service.invoke(chat.id, 'runtime.info', {})).toMatchObject({
    ok: true,
    result: { caller: { aria: false }, capabilities: { crossProject: true } },
  })
  // Aria's own powers stay Aria's.
  expect(
    await service.invoke(chat.id, 'projects.create', { name: 'New', idempotencyKey: 'create-1' }),
  ).toMatchObject({ ok: false, error: { code: 'scope_denied' } })
  // A bot may name itself, never another bot, and never manages bots.
  expect(await service.invoke(chat.id, 'bot.memory.list', { botId: 'bot_abcdef' })).toMatchObject({
    ok: true,
  })
  expect(await service.invoke(chat.id, 'bot.memory.list', { botId: 'bot_other1' })).toMatchObject({
    ok: false,
    error: { code: 'scope_denied' },
  })
  expect(
    await service.invoke(chat.id, 'bot.delete', { botId: 'bot_other1', idempotencyKey: 'd' }),
  ).toMatchObject({ ok: false, error: { code: 'scope_denied' } })
})

it('lets Aria create, change and target bots on a checked brain within its permissions', async () => {
  const aria: Session = { ...root, id: 'aria', projectId: 'helm', permissionMode: 'allow-edits' }
  await store.append(aria.id, { type: 'session.created', session: aria })
  const chat: Session = { ...root, id: 'chat', projectId: 'bot_abcdef', permissionMode: 'full' }
  await store.append(chat.id, { type: 'session.created', session: chat })
  host.providers = async () => [
    {
      driverKind: 'claude',
      available: true,
      models: [{ id: 'model', label: 'Model', aliases: ['m'], efforts: [{ id: 'high', label: 'High' }] }],
    },
  ]
  const calls: unknown[][] = []
  host.bots = async (callerId, method, params) => {
    calls.push([callerId, method, params])
    return { ok: method }
  }
  const create = {
    name: 'Scout',
    role: 'Finds news',
    driverKind: 'claude',
    modelId: 'm',
    effort: 'high',
    idempotencyKey: 'scout-1',
  }
  // Only Aria makes bots, and a retry with the same key makes one.
  expect(await service.invoke(root.id, 'bot.create', create)).toMatchObject({
    ok: false,
    error: { code: 'scope_denied' },
  })
  expect(await service.invoke(aria.id, 'bot.create', create)).toEqual({
    ok: true,
    result: { ok: 'bot.create' },
  })
  expect(await service.invoke(aria.id, 'bot.create', create)).toMatchObject({ ok: true })
  expect(calls).toEqual([
    [
      aria.id,
      'bot.create',
      { ...create, modelId: 'model', effort: 'high', driverKind: 'claude', permissionMode: 'allow-edits' },
    ],
  ])
  // The model must be one the provider offers; a model is never guessed.
  for (const [params, code] of [
    [{ ...create, modelId: 'nope', idempotencyKey: 'k2' }, 'model_unavailable'],
    [{ ...create, effort: 'max', idempotencyKey: 'k3' }, 'effort_unavailable'],
    [{ ...create, modelId: undefined, idempotencyKey: 'k4' }, 'invalid_request'],
    [{ ...create, permissionMode: 'full', idempotencyKey: 'k5' }, 'scope_denied'],
  ] as const)
    expect(await service.invoke(aria.id, 'bot.create', params)).toMatchObject({
      ok: false,
      error: { code },
    })
  expect(calls).toHaveLength(1)

  // Aria names the bot it acts on.
  expect(await service.invoke(aria.id, 'bot.memory.add', { text: 'Weekly' })).toMatchObject({
    ok: false,
    error: { code: 'invalid_request' },
  })
  expect(
    await service.invoke(aria.id, 'bot.memory.add', { botId: 'bot_abcdef', text: 'Weekly' }),
  ).toMatchObject({ ok: true })
  expect(
    await service.invoke(aria.id, 'bot.update', {
      botId: 'bot_abcdef',
      modelId: 'model',
      idempotencyKey: 'u1',
    }),
  ).toMatchObject({ ok: false, error: { code: 'invalid_request' } })
  expect(
    await service.invoke(aria.id, 'bot.update', {
      botId: 'bot_abcdef',
      role: 'Reads the news',
      driverKind: 'claude',
      modelId: 'model',
      idempotencyKey: 'u2',
    }),
  ).toMatchObject({ ok: true })
  expect(calls.slice(1)).toEqual([
    [aria.id, 'bot.memory.add', { botId: 'bot_abcdef', text: 'Weekly' }],
    [
      aria.id,
      'bot.update',
      {
        botId: 'bot_abcdef',
        role: 'Reads the news',
        driverKind: 'claude',
        modelId: 'model',
        effort: null,
        idempotencyKey: 'u2',
      },
    ],
  ])
})

it('lets Aria ask a bot in its chat and follow the reply, within its permissions', async () => {
  const aria: Session = { ...root, id: 'aria', projectId: 'helm', permissionMode: 'full' }
  await store.append(aria.id, { type: 'session.created', session: aria })
  const chat: Session = { ...root, id: 'chat', projectId: 'bot_abcdef', permissionMode: 'full' }
  await store.append(chat.id, { type: 'session.created', session: chat })
  const other: Session = { ...root, id: 'other', projectId: 'bot_other1', permissionMode: 'full' }
  await store.append(other.id, { type: 'session.created', session: other })
  host.bots = async (_callerId, method, params) => {
    expect(method).toBe('bot.ask')
    const { botId } = params as { botId: string }
    return { botId, name: 'Scout', sessionId: botId === 'bot_abcdef' ? chat.id : other.id }
  }
  const asked = await service.invoke(aria.id, 'bot.ask', {
    botId: 'bot_abcdef',
    text: 'Find the release notes.',
    idempotencyKey: 'ask-1',
  })
  expect(asked).toMatchObject({
    ok: true,
    result: { botId: 'bot_abcdef', name: 'Scout', sessionId: chat.id, queued: true },
  })
  const model = await store.load(chat.id)
  const sent = model.messages.find((message) => message.role === 'user')
  expect(sent?.origin).toEqual({ kind: 'session', sessionId: aria.id })
  expect(JSON.stringify(sent?.parts)).toContain('Find the release notes.')
  expect(JSON.stringify(sent?.parts)).toContain('Aria')
  // Aria follows the bot's chat like a session it prompted; other bots cannot.
  expect(
    await service.invoke(aria.id, 'session.read', { targetSessionId: chat.id }),
  ).toMatchObject({ ok: true, result: { session: { id: chat.id } } })
  expect(
    await service.invoke(aria.id, 'session.wait', { targetSessionIds: [chat.id], timeoutMs: 1 }),
  ).toMatchObject({ ok: true, result: [{ sessionId: chat.id }] })
  expect(
    await service.invoke(other.id, 'session.read', { targetSessionId: chat.id }),
  ).toMatchObject({ ok: false, error: { code: 'scope_denied' } })
  expect(
    await service.invoke(other.id, 'bot.ask', {
      botId: 'bot_abcdef',
      text: 'Hi',
      idempotencyKey: 'ask-2',
    }),
  ).toMatchObject({ ok: false, error: { code: 'scope_denied' } })
  // A bot that may do more than Aria is the user's to instruct.
  const careful: Session = { ...aria, id: 'careful', permissionMode: 'ask' }
  await store.append(careful.id, { type: 'session.created', session: careful })
  const refused = await service.invoke(careful.id, 'bot.ask', {
    botId: 'bot_abcdef',
    text: 'Hi',
    idempotencyKey: 'ask-3',
  })
  expect(refused).toMatchObject({ ok: false, error: { code: 'scope_denied' } })
  expect(JSON.stringify(refused)).toContain('This bot has higher permissions than Aria')
  expect((await store.load(chat.id)).messages.filter((m) => m.role === 'user')).toHaveLength(1)
})

it('keeps bot teams to Aria, answers a repeated key once, and counts asks against the rate limit', async () => {
  const aria: Session = { ...root, id: 'aria', projectId: 'helm', permissionMode: 'full' }
  await store.append(aria.id, { type: 'session.created', session: aria })
  const chat: Session = { ...root, id: 'chat', projectId: 'bot_abcdef', permissionMode: 'full' }
  await store.append(chat.id, { type: 'session.created', session: chat })
  const create = { name: 'Launch', botIds: ['bot_abcdef', 'bot_other1'], idempotencyKey: 'c1' }
  expect(await service.invoke(aria.id, 'bot.team.create', create)).toMatchObject({
    ok: false,
    error: { code: 'unsupported' },
  })
  const botTeams = vi.fn(async (_caller: string, method: string) => ({ ok: method }))
  host.botTeams = botTeams
  for (const caller of [root.id, chat.id])
    expect(await service.invoke(caller, 'bot.team.create', create)).toMatchObject({
      ok: false,
      error: { code: 'scope_denied' },
    })
  expect(await service.invoke(chat.id, 'bot.team.list', {})).toMatchObject({ ok: true })
  expect(await service.invoke(root.id, 'bot.team.list', {})).toMatchObject({ ok: false })
  botTeams.mockClear()
  expect(await service.invoke(aria.id, 'bot.team.create', create)).toMatchObject({ ok: true })
  expect(await service.invoke(aria.id, 'bot.team.create', create)).toMatchObject({ ok: true })
  expect(botTeams).toHaveBeenCalledOnce()
  expect(
    await service.invoke(aria.id, 'bot.team.create', { ...create, name: 'Other' }),
  ).toMatchObject({ ok: false, error: { code: 'invalid_request' } })
  // One bot is no team, and an update has to change something.
  for (const [method, params] of [
    ['bot.team.create', { ...create, botIds: ['bot_abcdef'], idempotencyKey: 'c2' }],
    ['bot.team.update', { teamId: 'team_abcdef', idempotencyKey: 'u1' }],
  ] as const)
    expect(await service.invoke(aria.id, method, params)).toMatchObject({
      ok: false,
      error: { code: 'invalid_request' },
    })
  const ask = (n: number) =>
    service.invoke(aria.id, 'bot.team.ask', {
      teamId: 'team_abcdef',
      text: 'Hi',
      idempotencyKey: `ask-${n}`,
    })
  for (let n = 0; n < 60; n++) expect(await ask(n)).toMatchObject({ ok: true })
  expect(await ask(60)).toMatchObject({ ok: false, error: { code: 'delegation_limit' } })
  host.policy = () => delegationSettingsSchema.parse({ enabled: false })
  expect(await ask(61)).toMatchObject({ ok: false, error: { code: 'delegation_disabled' } })
})
