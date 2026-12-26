import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { controlParams, delegationSettingsSchema } from '@ari/contracts/agent-control'
import type { Session } from '@ari/contracts/session'
import type {
  OrchestrationChangedFrame,
  OrchestrationTaskRecord,
} from '@ari/contracts/orchestration'
import { AgentControlService, type ControlHost } from './agent-control'
import { OrchestrationService } from './orchestration'
import { SessionStore } from './session-store'
import { decideCommand } from './dispatcher'
import { ManagedWorkspaces } from './git/managed-workspaces'
import { isSafeControlCommand } from './control-cli'

let dir: string,
  repo: string,
  store: SessionStore,
  host: ControlHost,
  control: AgentControlService,
  orchestration: OrchestrationService,
  workspaces: ManagedWorkspaces
let seq: number, submissions: number, integrationCalls: number
let live: boolean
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
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim()
const launch = (key: string, dependsOn: string[] = []) =>
  orchestration.invoke('root', 'orchestration.launch', {
    sessionId: 'root',
    title: key,
    assignment: {
      goal: `Implement ${key}`,
      role: 'implementation',
      ownedPaths: ['file.txt'],
      acceptanceCriteria: ['Check the change'],
      dependsOn,
    },
    driverKind: 'claude',
    idempotencyKey: key,
  })
const attempt = (task: OrchestrationTaskRecord) =>
  task.attempts.find((entry) => entry.attemptId === task.currentAttemptId)!
