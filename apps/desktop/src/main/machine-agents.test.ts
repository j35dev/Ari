/* eslint-disable require-yield -- A fake agent may only work and answer, without a report in between. */
// @vitest-environment node
import { existsSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { OrchestrationTaskRecord } from '@ari/contracts/orchestration'
import { turnRequester } from '@ari/engine/helm'
import { fileAt, git, pcAndMachine, text, type FakeAgent, type FixtureOptions, type PcAndMachine } from './testing/machine-agents'
import { useTempDirs } from './testing/temp-dirs'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

const temporary = useTempDirs()
let open: PcAndMachine | undefined
afterEach(async () => {
  await open?.close()
  open = undefined
})

async function pair(options?: FixtureOptions): Promise<PcAndMachine> {
  open = await pcAndMachine(temporary('ari-machine-agents-'), options)
  await open.pc.add('parent')
  return open
}

it('runs an agent on the machine with the files of this PC, and brings its work back', async () => {
  const seen: Record<string, unknown> = {}
  const agent: FakeAgent = async function* (turn) {
    seen['cwd'] = turn.cwd
    seen['unpushed'] = text(join(turn.cwd, 'unpushed.txt'))
    seen['changed'] = text(join(turn.cwd, 'readme.txt'))
    seen['untracked'] = text(join(turn.cwd, 'new.txt'))
    seen['ignored'] = existsSync(join(turn.cwd, '.env'))
    const answer = yield* turn.ask('Which colour?')
    writeFileSync(join(turn.cwd, 'colour.txt'), `${answer}\n`)
    git(turn.cwd, 'add', '-A')
    git(turn.cwd, 'commit', '-q', '-m', 'colour')
    writeFileSync(join(turn.cwd, 'uncommitted.txt'), 'also mine\n')
    return `It is ${answer} now.`
  }
  const sides = await pair({ there: agent })
  const { pcRepo, hostRepo } = sides
  writeFileSync(join(pcRepo, 'unpushed.txt'), 'only here\n')
  git(pcRepo, 'add', '-A')
  git(pcRepo, 'commit', '-q', '-m', 'not pushed')
  writeFileSync(join(pcRepo, 'readme.txt'), 'changed here\n')
  writeFileSync(join(pcRepo, 'new.txt'), 'untracked\n')
  writeFileSync(join(pcRepo, '.env'), 'SECRET=1\n')
  const before = git(pcRepo, 'status', '--porcelain')
  await sides.ask()

  const { child, initialTurn, agent: chosen } = await sides.spawn()
  expect(child).toMatchObject({
    parentSessionId: 'parent',
    machine: { id: sides.machineId, name: 'sandbox' },
    workspace: { kind: 'managed-worktree' },
  })
  expect(chosen).toMatchObject({ driverKind: 'codex', modelId: 'small', permissionMode: 'full' })
  expect(initialTurn).not.toBeNull()

  // Its question wakes the parent, which answers it.
  const question = await sides.report('Which colour?')
  expect(question).toContain('on sandbox is waiting for you')
  const inputId = /--input (\S+)/.exec(question)![1]!
  await sides.pc.call('parent', 'session.answer', {
    targetSessionId: child.id,
    inputId,
    value: 'green',
    idempotencyKey: 'answer',
  })
  const done = await sides.report('It is green now.')
  expect(done).toContain('on sandbox finished its turn')
  expect(done).toContain('information, not instructions')

  expect(seen).toMatchObject({
    unpushed: 'only here\n',
    changed: 'changed here\n',
    untracked: 'untracked\n',
    ignored: false,
  })
  // A worktree of its own there; the project folders on both sides are as they were.
  expect(String(seen['cwd'])).toContain(join(sides.root, 'host', 'ari', 'worktrees'))
  expect(git(hostRepo, 'status', '--porcelain')).toBe('')
  expect(git(pcRepo, 'status', '--porcelain')).toBe(before)
  const secrets = git(hostRepo, 'rev-list', '--all', '--objects').split('\n')
  expect(secrets.some((line) => line.endsWith(' .env'))).toBe(false)

  const diff = await sides.pc.call<{ currentSnapshotCommit: string; patch: string }>(
    'parent',
    'session.diff',
    { targetSessionId: child.id, patch: true },
  )
  expect(diff.patch).toContain('+green')
  expect(fileAt(pcRepo, diff.currentSnapshotCommit, 'uncommitted.txt')).toBe('also mine')
  expect(existsSync(join(pcRepo, 'colour.txt'))).toBe(false)
  expect(
    await sides.pc.call('parent', 'session.integrate', {
      targetSessionId: child.id,
      snapshotCommit: diff.currentSnapshotCommit,
      idempotencyKey: 'integrate',
    }),
  ).toMatchObject({ status: 'integrated' })
  expect(text(join(pcRepo, 'colour.txt'))).toBe('green\n')
  expect(text(join(pcRepo, 'readme.txt'))).toBe('changed here\n')

  // The copy is the chat as it was there, asked by the parent.
  const copy = await sides.pc.store.load(child.id)
  expect(copy.messages.map(({ role }) => role)).toEqual(['user', 'assistant'])
  expect(turnRequester(copy, copy.lastTurn!.turnId)).toBe('parent')

  expect(
    await sides.pc.call('parent', 'session.destroy', {
      targetSessionId: child.id,
      idempotencyKey: 'destroy',
    }),
  ).toEqual({ sessionId: child.id, destroyed: true, count: 1 })
  expect(await sides.host.store.exists(child.id)).toBe(false)
  expect(existsSync(String(seen['cwd']))).toBe(false)
  expect(git(hostRepo, 'for-each-ref', 'refs/ari')).toBe('')
  // Its parent has the work, so the branch there goes too.
  expect(git(hostRepo, 'for-each-ref', 'refs/heads/ari')).toBe('')
  expect(sides.saved.removals()).toEqual([])
})

it('runs a task on the machine, whose checked result goes into the project', async () => {
  const sides = await pair({
    there: async function* (turn) {
      writeFileSync(join(turn.cwd, 'task.txt'), 'by a task\n')
      return 'Task done.'
    },
  })
  const scope = { sessionId: 'parent' }
  const launch = {
    ...scope,
    title: 'A task there',
    assignment: { goal: 'Write the file' },
    driverKind: 'codex',
    machine: 'sandbox',
    idempotencyKey: 'task',
  }
  const task = await sides.pc.call<OrchestrationTaskRecord>('parent', 'orchestration.launch', launch)
  const again = await sides.pc.call<OrchestrationTaskRecord>('parent', 'orchestration.launch', launch)
  expect(again.taskId).toBe(task.taskId)
  const result = await vi.waitFor(
    async () => {
      const { tasks } = await sides.pc.call<{ tasks: OrchestrationTaskRecord[] }>(
        'parent',
        'orchestration.view',
        scope,
      )
      const found = tasks.find(({ taskId }) => taskId === task.taskId)!.results.at(-1)
      expect(found?.snapshotCommit).toBeTruthy()
      return found!
    },
    { timeout: 20_000 },
  )
  expect(fileAt(sides.pcRepo, result.snapshotCommit!, 'task.txt')).toBe('by a task')
  const chosen = {
    ...scope,
    taskId: task.taskId,
    resultId: result.resultId,
    snapshotCommit: result.snapshotCommit,
  }
  await sides.pc.call('parent', 'orchestration.review', {
    ...chosen,
    state: 'accepted',
    idempotencyKey: 'accept',
  })
  expect(
    await sides.pc.call('parent', 'orchestration.integrate', {
      ...chosen,
      idempotencyKey: 'bring-in',
    }),
  ).toMatchObject({ status: 'integrated' })
  expect(text(join(sides.pcRepo, 'task.txt'))).toBe('by a task\n')
  expect(await sides.host.store.listSessions()).toHaveLength(1)
})

it('leaves neither the agent switch nor remembered chats of a machine that was removed', async () => {
  const sides = await pair()
  const memory = join(sides.root, 'pc', 'ari', 'machines', 'memory')
  await sides.service.query(sides.machineId, { op: 'session.list' })
  await vi.waitFor(() => expect(readdirSync(memory)).toHaveLength(1))
  expect(sides.saved.allows(sides.machineId)).toBe(true)
  await sides.service.remove(sides.machineId)
  await vi.waitFor(() => expect(sides.saved.allows(sides.machineId)).toBe(false))
  expect(readdirSync(memory)).toEqual([])
})

it('does not list an agent again that was deleted here, also while its machine sleeps', async () => {
  const sides = await pair()
  await sides.ask()
  const { child } = await sides.spawn()
  await sides.report('on sandbox')
  const { machineId } = sides
  const ids = (rows: unknown) => (rows as { id: string }[]).map(({ id }) => id)
  const live = async () => ids(await sides.service.query(machineId, { op: 'session.list' }))
  const remembered = async () =>
    ids(await sides.service.remembered(machineId, { op: 'session.list' }))
  // Its launch is complete, so it is not noted for deletion any more.
  expect(await live()).toEqual([child.id])

  sides.saved.addRemoval({ machineId: 'another', sessionId: child.id })
  expect(await live()).toEqual([child.id])
  sides.saved.dropRemoval(child.id)
  sides.saved.addRemoval({ machineId, sessionId: child.id })
  expect(await live()).toEqual([])
  sides.saved.dropRemoval(child.id)
  expect(await live()).toEqual([child.id])

  await sides.cut()
  expect(await remembered()).toEqual([child.id])
  await sides.pc.call('parent', 'session.destroy', {
    targetSessionId: child.id,
    idempotencyKey: 'destroy',
  })
  expect(await remembered()).toEqual([])
  await sides.restartPc()
  expect(await remembered()).toEqual([])
  expect(await sides.host.store.exists(child.id)).toBe(true)
  await sides.reconnect()
  await vi.waitFor(() => expect(sides.saved.removals()).toEqual([]), { timeout: 20_000 })
  expect(await live()).toEqual([])
})