const reload = () => {
  control = new AgentControlService(host)
  orchestration = new OrchestrationService({
    host,
    control,
    liveCapabilities: () => ({ approval: live, question: live, steer: false }),
    readFile: async (_session, path, maxChars) => {
      const content = await readFile(join(repo, path), 'utf8')
      return { content: content.slice(0, maxChars), truncated: content.length > maxChars }
    },
    freezeBase: (session, key) => workspaces.snapshot(repo, `refs/ari/orchestration/${key}/base`),
    readResultDiff: (session, snapshot, selection, signal) =>
      workspaces.readResultDiff(session, snapshot, selection, signal),
  })
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ari-orchestration-'))
  repo = join(dir, 'repo')
  const { mkdir } = await import('node:fs/promises')
  await mkdir(repo)
  git(repo, 'init', '-q')
  git(repo, 'config', 'core.autocrlf', 'false')
  git(repo, 'config', 'user.name', 'Test')
  git(repo, 'config', 'user.email', 'test@example.com')
  await writeFile(join(repo, 'file.txt'), 'base\n')
  git(repo, 'add', '.')
  git(repo, 'commit', '-qm', 'base')
  store = new SessionStore({ storage: 'jsonl', rootDir: join(dir, 'sessions') })
  await store.append('root', { type: 'session.created', session: root })
  workspaces = new ManagedWorkspaces(join(dir, 'workers'))
  seq = 0
  submissions = 0
  integrationCalls = 0
  live = true
  host = {
    store,
    version: 'test',
    policy: () =>
      delegationSettingsSchema.parse({ approvalMode: 'never', allowSharedWorkspace: true }),
    providers: async () => [
      {
        driverKind: 'claude',
        available: true,
        models: [
          { id: 'a', label: 'A' },
          { id: 'b', label: 'B' },
        ],
      },
    ],
    create: async (session) => {
      await store.append(session.id, { type: 'session.created', session })
    },
    dispatch: async (command, origin) => {
      if (!('sessionId' in command)) return { accepted: false }
      if (command.type === 'message.enqueue') submissions++
      const decision = decideCommand(
        await store.load(command.sessionId),
        command,
        { turnId: `t${++seq}`, messageId: `m${seq}` },
        origin,
      )
      for (const event of decision.events) await store.append(command.sessionId, event)
      return decision
    },
    record: (id, event) => store.append(id, event),
    subscribe: (listener) => store.subscribe(listener),
    workspace: async (session) =>
      session.workspace?.kind === 'managed-worktree' ? session.workspace.path : repo,
    isolate: (parent, id, title, base) => workspaces.isolate(parent, repo, id, title, base),
    diff: (child, patch) => workspaces.diff(child, patch),
    integrate: async (parent, child, snapshot) => {
      integrationCalls++
      return workspaces.integrate(parent, repo, child, snapshot)
    },
    approve: async () => true,
    release: (child) => workspaces.release(child.id),
    isRunning: () => false,
  }
  reload()
})
afterEach(async () => {
  for (const row of await store.listSessions()) {
    await store.closeJournal(row.id)
    if (row.parentSessionId) await workspaces.release(row.id)
  }
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

async function settle(
  task: OrchestrationTaskRecord,
  text = 'Finished',
  status: 'completed' | 'error' | 'interrupted' = 'completed',
) {
  const id = attempt(task).sessionId!
  const state = await store.load(id)
  for (const message of state.queuedMessages)
    await store.append(id, {
      type: 'message.dequeued',
      text: message.text,
      attachments: [],
      ...(message.origin ? { origin: message.origin } : {}),
    })
  const turnId = `turn${++seq}`
  await store.append(id, { type: 'turn.started', turnId })
  await store.append(id, {
    type: 'user.message.added',
    message: {
      id: `u${seq}`,
      sessionId: id,
      turnId,
      role: 'user',
      parts: [{ type: 'text', text: task.assignment?.goal ?? task.title }],
      createdAt: Date.now(),
      origin: { kind: 'session', sessionId: 'root' },
    },
  })
  await store.append(id, {
    type: 'assistant.parts.appended',
    messageId: `a${seq}`,
    parts: [{ type: 'text', text }],
  })
  await store.append(id, {
    type: 'turn.settled',
    turnId,
    stopReason: status,
    errorMessage: status === 'error' ? 'Check failed' : null,
  })
  return turnId
}

it('pins result review to the historical identity without capturing current worker files', async () => {
  const task = await launch('pinned-review')
  const worker = (await store.load(attempt(task).sessionId!)).session!
  if (worker.workspace?.kind !== 'managed-worktree') throw new Error('expected isolated workspace')
  await writeFile(join(worker.workspace.path, 'file.txt'), 'historical result\n')
  await settle(task)
  const view = await orchestration.invoke('root', 'orchestration.view', { sessionId: 'root' })
  const result = view.tasks[0]!.results[0]!
  const target = {
    sessionId: 'root',
    taskId: task.taskId,
    resultId: result.resultId,
    attemptId: result.attemptId,
    version: result.version,
    snapshotCommit: result.snapshotCommit!,
  }
  await writeFile(join(worker.workspace.path, 'file.txt'), 'current worker files\n')
  const capture = vi.spyOn(workspaces, 'snapshot')
  const liveDiff = vi.spyOn(host, 'diff')
  const manifest = await orchestration.invoke('root', 'orchestration.result.diff', {
    ...target,
    kind: 'files',
  })
  if (manifest.kind !== 'files') throw new Error('expected metadata')
  expect(manifest).not.toHaveProperty('patch')
  const patch = await orchestration.invoke('root', 'orchestration.result.diff', {
    ...target,
    kind: 'file',
    baseCommit: manifest.baseCommit,
    path: 'file.txt',
  })
  if (patch.kind !== 'file') throw new Error('expected file')
  expect(patch.patch).toContain('+historical result')
  expect(patch.patch).not.toContain('+current worker files')
  expect(capture).not.toHaveBeenCalled()
  expect(liveDiff).not.toHaveBeenCalled()
  for (const mismatch of [
    { attemptId: 'another' },
    { version: 2 },
    { snapshotCommit: 'f'.repeat(40) },
  ])
    await expect(
      orchestration.invoke('root', 'orchestration.result.diff', {
        ...target,
        ...mismatch,
        kind: 'files',
      }),
    ).rejects.toMatchObject({ code: 'stale_result' })
  await expect(
    orchestration.invoke('root', 'orchestration.result.diff', {
      ...target,
      kind: 'file',
      baseCommit: 'f'.repeat(40),
      path: 'file.txt',
    }),
  ).rejects.toMatchObject({ code: 'stale_snapshot' })
  await expect(
    orchestration.invoke('root', 'orchestration.result.diff', {
      ...target,
      resultId: 'missing',
      kind: 'files',
    }),
  ).rejects.toMatchObject({ code: 'result_not_found' })
  const load = store.load.bind(store)
  const moved = vi.spyOn(store, 'load').mockImplementation(async (id) => {
    const state = await load(id)
    return id === worker.id
      ? {
          ...state,
          session: { ...state.session!, parentSessionId: 'outside-family' },
        }
      : state
  })
  await expect(
    orchestration.invoke('root', 'orchestration.result.diff', {
      ...target,
      kind: 'files',
    }),
  ).rejects.toMatchObject({ code: 'scope_denied' })
  moved.mockRestore()
  capture.mockRestore()
  liveDiff.mockRestore()
}, 60_000)

it.each(['parentSessionId', 'projectId'] as const)(
  'rejects result mutations before worker effects when its %s leaves the family',
  async (field) => {
    const task = await launch(`foreign-result-${field}`)
    const worker = (await store.load(attempt(task).sessionId!)).session!
    if (worker.workspace?.kind !== 'managed-worktree')
      throw new Error('expected isolated workspace')
    await writeFile(join(worker.workspace.path, 'file.txt'), 'result changes\n')
    await settle(task)
    const view = await orchestration.invoke('root', 'orchestration.view', { sessionId: 'root' })
    const result = view.tasks[0]!.results[0]!
    const target = {
      sessionId: 'root',
      taskId: task.taskId,
      resultId: result.resultId,
      snapshotCommit: result.snapshotCommit!,
    }
    await orchestration.invoke('root', 'orchestration.review', {
      ...target,
      state: 'accepted',
      idempotencyKey: 'accept-before-move',
    })
    const load = store.load.bind(store)
    vi.spyOn(store, 'load').mockImplementation(async (id) => {
      const state = await load(id)
      return id === worker.id
        ? {
            ...state,
            session: { ...state.session!, [field]: 'outside-family' },
            lastTurn: { ...state.lastTurn!, turnId: 'outside-family-turn' },
          }
        : state
    })
    const liveDiff = vi.spyOn(host, 'diff')
    const integrate = vi.spyOn(host, 'integrate')
    const submitted = submissions
    for (const method of [
      'orchestration.review',
      'orchestration.verify',
      'orchestration.integrate',
    ] as const)
      await expect(
        orchestration.invoke('root', method, {
          ...target,
          ...(method === 'orchestration.review' ? { state: 'changes_requested' } : {}),
          idempotencyKey: `foreign-${method}`,
        }),
      ).rejects.toMatchObject({ code: 'scope_denied' })
    await expect(
      orchestration.invoke('root', 'orchestration.retry', {
        sessionId: 'root',
        taskId: task.taskId,
        expectedResultId: result.resultId,
        expectedAttemptId: result.attemptId,
        expectedSnapshotCommit: result.snapshotCommit,
        feedback: 'Fix this',
        idempotencyKey: 'foreign-retry',
      }),
    ).rejects.toMatchObject({ code: 'scope_denied' })
    expect(liveDiff).not.toHaveBeenCalled()
    expect(integrate).not.toHaveBeenCalled()
    expect(submissions).toBe(submitted)
    const stored = (await load('root')).orchestration!.tasks[task.taskId]!
    expect(stored.attempts).toHaveLength(1)
    expect(stored.currentResultId).toBe(result.resultId)
    expect(stored.results).toHaveLength(1)
    expect(stored.results[0]!.reviewState).toBe('accepted')
  },
)

it('keeps dependency waits distinct and dispatches only accepted prerequisites, rejecting cycles', async () => {
  host.ariaEnabled = () => false
  const a = await launch('A')
  const b = await launch('B', [a.taskId])
  expect(attempt(b).sessionId).toBeNull()
  expect(submissions).toBe(1)
  const before = await orchestration.invoke('root', 'orchestration.view', { sessionId: 'root' })
  expect(before.tasks.find((task) => task.taskId === b.taskId)?.currentActivity.waitReason).toBe(
    'dependencies',
  )
  expect(before.tasks.find((task) => task.taskId === a.taskId)?.currentActivity.phase).toBe(
    'queued',
  )
  await expect(
    orchestration.invoke('root', 'orchestration.update', {
      sessionId: 'root',
      taskId: a.taskId,
      assignment: { ...a.assignment, dependsOn: [b.taskId] },
      idempotencyKey: 'cycle',
    }),
  ).rejects.toMatchObject({ code: 'dependency_cycle' })
  await settle(a)
  const view = await orchestration.invoke('root', 'orchestration.view', { sessionId: 'root' })
  const result = view.tasks.find((task) => task.taskId === a.taskId)!.results.at(-1)!
  await orchestration.invoke('root', 'orchestration.review', {
    sessionId: 'root',
    taskId: a.taskId,
    resultId: result.resultId,
    snapshotCommit: result.snapshotCommit,
    state: 'reviewing',
    idempotencyKey: 'review',
  })
  expect(submissions).toBe(1)
  await orchestration.invoke('root', 'orchestration.review', {
    sessionId: 'root',
    taskId: a.taskId,
    resultId: result.resultId,
    snapshotCommit: result.snapshotCommit,
    state: 'accepted',
    idempotencyKey: 'accept',
  })
  expect(submissions).toBe(2)
  reload()
  await orchestration.schedule('root')
  expect(submissions).toBe(2)
})

it('preserves Aria assignments through disabled startup scheduling without poisoning submission receipts', async () => {
  await store.append('root', {
    type: 'session.created',
    session: { ...root, projectId: 'helm' },
  })
  const task: OrchestrationTaskRecord = {
    taskId: 'held-task',
    title: 'Saved assignment',
    assignment: {
      goal: 'Continue the saved assignment',
      role: 'implementation',
      ownedPaths: ['file.txt'],
      acceptanceCriteria: ['Preserve the request'],
      dependsOn: [],
    },
    driverKind: 'claude',
    modelId: null,
    effort: null,
    workspaceMode: 'isolated',
    attempts: [
      {
        attemptId: 'held-attempt',
        sessionId: null,
        createdAt: 1,
        contextId: null,
        consumedContextAt: null,
        submission: 'pending',
        baselineTurnId: null,
      },
    ],
    currentAttemptId: 'held-attempt',
    results: [],
    currentResultId: null,
    stopRequestedAt: null,
  }
  await store.append('root', { type: 'orchestration.task.updated', task })
  host.ariaEnabled = () => false
  reload()
  const calls = vi.spyOn(control, 'invoke')
  const before = (await store.load('root')).orchestration
  await orchestration.schedule('root')
  await expect(
    orchestration.invoke('root', 'orchestration.view', { sessionId: 'root' }),
  ).rejects.toMatchObject({ code: 'scope_denied' })
  expect(calls).not.toHaveBeenCalled()
  expect((await store.load('root')).orchestration).toEqual(before)
  expect((await store.load('root')).orchestration!.tasks[task.taskId]).toEqual(task)
  expect(submissions).toBe(0)
  host.ariaEnabled = () => true
  const restored = await orchestration.invoke('root', 'orchestration.view', { sessionId: 'root' })
  expect(restored.tasks.find((entry) => entry.taskId === task.taskId)).toMatchObject(task)
  expect(submissions).toBe(0)
  calls.mockRestore()
})

it('versions failed and corrected results, preserves claims, and integrates only exact accepted snapshots', async () => {
  const first = await launch('change')
  const id = attempt(first).sessionId!
  const child = (await store.load(id)).session!
  await writeFile(
    join(child.workspace!.kind === 'managed-worktree' ? child.workspace!.path : repo, 'file.txt'),
    'changed\n',
  )
  await orchestration.invoke(id, 'orchestration.result', {
    sessionId: 'parent',
    taskId: first.taskId,
    attemptId: first.currentAttemptId,
    summary: 'Tests fail',
    workerReportedChecks: [
      { command: 'pnpm test', cwd: 'worker', exitCode: 1, snapshotCommit: null, detail: 'Failure' },
    ],
    idempotencyKey: 'report',
  })
  await settle(first, 'Tests failed', 'error')
  let view = await orchestration.invoke('root', 'orchestration.view', { sessionId: 'root' })
  let result = view.tasks[0]!.results.at(-1)!
  expect(result.terminalStatus).toBe('failed')
  expect(result.workerReportedChecks[0]?.exitCode).toBe(1)
  expect(result.verifiedChecks).toEqual([])
  await expect(
    orchestration.invoke('root', 'orchestration.integrate', {
      sessionId: 'root',
      taskId: first.taskId,
      resultId: result.resultId,
      snapshotCommit: result.snapshotCommit,
      idempotencyKey: 'too-early',
    }),
  ).rejects.toMatchObject({ code: 'result_not_accepted' })
  const second = await orchestration.invoke('root', 'orchestration.retry', {
    sessionId: 'root',
    taskId: first.taskId,
    feedback: 'Fix tests',
    idempotencyKey: 'retry',
  })
  expect(second.attempts).toHaveLength(2)
  expect(second.currentResultId).toBeNull()
  await settle(second, 'Fixed')
  view = await orchestration.invoke('root', 'orchestration.view', { sessionId: 'root' })
  result = view.tasks[0]!.results.at(-1)!
  expect(view.tasks[0]!.results.some((entry) => entry.terminalStatus === 'failed')).toBe(true)
  await orchestration.invoke('root', 'orchestration.review', {
    sessionId: 'root',
    taskId: first.taskId,
    resultId: result.resultId,
    snapshotCommit: result.snapshotCommit,
    state: 'accepted',
    idempotencyKey: 'accept',
  })
  const params = {
    sessionId: 'root',
    taskId: first.taskId,
    resultId: result.resultId,
    snapshotCommit: result.snapshotCommit,
    idempotencyKey: 'integrate',
  }
  await orchestration.invoke('root', 'orchestration.integrate', params)
  expect(await readFile(join(repo, 'file.txt'), 'utf8')).toBe('changed\n')
  for (const row of await store.listSessions()) await store.closeJournal(row.id)
  reload()
  await orchestration.invoke('root', 'orchestration.integrate', params)
  expect(integrationCalls).toBe(1)
  expect(
    (
      await orchestration.invoke('root', 'orchestration.view', { sessionId: 'root' })
    ).tasks[0]!.results.at(-1)?.reviewState,
  ).toBe('integrated')
})

it('integrates a complete result above the Git cap after conflict and explicit retry, with durable replay', async () => {
  await writeFile(join(repo, '.gitignore'), '*.ignored\n')
  await writeFile(join(repo, 'untouched.txt'), 'original\n')
  await writeFile(join(repo, 'rename source.txt'), 'unique renamed contents\n')
  await writeFile(join(repo, 'deleted.txt'), 'deleted contents\n')
  await writeFile(join(repo, 'binary.dat'), Buffer.from([0, 1, 2, 255]))
  git(repo, 'add', '.')
  git(repo, 'commit', '-qm', 'integration fixtures')
  await writeFile(join(repo, 'untouched.txt'), 'staged parent\n')
  git(repo, 'add', 'untouched.txt')
  await writeFile(join(repo, 'untouched.txt'), 'unstaged parent\n')
  await writeFile(join(repo, 'untracked.txt'), 'untracked parent\n')
  await writeFile(join(repo, 'private.ignored'), 'ignored parent\n')

  const task = await launch('large-integration')
  const child = (await store.load(attempt(task).sessionId!)).session!
  if (child.workspace?.kind !== 'managed-worktree') throw new Error('expected isolated workspace')
  const worker = child.workspace.path
  const binary = randomBytes(600_000)
  const large = 'large line\n'.repeat(75_000)
  await writeFile(join(worker, 'file.txt'), 'selected small result\n')
  await rm(join(worker, 'rename source.txt'))
  await writeFile(join(worker, 'renamed target.txt'), 'unique renamed contents\n')
  await rm(join(worker, 'deleted.txt'))
  await writeFile(join(worker, 'empty.txt'), '')
  await writeFile(join(worker, 'binary.dat'), binary)
  for (let i = 0; i < 5; i++) await writeFile(join(worker, `large-${i}.txt`), large)
  await writeFile(join(worker, 'worker.ignored'), 'worker secret\n')
  await settle(task)
  const result = (
    await orchestration.invoke('root', 'orchestration.view', { sessionId: 'root' })
  ).tasks[0]!.results.at(-1)!
  const target = {
    sessionId: 'root',
    taskId: task.taskId,
    resultId: result.resultId,
    snapshotCommit: result.snapshotCommit!,
  }
  const diffArgs = [
    'diff',
    '--binary',
    '--no-ext-diff',
    child.workspace.baseCommit,
    target.snapshotCommit,
  ]
  const aggregateFile = join(dir, 'aggregate.patch')
  git(worker, ...diffArgs, `--output=${aggregateFile}`, '--')
  expect((await stat(aggregateFile)).size).toBeGreaterThan(4 * 1024 * 1024)
  // The ordinary buffered plumbing stays capped; only integration may use a file sink.
  expect(await workspaces.git.runPlumbing(worker, [...diffArgs, '--'])).toMatchObject({
    ok: false,
    error: { code: 'output_overflow', message: 'git output exceeded the byte cap' },
  })
  const manifest = await orchestration.invoke('root', 'orchestration.result.diff', {
    ...target,
    attemptId: result.attemptId,
    version: result.version,
    kind: 'files',
  })
  if (manifest.kind !== 'files') throw new Error('expected manifest')
  const selected = await orchestration.invoke('root', 'orchestration.result.diff', {
    ...target,
    attemptId: result.attemptId,
    version: result.version,
    kind: 'file',
    baseCommit: manifest.baseCommit,
    path: 'file.txt',
  })
  if (selected.kind !== 'file') throw new Error('expected selected file')
  expect(selected.patch).toContain('+selected small result')
  await orchestration.invoke('root', 'orchestration.review', {
    ...target,
    state: 'accepted',
    idempotencyKey: 'accept-large',
  })
  await writeFile(join(repo, 'untouched.txt'), 'later unstaged parent\n')
  await writeFile(join(repo, 'file.txt'), 'competing parent\n')
  const head = git(repo, 'rev-parse', 'HEAD')
  const index = await readFile(join(repo, '.git', 'index'))
  const stagedPatch = git(repo, 'diff', '--cached', '--binary')
  const unstagedPatch = git(repo, 'diff', '--binary')
  const assertParentWork = async () => {
    expect(git(repo, 'rev-parse', 'HEAD')).toBe(head)
    expect(await readFile(join(repo, '.git', 'index'))).toEqual(index)
    expect(git(repo, 'diff', '--cached', '--binary')).toBe(stagedPatch)
    expect(await readFile(join(repo, 'untouched.txt'), 'utf8')).toBe('later unstaged parent\n')
    expect(await readFile(join(repo, 'untracked.txt'), 'utf8')).toBe('untracked parent\n')
    expect(await readFile(join(repo, 'private.ignored'), 'utf8')).toBe('ignored parent\n')
    await expect(readFile(join(repo, 'worker.ignored'))).rejects.toThrow()
  }
  const params = { ...target, idempotencyKey: 'large-conflict' }
  const conflict = await orchestration.invoke('root', 'orchestration.integrate', params)
  expect(conflict).toMatchObject({ status: 'conflict', files: ['file.txt'] })
  expect(git(repo, 'diff', '--binary')).toBe(unstagedPatch)
  await assertParentWork()
  await expect(readFile(join(repo, 'large-0.txt'))).rejects.toThrow()
  expect(
    (
      await orchestration.invoke('root', 'orchestration.view', { sessionId: 'root' })
    ).tasks[0]!.results.at(-1)?.reviewState,
  ).toBe('accepted')

  await writeFile(join(repo, 'file.txt'), 'base\n')
  // A completed conflict receipt is replayed even after the conflict is resolved.
  expect(await orchestration.invoke('root', 'orchestration.integrate', params)).toEqual(conflict)
  expect(integrationCalls).toBe(1)
  const retry = { ...target, idempotencyKey: 'large-explicit-retry' }
  const integrated = await orchestration.invoke('root', 'orchestration.integrate', retry)
  expect(integrated).toMatchObject({ status: 'integrated', snapshotCommit: target.snapshotCommit })
  expect(integrated.files).toEqual(
    expect.arrayContaining([
      'file.txt',
      'binary.dat',
      'deleted.txt',
      'empty.txt',
      'renamed target.txt',
      ...Array.from({ length: 5 }, (_, i) => `large-${i}.txt`),
    ]),
  )
  expect(await readFile(join(repo, 'file.txt'), 'utf8')).toBe('selected small result\n')
  expect(await readFile(join(repo, 'binary.dat'))).toEqual(binary)
  expect(await readFile(join(repo, 'empty.txt'))).toEqual(Buffer.alloc(0))
  expect(await readFile(join(repo, 'renamed target.txt'), 'utf8')).toBe('unique renamed contents\n')
  for (const path of ['rename source.txt', 'deleted.txt'])
    await expect(readFile(join(repo, path))).rejects.toThrow()
  for (let i = 0; i < 5; i++)
    expect(await readFile(join(repo, `large-${i}.txt`), 'utf8')).toBe(large)
  await assertParentWork()

  await writeFile(join(repo, 'file.txt'), 'user edit after integration\n')
  for (const row of await store.listSessions()) await store.closeJournal(row.id)
  reload()
  expect(await orchestration.invoke('root', 'orchestration.integrate', retry)).toEqual(integrated)
  expect(integrationCalls).toBe(2)
  expect(await readFile(join(repo, 'file.txt'), 'utf8')).toBe('user edit after integration\n')
  await assertParentWork()
  expect(
    (
      await orchestration.invoke('root', 'orchestration.view', { sessionId: 'root' })
    ).tasks[0]!.results.at(-1)?.reviewState,
  ).toBe('integrated')
}, 60_000)

it('rejects stale snapshots without changing the parent tree', async () => {
  const task = await launch('stale')
  await settle(task)
  const view = await orchestration.invoke('root', 'orchestration.view', { sessionId: 'root' })
  const result = view.tasks[0]!.results.at(-1)!
  const child = (await store.load(attempt(task).sessionId!)).session!
  if (child.workspace?.kind !== 'managed-worktree') throw new Error('expected isolated workspace')
  await writeFile(join(child.workspace.path, 'file.txt'), 'later\n')
  await expect(
    orchestration.invoke('root', 'orchestration.review', {
      sessionId: 'root',
      taskId: task.taskId,
      resultId: result.resultId,
      snapshotCommit: result.snapshotCommit,
      state: 'accepted',
      idempotencyKey: 'accept',
    }),
  ).rejects.toMatchObject({ code: 'stale_snapshot' })
  expect(await readFile(join(repo, 'file.txt'), 'utf8')).toBe('base\n')
})

it('atomically rejects retry guards for a superseded result without new attempts or effects', async () => {
  const first = await launch('guarded-retry')
  await settle(first, 'Version one')
  const rendered = (await orchestration.invoke('root', 'orchestration.view', { sessionId: 'root' }))
    .tasks[0]!
  const result = rendered.results.at(-1)!
  // A new settled turn lands after the result was rendered but before retry.
  await settle(first, 'Version two')
  const before = (await orchestration.invoke('root', 'orchestration.view', { sessionId: 'root' }))
    .tasks[0]!
  expect(before.currentResultId).not.toBe(result.resultId)
  const created = vi.spyOn(host, 'create')
  const isolated = vi.spyOn(host, 'isolate')
  const submitted = submissions
  await expect(
    orchestration.invoke('root', 'orchestration.retry', {
      sessionId: 'root',
      taskId: first.taskId,
      feedback: 'Correct version one',
      newSession: true,
      expectedResultId: result.resultId,
      expectedAttemptId: result.attemptId,
      expectedSnapshotCommit: result.snapshotCommit,
      idempotencyKey: 'stale-retry',
    }),
  ).rejects.toMatchObject({ code: 'stale_result' })
  const after = (await orchestration.invoke('root', 'orchestration.view', { sessionId: 'root' }))
    .tasks[0]!
  expect(after.attempts).toEqual(before.attempts)
  expect(after.currentResultId).toBe(before.currentResultId)
  expect(created).not.toHaveBeenCalled()
  expect(isolated).not.toHaveBeenCalled()
  expect(submissions).toBe(submitted)
  expect(integrationCalls).toBe(0)
})

it('guards attempts and snapshots, supports report-only null, and replays guarded retries', async () => {
  const task = await launch('retry-identity')
  await settle(task)
  const rendered = (await orchestration.invoke('root', 'orchestration.view', { sessionId: 'root' }))
    .tasks[0]!
  const result = rendered.results.at(-1)!
  expect(result.snapshotCommit).toBeNull()
  const base = {
    sessionId: 'root',
    taskId: task.taskId,
    expectedResultId: result.resultId,
    expectedAttemptId: result.attemptId,
    expectedSnapshotCommit: null,
  }
  await expect(
    orchestration.invoke('root', 'orchestration.retry', {
      ...base,
      expectedAttemptId: 'different',
      idempotencyKey: 'wrong-attempt',
    }),
  ).rejects.toMatchObject({ code: 'stale_result' })
  await expect(
    orchestration.invoke('root', 'orchestration.retry', {
      ...base,
      expectedSnapshotCommit: 'a'.repeat(40),
      idempotencyKey: 'wrong-snapshot',
    }),
  ).rejects.toMatchObject({ code: 'stale_snapshot' })
  await expect(
    orchestration.invoke('root', 'orchestration.retry', {
      ...base,
      expectedResultId: null,
      idempotencyKey: 'expected-no-result',
    }),
  ).rejects.toMatchObject({ code: 'stale_result' })
  const retried = await orchestration.invoke('root', 'orchestration.retry', {
    ...base,
    idempotencyKey: 'guarded',
  })
  expect(retried.attempts).toHaveLength(2)
  const submitted = submissions
  reload()
  expect(
    await orchestration.invoke('root', 'orchestration.retry', {
      ...base,
      idempotencyKey: 'guarded',
    }),
  ).toEqual(retried)
  expect(submissions).toBe(submitted)
  // Preconditions are part of the durable fingerprint, not just local checks.
  await expect(
    orchestration.invoke('root', 'orchestration.retry', {
      ...base,
      expectedSnapshotCommit: 'a'.repeat(40),
      idempotencyKey: 'guarded',
    }),
  ).rejects.toMatchObject({ code: 'invalid_request' })
})

it('distinguishes an explicit report-only retry guard from an omitted code snapshot guard', async () => {
  const task = await launch('code-retry-guard')
  const worker = (await store.load(attempt(task).sessionId!)).session!
  if (worker.workspace?.kind !== 'managed-worktree') throw new Error('expected isolated workspace')
  await writeFile(join(worker.workspace.path, 'file.txt'), 'code result\n')
  await settle(task)
  const rendered = (await orchestration.invoke('root', 'orchestration.view', { sessionId: 'root' }))
    .tasks[0]!
  const result = rendered.results.at(-1)!
  expect(result.snapshotCommit).not.toBeNull()
  const base = {
    sessionId: 'root',
    taskId: task.taskId,
    expectedResultId: result.resultId,
    expectedAttemptId: result.attemptId,
  }
  const submitted = submissions
  await expect(
    orchestration.invoke('root', 'orchestration.retry', {
      ...base,
      expectedSnapshotCommit: null,
      idempotencyKey: 'report-only-guard',
    }),
  ).rejects.toMatchObject({ code: 'stale_snapshot' })
  expect(submissions).toBe(submitted)
  expect(
    (await orchestration.invoke('root', 'orchestration.view', { sessionId: 'root' })).tasks[0]!
      .attempts,
  ).toHaveLength(1)
  // Callers may opt into result/attempt guards without a snapshot precondition.
  const retried = await orchestration.invoke('root', 'orchestration.retry', {
    ...base,
    idempotencyKey: 'omitted-snapshot-guard',
  })
  expect(retried.attempts).toHaveLength(2)
})

it('routes actual human approvals and direct-parent questions with exact options and rejects dead callbacks', async () => {
  const task = await launch('decision')
  const id = attempt(task).sessionId!
  await store.append(id, { type: 'turn.started', turnId: 'live' })
  await store.append(id, {
    type: 'user.message.added',
    message: {
      id: 'request',
      sessionId: id,
      turnId: 'live',
      role: 'user',
      parts: [],
      createdAt: 1,
      origin: { kind: 'session', sessionId: 'root' },
    },
  })
  await store.append(id, {
    type: 'approval.requested',
    approvalId: 'grant',
    toolName: 'Bash',
    summaryJson: '{"command":"check"}',
    options: [
      { optionId: 'prefix:exact', name: 'Allow prefix', kind: 'allow_always' },
      { optionId: 'session:exact', name: 'Allow session', kind: 'allow_always' },
    ],
  })
  await store.append(id, {
    type: 'input.requested',
    inputId: 'question',
    prompt: 'Which case?',
    choicesJson: '["A","B"]',
  })
  let view = await orchestration.invoke('root', 'orchestration.view', { sessionId: 'root' })
  expect(view.tasks[0]!.requests.map((request) => request.owner)).toEqual(['human', 'lead'])
  const answer = {
    sessionId: 'root',
    childSessionId: id,
    requestId: 'grant',
    kind: 'approval',
    value: 'prefix:exact',
    idempotencyKey: 'lead-approve',
  }
  await expect(orchestration.invoke('root', 'orchestration.answer', answer)).rejects.toMatchObject({
    code: 'scope_denied',
  })
  await expect(
    orchestration.invoke(
      'root',
      'orchestration.answer',
      { ...answer, value: 'allow_always', idempotencyKey: 'wrong-option' },
      true,
    ),
  ).rejects.toMatchObject({ code: 'invalid_request' })
  await orchestration.invoke(
    'root',
    'orchestration.answer',
    { ...answer, idempotencyKey: 'human' },
    true,
  )
  expect((await store.load(id)).pendingApprovals).toHaveLength(0)
  live = false
  view = await orchestration.invoke('root', 'orchestration.view', { sessionId: 'root' })
  expect(view.tasks[0]!.requests[0]?.actionable).toBe(false)
  await expect(
    orchestration.invoke('root', 'orchestration.answer', {
      ...answer,
      requestId: 'question',
      kind: 'question',
      value: 'A',
      idempotencyKey: 'dead',
    }),
  ).rejects.toMatchObject({ code: 'request_unavailable' })
  live = true
  await orchestration.invoke('root', 'orchestration.answer', {
    ...answer,
    requestId: 'question',
    kind: 'question',
    value: 'A',
    idempotencyKey: 'answer',
  })
  expect((await store.load(id)).pendingInputs).toHaveLength(0)
  const sibling = await launch('sibling')
  await expect(
    orchestration.invoke(attempt(sibling).sessionId!, 'orchestration.result', {
      sessionId: 'parent',
      taskId: task.taskId,
      attemptId: task.currentAttemptId,
      summary: 'Wrong worker',
      idempotencyKey: 'wrong-worker',
    }),
  ).rejects.toMatchObject({ code: 'scope_denied' })
})

it('freezes bounded explicit context, rejects provider changes on reusable sessions, and compares the same base', async () => {
  const context = await orchestration.invoke('root', 'orchestration.context', {
    sessionId: 'root',
    files: ['file.txt'],
    maxChars: 3,
    purpose: 'handoff',
    idempotencyKey: 'context',
  })
  expect(context.items).toEqual([
    { kind: 'file', sourceId: 'file.txt', content: 'bas', truncated: true },
  ])
  await writeFile(join(repo, 'file.txt'), 'new source\n')
  const task = await orchestration.invoke('root', 'orchestration.launch', {
    sessionId: 'root',
    title: 'context',
    driverKind: 'claude',
    assignment: { goal: 'Use the source' },
    contextId: context.contextId,
    idempotencyKey: 'context-worker',
  })
  expect(attempt(task).consumedContextAt).not.toBeNull()
  expect((await store.load(attempt(task).sessionId!)).queuedMessages[0]?.text).toContain('\nbas')
  await settle(task)
  await expect(
    orchestration.invoke('root', 'orchestration.retry', {
      sessionId: 'root',
      taskId: task.taskId,
      modelId: 'a',
      idempotencyKey: 'model',
    }),
  ).rejects.toMatchObject({ code: 'new_session_required' })
  const comparisons = await orchestration.invoke('root', 'orchestration.compare', {
    sessionId: 'root',
    title: 'Compare',
    assignment: { goal: 'Same brief' },
    driverKind: 'claude',
    models: [
      { driverKind: 'claude', modelId: 'a' },
      { driverKind: 'claude', modelId: 'b' },
    ],
    idempotencyKey: 'compare',
  })
  const sessions = await Promise.all(
    comparisons.map((entry) => store.load(attempt(entry).sessionId!)),
  )
  expect(sessions[0]!.session?.workspace).toMatchObject({
    kind: 'managed-worktree',
    baseCommit: comparisons[0]?.baseSnapshotCommit,
  })
  expect(sessions[1]!.session?.workspace).toMatchObject({
    kind: 'managed-worktree',
    baseCommit: comparisons[0]?.baseSnapshotCommit,
  })
})

it('durably detects a lost provider-submission outcome and never duplicates it on replay', async () => {
  const task = await launch('recover')
  const params = {
    targetSessionId: attempt(task).sessionId!,
    text: 'follow up',
    idempotencyKey: 'crash',
  }
  const originalRecord = host.record.bind(host)
  host.record = async (id, event) => {
    if (
      event.type === 'orchestration.operation.updated' &&
      event.operation.status === 'completed' &&
      event.operation.method === 'session.prompt'
    )
      throw new Error('crash after enqueue')
    return originalRecord(id, event)
  }
  const first = await control.invoke('root', 'session.prompt', params)
  expect(first.ok).toBe(false)
  const count = submissions
  host.record = originalRecord
  await store.closeJournal('root')
  reload()
  const recovered = await control.invoke('root', 'session.prompt', params)
  expect(recovered).toMatchObject({ ok: false, error: { code: 'uncertain_outcome' } })
  expect(submissions).toBe(count)
  const view = await orchestration.invoke('root', 'orchestration.view', { sessionId: 'root' })
  expect(
    view.operations.some(
      (operation) => operation.method === 'session.prompt' && operation.status === 'uncertain',
    ),
  ).toBe(true)
})

it('records uncertain integration after files changed without repeating integration', async () => {
  const task = await launch('integration-crash')
  const child = (await store.load(attempt(task).sessionId!)).session!
  if (child.workspace?.kind !== 'managed-worktree') throw new Error('expected isolated')
  await writeFile(join(child.workspace.path, 'file.txt'), 'integrated\n')
  await settle(task)
  const result = (
    await orchestration.invoke('root', 'orchestration.view', { sessionId: 'root' })
  ).tasks[0]!.results.at(-1)!
  await orchestration.invoke('root', 'orchestration.review', {
    sessionId: 'root',
    taskId: task.taskId,
    resultId: result.resultId,
    snapshotCommit: result.snapshotCommit,
    state: 'accepted',
    idempotencyKey: 'accept',
  })
  const realIntegrate = host.integrate.bind(host)
  host.integrate = async (...args) => {
    await realIntegrate(...args)
    throw new Error('crash after file effect')
  }
  const params = {
    sessionId: 'root',
    taskId: task.taskId,
    resultId: result.resultId,
    snapshotCommit: result.snapshotCommit,
    idempotencyKey: 'integrate-crash',
  }
  await expect(
    orchestration.invoke('root', 'orchestration.integrate', params),
  ).rejects.toMatchObject({ code: 'internal_error' })
  expect(await readFile(join(repo, 'file.txt'), 'utf8')).toBe('integrated\n')
  reload()
  await expect(
    orchestration.invoke('root', 'orchestration.integrate', params),
  ).rejects.toMatchObject({ code: 'uncertain_outcome' })
  expect(integrationCalls).toBe(1)
})

it('enforces subtree authority, reports native work as read only, and cancels pending dependencies on stop', async () => {
  const a = await launch('prerequisite')
  const b = await launch('waiter', [a.taskId])
  await store.append('other', {
    type: 'session.created',
    session: { ...root, id: 'other', projectId: 'other' },
  })
  await expect(
    orchestration.invoke('other', 'orchestration.view', { sessionId: 'root' }),
  ).rejects.toMatchObject({ code: 'scope_denied' })
  await store.append('root', {
    type: 'background.task.updated',
    taskId: 'native-worker',
    kind: 'subagent',
    label: 'Native',
    status: 'running',
    detail: 'Reading',
  })
  const native = (
    await orchestration.invoke('root', 'orchestration.view', { sessionId: 'root' })
  ).tasks.find((task) => task.native)
  expect(native?.capabilities).toMatchObject({ inspect: true, message: false, stop: false })
  await orchestration.invoke('root', 'orchestration.stop', {
    sessionId: 'root',
    taskId: b.taskId,
    idempotencyKey: 'stop',
  })
  expect(
    (await orchestration.invoke('root', 'orchestration.view', { sessionId: 'root' })).tasks.find(
      (task) => task.taskId === b.taskId,
    )?.currentActivity.terminalStatus,
  ).toBe('interrupted')
  expect(submissions).toBe(1)
})

it('replays completed scoped control mutations and rejects key reuse with changed input', async () => {
  const task = await launch('receipt')
  const params = {
    targetSessionId: attempt(task).sessionId!,
    text: 'one',
    idempotencyKey: 'durable',
  }
  const first = await control.invoke('root', 'session.prompt', params)
  const count = submissions
  reload()
  expect(await control.invoke('root', 'session.prompt', params)).toEqual(first)
  expect(submissions).toBe(count)
  expect(
    await control.invoke('root', 'session.prompt', { ...params, text: 'different' }),
  ).toMatchObject({ ok: false, error: { code: 'invalid_request' } })
  // The CLI entry point shares this same service, not a second scheduler.
  host.orchestration = (caller, method, value) =>
    orchestration.invoke(caller, method as Parameters<OrchestrationService['invoke']>[1], value)
  expect(await control.invoke('root', 'orchestration.view', { sessionId: 'self' })).toMatchObject({
    ok: true,
  })
})

it('does not duplicate an isolated child after a crash between session creation and spawn acknowledgement', async () => {
  const params = { title: 'Orphan', driverKind: 'claude', idempotencyKey: 'crash-spawn' }
  const operationId = `control_${createHash('sha256').update('root:session.spawn:crash-spawn').digest('hex').slice(0, 32)}`
  await store.append('root', {
    type: 'orchestration.operation.updated',
    operation: {
      operationId,
      method: 'session.spawn',
      fingerprint: JSON.stringify(controlParams['session.spawn'].parse(params)),
      status: 'started',
      startedAt: Date.now(),
      completedAt: null,
      detail: null,
    },
  })
  const workspace = await workspaces.isolate(root, repo, 'orphan', 'Orphan')
  await host.create({
    ...root,
    id: 'orphan',
    parentSessionId: 'root',
    rootSessionId: 'root',
    workspace,
  })
  await store.closeJournal('root')
  await store.closeJournal('orphan')
  reload()
  expect(await control.invoke('root', 'session.spawn', params)).toMatchObject({
    ok: false,
    error: { code: 'uncertain_outcome' },
  })
  expect((await store.listSessions()).map((entry) => entry.id).sort()).toEqual(['orphan', 'root'])
  expect(submissions).toBe(0)
  expect(
    (await orchestration.invoke('root', 'orchestration.view', { sessionId: 'root' })).tasks[0]
      ?.child?.sessionId,
  ).toBe('orphan')
})

it('uses review feedback on retry and stops a submitted task still waiting in the queue', async () => {
  const first = await launch('feedback')
  await settle(first)
  const result = (
    await orchestration.invoke('root', 'orchestration.view', { sessionId: 'root' })
  ).tasks[0]!.results.at(-1)!
  await orchestration.invoke('root', 'orchestration.review', {
    sessionId: 'root',
    taskId: first.taskId,
    resultId: result.resultId,
    snapshotCommit: result.snapshotCommit,
    state: 'changes_requested',
    feedback: 'Cover the empty case',
    idempotencyKey: 'feedback',
  })
  const retry = await orchestration.invoke('root', 'orchestration.retry', {
    sessionId: 'root',
    taskId: first.taskId,
    idempotencyKey: 'retry-feedback',
  })
  expect((await store.load(attempt(retry).sessionId!)).queuedMessages[0]?.text).toContain(
    'Cover the empty case',
  )
  await orchestration.invoke('root', 'orchestration.stop', {
    sessionId: 'root',
    taskId: first.taskId,
    idempotencyKey: 'stop-queued',
  })
  expect((await store.load(attempt(retry).sessionId!)).queuedMessages).toHaveLength(0)
  expect(
    (await orchestration.invoke('root', 'orchestration.view', { sessionId: 'root' })).tasks[0]
      ?.currentActivity.terminalStatus,
  ).toBe('interrupted')
})

it('refuses a concrete owned-path overlap between simultaneous shared writers', async () => {
  const params = {
    sessionId: 'root',
    title: 'Shared',
    driverKind: 'claude',
    workspaceMode: 'shared',
    assignment: { goal: 'Write parser', ownedPaths: ['src/parser'] },
    idempotencyKey: 'shared-a',
  }
  const first = await orchestration.invoke('root', 'orchestration.launch', params)
  await expect(
    orchestration.invoke('root', 'orchestration.launch', {
      ...params,
      idempotencyKey: 'shared-b',
      assignment: { goal: 'Change parser', ownedPaths: ['src/parser/index.ts'] },
    }),
  ).rejects.toMatchObject({ code: 'owned_path_overlap' })
  expect(submissions).toBe(1)
  const sequenced = await orchestration.invoke('root', 'orchestration.launch', {
    ...params,
    idempotencyKey: 'shared-sequenced',
    assignment: { ...params.assignment, dependsOn: [first.taskId] },
  })
  expect(attempt(sequenced).sessionId).toBeNull()
})

it('coalesces child journal bursts for ancestor families and cleans up its observer', async () => {
  await host.create({ ...root, id: 'child', parentSessionId: 'root', rootSessionId: 'root' })
  await host.create({ ...root, id: 'grandchild', parentSessionId: 'child', rootSessionId: 'root' })
  await host.create({ ...root, id: 'other', projectId: 'other' })
  const frames: OrchestrationChangedFrame[] = []
  vi.useFakeTimers()
  const unsubscribe = orchestration.subscribeChanged((frame) => frames.push(frame))
  try {
    for (let index = 0; index < 8; index++)
      await store.append('grandchild', {
        type: 'assistant.parts.appended',
        messageId: 'stream',
        parts: [{ type: 'text', text: String(index) }],
      })
    await store.append('grandchild', {
      type: 'input.requested',
      inputId: 'decision',
      prompt: 'Which?',
      choicesJson: null,
    })
    await vi.advanceTimersByTimeAsync(75)
    expect(frames.filter((frame) => frame.sessionId === 'root')).toMatchObject([
      { changedSessionIds: ['grandchild'] },
    ])
    expect(frames.map((frame) => frame.sessionId).sort()).toEqual(['child', 'grandchild', 'root'])
    unsubscribe()
    await store.append('grandchild', { type: 'input.responded', inputId: 'decision', value: 'A' })
    await vi.advanceTimersByTimeAsync(100)
    expect(frames).toHaveLength(3)
  } finally {
    unsubscribe()
    vi.useRealTimers()
  }
})

it('announces what a task shows, but not the text a session streams', async () => {
  await host.create({ ...root, id: 'child', parentSessionId: 'root', rootSessionId: 'root' })
  const frames: OrchestrationChangedFrame[] = []
  vi.useFakeTimers()
  const unsubscribe = orchestration.subscribeChanged((frame) => frames.push(frame))
  const announced = async (event: Parameters<typeof store.append>[1]) => {
    frames.length = 0
    await store.append('child', event)
    await vi.advanceTimersByTimeAsync(75)
    return frames.map((frame) => frame.sessionId).sort()
  }
  try {
    const family = ['child', 'root']
    const usage = { inputTokens: 1, outputTokens: 1, costUsd: null }
    const settled = { stopReason: 'completed', errorMessage: null } as const
    const parts = [{ type: 'text' as const, text: 'Reply' }]
    expect(await announced({ type: 'turn.started', turnId: 'turn' })).toEqual(family)
    expect(
      await announced({ type: 'assistant.parts.appended', messageId: 'reply', parts }),
    ).toEqual([])
    expect(
      await announced({ type: 'background.task.parts.appended', taskId: 'shell', parts }),
    ).toEqual([])
    for (const event of [
      { type: 'session.status.changed', from: 'idle', to: 'running', reason: null },
      { type: 'session.updated', title: 'Renamed' },
      { type: 'usage.recorded', ...usage },
      { type: 'input.requested', inputId: 'ask', prompt: 'Which?', choicesJson: null },
      { type: 'input.responded', inputId: 'ask', value: 'A' },
      { type: 'child.session.settled', childSessionId: 'nested', turnId: 'nested', ...settled },
      { type: 'turn.settled', turnId: 'turn', ...settled },
    ] satisfies Parameters<typeof store.append>[1][])
      expect(await announced(event), event.type).toEqual(family)
  } finally {
    unsubscribe()
    vi.useRealTimers()
  }
})

it('preserves delegation approvals for user launch and each comparison spawn, and auto-approves CLI integration', async () => {
  host.policy = () => delegationSettingsSchema.parse({ approvalMode: 'always' })
  const approve = vi.fn(async () => false)
  host.approve = approve
  const params = {
    sessionId: 'root',
    title: 'User launch',
    assignment: { goal: 'Implement' },
    driverKind: 'claude',
    idempotencyKey: 'user-denied',
  }
  await expect(
    orchestration.invoke('root', 'orchestration.launch', params, true),
  ).rejects.toMatchObject({ code: 'delegation_approval_required' })
  expect(approve).toHaveBeenCalledTimes(1)
  expect(submissions).toBe(0)
  expect(await store.listSessions()).toHaveLength(1)
  approve.mockResolvedValue(true)
  await orchestration.invoke(
    'root',
    'orchestration.compare',
    {
      ...params,
      idempotencyKey: 'user-compare',
      models: [
        { driverKind: 'claude', modelId: 'a' },
        { driverKind: 'claude', modelId: 'b' },
      ],
    },
    true,
  )
  expect(approve).toHaveBeenCalledTimes(3)
  expect(submissions).toBe(2)
  expect(
    isSafeControlCommand(
      'ari task integrate --params \'{"taskId":"task","resultId":"result","snapshotCommit":"a"}\'',
    ),
  ).toBe(true)
})

it('allows the human to dismiss a question with empty input while preserving request ownership', async () => {
  await host.create({
    ...root,
    id: 'question-child',
    parentSessionId: 'root',
    rootSessionId: 'root',
  })
  await store.append('question-child', { type: 'turn.started', turnId: 'human-turn' })
  await store.append('question-child', {
    type: 'user.message.added',
    message: {
      id: 'human-question',
      sessionId: 'question-child',
      turnId: 'human-turn',
      role: 'user',
      parts: [{ type: 'text', text: 'User work' }],
      createdAt: 1,
      origin: { kind: 'human' },
    },
  })
  await store.append('question-child', {
    type: 'input.requested',
    inputId: 'skip',
    prompt: 'Choose?',
    choicesJson: '["A","B"]',
  })
  const params = {
    sessionId: 'root',
    childSessionId: 'question-child',
    requestId: 'skip',
    kind: 'question',
    value: '',
    idempotencyKey: 'lead-skip',
  }
  await expect(orchestration.invoke('root', 'orchestration.answer', params)).rejects.toMatchObject({
    code: 'scope_denied',
  })
  await orchestration.invoke(
    'root',
    'orchestration.answer',
    { ...params, idempotencyKey: 'human-skip' },
    true,
  )
  expect((await store.load('question-child')).pendingInputs).toHaveLength(0)
  const events = await (await store.openJournal('question-child')).readAll()
  expect(
    events.some(
      (line) =>
        line.kind === 'value' &&
        (line.value as { type: string; value?: string }).type === 'input.responded' &&
        (line.value as { value?: string }).value === '',
    ),
  ).toBe(true)
})

it('materializes dependent isolated work only after current code is integrated and records versioned summaries', async () => {
  const prerequisite = await launch('API')
  const child = (await store.load(attempt(prerequisite).sessionId!)).session!
  if (child.workspace?.kind !== 'managed-worktree') throw new Error('expected isolated')
  await writeFile(join(child.workspace.path, 'file.txt'), 'API is available\n')
  await settle(prerequisite, 'The API is ready')
  const dependent = await launch('UI', [prerequisite.taskId])
  const result = (
    await orchestration.invoke('root', 'orchestration.view', { sessionId: 'root' })
  ).tasks
    .find((entry) => entry.taskId === prerequisite.taskId)!
    .results.at(-1)!
  await orchestration.invoke('root', 'orchestration.review', {
    sessionId: 'root',
    taskId: prerequisite.taskId,
    resultId: result.resultId,
    snapshotCommit: result.snapshotCommit,
    state: 'accepted',
    idempotencyKey: 'accept-code',
  })
  await orchestration.schedule('root')
  expect(submissions).toBe(1)
  expect(await readFile(join(repo, 'file.txt'), 'utf8')).toBe('base\n')
  const before = await orchestration.invoke('root', 'orchestration.view', { sessionId: 'root' })
  expect(
    before.tasks.find((entry) => entry.taskId === dependent.taskId)?.currentActivity.detail,
  ).toContain('API')
  await orchestration.invoke('root', 'orchestration.integrate', {
    sessionId: 'root',
    taskId: prerequisite.taskId,
    resultId: result.resultId,
    snapshotCommit: result.snapshotCommit,
    idempotencyKey: 'integrate-api',
  })
  const after = await orchestration.invoke('root', 'orchestration.view', { sessionId: 'root' })
  const dispatched = after.tasks.find((entry) => entry.taskId === dependent.taskId)!
  const state = await store.load(attempt(dispatched).sessionId!)
  if (state.session?.workspace?.kind !== 'managed-worktree') throw new Error('expected isolated')
  expect(await readFile(join(state.session.workspace.path, 'file.txt'), 'utf8')).toBe(
    'API is available\n',
  )
  expect(state.queuedMessages[0]?.text).toContain(
    `result ${result.resultId}, version ${result.version}`,
  )
  expect(state.queuedMessages[0]?.text).toContain('The API is ready')
  expect(attempt(dispatched).prerequisites).toMatchObject([
    {
      taskId: prerequisite.taskId,
      resultId: result.resultId,
      snapshotCommit: result.snapshotCommit,
    },
  ])
})

it('invalidates accepted prerequisites when a newer attempt supersedes them', async () => {
  const a = await launch('previous')
  await settle(a)
  const result = (
    await orchestration.invoke('root', 'orchestration.view', { sessionId: 'root' })
  ).tasks[0]!.results.at(-1)!
  await orchestration.invoke('root', 'orchestration.review', {
    sessionId: 'root',
    taskId: a.taskId,
    resultId: result.resultId,
    snapshotCommit: result.snapshotCommit,
    state: 'accepted',
    idempotencyKey: 'accept-old',
  })
  await orchestration.invoke('root', 'orchestration.retry', {
    sessionId: 'root',
    taskId: a.taskId,
    idempotencyKey: 'new-attempt',
  })
  const b = await launch('blocked', [a.taskId])
  expect(attempt(b).sessionId).toBeNull()
  expect(submissions).toBe(2)
})

it('rejects an oversized full brief before workspace and session effects and exposes explicit retry recovery', async () => {
  const context = await orchestration.invoke('root', 'orchestration.context', {
    sessionId: 'root',
    files: ['file.txt'],
    idempotencyKey: 'source',
  })
  const isolate = vi.spyOn(host, 'isolate')
  await expect(
    orchestration.invoke('root', 'orchestration.launch', {
      sessionId: 'root',
      title: 'Oversized',
      driverKind: 'claude',
      contextId: context.contextId,
      assignment: {
        goal: 'x'.repeat(63_990),
        acceptanceCriteria: ['additional required acceptance criteria'],
      },
      idempotencyKey: 'oversized',
    }),
  ).rejects.toMatchObject({ code: 'context_too_large' })
  expect(isolate).not.toHaveBeenCalled()
  expect(await store.listSessions()).toHaveLength(1)
  expect(submissions).toBe(0)
  const task = (await orchestration.invoke('root', 'orchestration.view', { sessionId: 'root' }))
    .tasks[0]!
  expect(task.currentActivity).toMatchObject({ waitReason: 'lead_decision', decisionOwner: 'lead' })
  expect(task.currentActivity.detail).toContain('64,000')
  await orchestration
    .invoke('root', 'orchestration.update', {
      sessionId: 'root',
      taskId: task.taskId,
      assignment: { goal: 'Small replacement brief' },
      idempotencyKey: 'shorten',
    })
    .catch(() => undefined)
  const retried = await orchestration.invoke('root', 'orchestration.retry', {
    sessionId: 'root',
    taskId: task.taskId,
    idempotencyKey: 'recover-brief',
  })
  expect(attempt(retried).sessionId).not.toBeNull()
  expect(submissions).toBe(1)
})

it('retains a result and an actionable workspace failure when snapshot capture is unavailable', async () => {
  const task = await launch('missing-workspace')
  await settle(task)
  host.diff = async () => {
    throw new Error('worktree missing')
  }
  const view = await orchestration.invoke('root', 'orchestration.view', { sessionId: 'root' })
  expect(view.tasks[0]?.results.at(-1)).toMatchObject({
    snapshotUnavailable: true,
    summary: 'Finished',
  })
  expect(view.tasks[0]?.results.at(-1)?.unresolvedIssues[0]).toContain('Restore')
})

it('rejects a maximum-size context plus its brief before creating a workspace or session', async () => {
  await writeFile(join(repo, 'file.txt'), 'c'.repeat(64_000))
  const context = await orchestration.invoke('root', 'orchestration.context', {
    sessionId: 'root',
    files: ['file.txt'],
    maxChars: 64_000,
    idempotencyKey: 'large-context',
  })
  expect(context.chars).toBe(64_000)
  const isolate = vi.spyOn(host, 'isolate')
  await expect(
    orchestration.invoke('root', 'orchestration.launch', {
      sessionId: 'root',
      title: 'Bounded context',
      driverKind: 'claude',
      contextId: context.contextId,
      assignment: { goal: 'Small assignment' },
      idempotencyKey: 'full-context-brief',
    }),
  ).rejects.toMatchObject({ code: 'context_too_large' })
  expect(isolate).not.toHaveBeenCalled()
  expect(await store.listSessions()).toHaveLength(1)
  expect(submissions).toBe(0)
})

it('preserves a created worker after a lost spawn acknowledgement and does not repeat its effects', async () => {
  const isolate = vi.spyOn(host, 'isolate')
  const create = vi.spyOn(host, 'create')
  const record = host.record.bind(host)
  host.record = async (id, event) => {
    if (event.type === 'child.session.spawned') throw new Error('crash after session creation')
    return record(id, event)
  }
  const params = {
    title: 'Preserved orphan',
    driverKind: 'claude',
    idempotencyKey: 'lost-spawn-record',
  }
  const first = await control.invoke('root', 'session.spawn', params)
  expect(first).toMatchObject({
    ok: false,
    error: { code: 'uncertain_outcome' },
  })
  if (first.ok) throw new Error('expected uncertain spawn')
  const rows = await store.listSessions()
  expect(rows).toHaveLength(2)
  const child = rows.find((row) => row.id !== 'root')!
  const workspace = (await store.load(child.id)).session!.workspace!
  if (workspace.kind !== 'managed-worktree') throw new Error('expected worktree')
  expect(first.error.details).toMatchObject({
    operationId: expect.any(String) as string,
    childSessionId: child.id,
    stage: 'session_created',
    projectId: child.projectId,
    workspace,
    workspacePath: workspace.path,
  })
  expect(await readFile(join(workspace.path, 'file.txt'), 'utf8')).toBe('base\n')
  host.record = record
  reload()
  expect(await control.invoke('root', 'session.spawn', params)).toMatchObject({
    ok: false,
    error: { code: 'uncertain_outcome', details: first.error.details },
  })
  expect(await store.listSessions()).toHaveLength(2)
  expect(isolate).toHaveBeenCalledTimes(1)
  expect(create).toHaveBeenCalledTimes(1)
  expect(submissions).toBe(0)
})

it('records a crash after workspace preparation without repeating or deleting the uncertain workspace', async () => {
  const isolate = host.isolate.bind(host)
  let orphanId = ''
  host.isolate = async (...args) => {
    orphanId = args[1]
    await isolate(...args)
    throw new Error('crash after worktree creation')
  }
  const params = {
    title: 'Workspace orphan',
    driverKind: 'claude',
    idempotencyKey: 'lost-workspace',
  }
  expect(await control.invoke('root', 'session.spawn', params)).toMatchObject({ ok: false })
  host.isolate = isolate
  reload()
  expect(await control.invoke('root', 'session.spawn', params)).toMatchObject({
    ok: false,
    error: { code: 'uncertain_outcome' },
  })
  expect(await store.listSessions()).toHaveLength(1)
  // Explicit cleanup belongs to this temporary-repository test, not production recovery.
  await workspaces.release(orphanId)
})

it('preserves a prepared worktree when its progress journal fails before session creation', async () => {
  const record = host.record.bind(host)
  let orphanId = ''
  const isolate = host.isolate.bind(host)
  let orphanPath = ''
  host.isolate = async (...args) => {
    orphanId = args[1]
    const workspace = await isolate(...args)
    if (workspace.kind !== 'managed-worktree') throw new Error('Expected isolated workspace')
    orphanPath = workspace.path
    return workspace
  }
  const release = vi.spyOn(host, 'release')
  host.record = async (id, event) => {
    if (
      event.type === 'orchestration.operation.updated' &&
      event.operation.method === 'session.spawn' &&
      (event.operation.result as { recovery?: { stage: string } })?.recovery?.stage ===
        'workspace_prepared'
    )
      throw new Error('Lost prepared-workspace receipt')
    return record(id, event)
  }
  const params = {
    title: 'Prepared workspace',
    driverKind: 'claude',
    idempotencyKey: 'lost-prepared-receipt',
  }
  expect(await control.invoke('root', 'session.spawn', params)).toMatchObject({ ok: false })
  expect(release).not.toHaveBeenCalled()
  expect(await readFile(join(orphanPath, 'file.txt'), 'utf8')).toBe('base\n')
  host.record = record
  reload()
  expect(await control.invoke('root', 'session.spawn', params)).toMatchObject({
    ok: false,
    error: { code: 'uncertain_outcome' },
  })
  expect(await store.listSessions()).toHaveLength(1)
  await workspaces.release(orphanId)
})

it('exposes bounded family inbox previews without consuming messages or leaking another task', async () => {
  const first = await launch('inbox-first')
  const second = await launch('inbox-second')
  for (const task of [first, second]) {
    expect(
      await control.invoke('root', 'session.message', {
        targetSessionId: attempt(task).sessionId!,
        text: 'x'.repeat(3000),
        idempotencyKey: task.taskId,
      }),
    ).toMatchObject({ ok: true })
  }
  const inbox = await orchestration.invoke('root', 'orchestration.inbox', {
    sessionId: 'root',
    taskId: first.taskId,
    limit: 1,
  })
  expect(inbox.total).toBe(1)
  expect(inbox.messages[0]).toMatchObject({
    recipientSessionId: attempt(first).sessionId,
    status: 'pending',
    textTruncated: true,
    senderTitle: 'Root',
  })
  expect(inbox.messages[0]?.text).toHaveLength(2000)
  await store.append('foreign-project', {
    type: 'session.created',
    session: {
      ...root,
      id: 'foreign-project',
      parentSessionId: 'root',
      projectId: 'another-project',
    },
  })
  await store.append('foreign-project', {
    type: 'coordination.updated',
    message: {
      messageId: 'foreign-note',
      senderSessionId: 'foreign-project',
      recipientSessionId: 'foreign-project',
      text: 'Private project message',
      createdAt: 100,
      status: 'pending',
      turnId: null,
      consumedAt: null,
    },
  })
  expect(
    await orchestration.invoke('root', 'orchestration.inbox', { sessionId: 'root', limit: 1 }),
  ).toMatchObject({ total: 2, messages: [expect.anything()] })
  expect(Object.values((await store.load(attempt(first).sessionId!)).inbox ?? {})[0]?.status).toBe(
    'pending',
  )
  await expect(
    orchestration.invoke('root', 'orchestration.inbox', {
      sessionId: 'root',
      taskId: 'foreign-task',
    }),
  ).rejects.toMatchObject({ code: 'task_not_found' })
})

it.each(['stop', 'answer', 'destroy'] as const)(
  'never repeats a legacy %s effect whose final acknowledgement was lost',
  async (action) => {
    const task = await launch(`crash-${action}`)
    const id = attempt(task).sessionId!
    await store.append(id, { type: 'turn.started', turnId: 'live-effect' })
    await store.append(id, {
      type: 'user.message.added',
      message: {
        id: 'asked',
        sessionId: id,
        turnId: 'live-effect',
        role: 'user',
        parts: [],
        createdAt: 1,
        origin: { kind: 'session', sessionId: 'root' },
      },
    })
    if (action === 'answer')
      await store.append(id, {
        type: 'input.requested',
        inputId: 'input-effect',
        prompt: 'Which?',
        choicesJson: null,
      })
    const dispatch = host.dispatch.bind(host)
    const destroy = store.destroy.bind(store)
    let effects = 0
    if (action === 'destroy') {
      store.destroy = async (target) => {
        effects++
        await destroy(target)
        throw new Error('crash after destroy')
      }
    } else {
      host.dispatch = async (command, origin) => {
        const outcome = await dispatch(command, origin)
        if (command.type === (action === 'stop' ? 'turn.interrupt' : 'input.respond')) {
          effects++
          throw new Error('crash after provider effect')
        }
        return outcome
      }
    }
    const params = {
      targetSessionId: id,
      idempotencyKey: `lost-${action}`,
      ...(action === 'answer' ? { inputId: 'input-effect', value: 'A' } : {}),
    }
    const method =
      action === 'stop'
        ? 'session.stop'
        : action === 'answer'
          ? 'session.answer'
          : 'session.destroy'
    expect(await control.invoke('root', method, params)).toMatchObject({ ok: false })
    host.dispatch = dispatch
    store.destroy = destroy
    reload()
    expect(await control.invoke('root', method, params)).toMatchObject({
      ok: false,
      error: { code: 'uncertain_outcome' },
    })
    expect(effects).toBe(1)
    if (action === 'destroy') await workspaces.release(id)
  },
)
