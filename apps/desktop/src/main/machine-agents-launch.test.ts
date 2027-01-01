/* eslint-disable require-yield -- A fake agent may only work and answer, without a report in between. */
// @vitest-environment node
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ControlMachines } from '@ari/engine/control-machines'
import {
  MODELS,
  git,
  pcAndMachine,
  type FixtureOptions,
  type PcAndMachine,
} from './testing/machine-agents'
import { useTempDirs } from './testing/temp-dirs'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

const temporary = useTempDirs()
let open: PcAndMachine | undefined
afterEach(async () => {
  await open?.close()
  open = undefined
})
async function pair(options?: FixtureOptions, parent = {}): Promise<PcAndMachine> {
  open = await pcAndMachine(temporary('ari-machine-launch-'), options)
  await open.pc.add('parent', parent)
  return open
}
/** Nothing was made on the machine, and nothing is left to be deleted there. */
async function nothingThere(sides: PcAndMachine): Promise<void> {
  expect(await sides.host.store.listSessions()).toEqual([])
  expect(git(sides.hostRepo, 'for-each-ref', 'refs/ari')).toBe('')
  expect((await sides.pc.store.listSessions()).map(({ id }) => id)).toEqual(['parent'])
}

describe('the switch of a machine', () => {
  it('is off at first: a launch is refused with its name, and only a direct question shows it', async () => {
    const sides = await pair({ allow: false })
    const sent = vi.fn()
    sides.network.onRequest = sent
    await expect(sides.spawn()).rejects.toMatchObject({
      code: 'machine_not_allowed',
      message: expect.stringContaining('Settings, Machines, sandbox: "Let agents work here"'),
    })
    expect(await sides.pc.call('parent', 'machines.list', {})).toEqual({ machines: [] })
    expect(await sides.pc.call('parent', 'machines.list', { machine: 'Sandbox' })).toMatchObject({
      machines: [{ name: 'sandbox', agentsAllowed: false, note: expect.stringContaining('Only the user') }],
    })
    expect(sent).not.toHaveBeenCalled()
    await nothingThere(sides)
  })

  it('lists one that is on, with its agents, and never connects to one that sleeps', async () => {
    const sides = await pair()
    expect(await sides.pc.call('parent', 'machines.list', {})).toEqual({
      machines: [
        {
          machineId: sides.machineId,
          name: 'sandbox',
          agentsAllowed: true,
          status: 'online',
          projectThere: true,
          runningSessions: 0,
          agents: [{ driverKind: 'codex', available: true, models: ['small', 'large'] }],
        },
      ],
    })
    await sides.cut()
    expect(await sides.pc.call('parent', 'machines.list', {})).toMatchObject({
      machines: [{ name: 'sandbox', status: 'asleep or offline' }],
    })
    expect(sides.reached).toEqual([])
  })

  it.each([true, false])('tells a session of other machines only when one is on: %s', async (allow) => {
    const sides = await pair({ allow })
    await sides.ask()
    expect(sides.reports()).toHaveLength(1)
    expect(sides.reports()[0]!.includes('`--machine <name>`')).toBe(allow)
  })

  it('stops a launch that was under way when the user turned it off', async () => {
    const sides = await pair()
    sides.network.onRequest = (_path, body) => {
      if (body.includes('agent.start')) sides.saved.setAllowed(sides.machineId, false)
    }
    await expect(sides.spawn()).rejects.toMatchObject({ code: 'machine_not_allowed' })
    await vi.waitFor(() => expect(sides.saved.removals()).toEqual([]), { timeout: 10_000 })
    await nothingThere(sides)
  })

  it('does not start a task that waited here while the user turned it off', async () => {
    const started: string[] = []
    let finish!: () => void
    const finished = new Promise<void>((resolve) => (finish = resolve))
    const sides = await pair({
      there: async function* (turn) {
        started.push(turn.prompt)
        await finished
        return 'Finished there.'
      },
    })
    await sides.ask()
    const { child } = await sides.spawn()
    await vi.waitFor(() => expect(started).toHaveLength(1), { timeout: 20_000 })
    await sides.pc.call('parent', 'session.prompt', {
      targetSessionId: child.id,
      text: 'More',
      idempotencyKey: 'more',
    })
    sides.saved.setAllowed(sides.machineId, false)
    finish()
    await sides.report('no longer lets agents work on sandbox')
    expect(started).toHaveLength(1)
  })
})

describe('limits of an agent there', () => {
  it('gives it no more permission than its parent, and nothing of this PC', async () => {
    const sides = await pair({}, { permissionMode: 'allow-edits' })
    const bodies: string[] = []
    sides.network.onRequest = (_path, body) => bodies.push(body)
    await expect(
      sides.spawn({ permissionMode: 'full', idempotencyKey: 'more' }),
    ).rejects.toMatchObject({
      code: 'scope_denied',
    })
    expect(bodies).toEqual([])
    const { child } = await sides.spawn()
    expect(child.permissionMode).toBe('allow-edits')
    expect((await sides.host.store.load(child.id)).session).toMatchObject({
      permissionMode: 'allow-edits',
      delegatedBy: { deviceId: expect.any(String) },
    })
    const parent = (await sides.pc.store.load('parent')).session!
    const { ARI_CONTROL_TOKEN: token, ARI_CONTROL_URL: url } = (await sides.pc.runtime.environment(
      parent,
    )) as Record<string, string>
    expect(token).toBeTruthy()
    for (const own of [token!, url!, sides.pcRepo, JSON.stringify(sides.pcRepo).slice(1, -1)])
      expect(bodies.some((body) => body.includes(own))).toBe(false)
  })

  it('lets it use no machines of that computer, by any way in', async () => {
    const further = new Proxy(
      {},
      {
        get: () => () => {
          throw new Error('An agent reached another machine.')
        },
      },
    ) as ControlMachines
    const sides = await pair({ further })
    const { child } = await sides.spawn()
    await sides.host.engine.quiesce(child.id)
    const launch = { title: 'Further', driverKind: 'codex', idempotencyKey: 'two' }
    for (const [method, params] of [
      ['machines.list', {}],
      ['session.spawn', { ...launch, machine: 'other' }],
      [
        'orchestration.launch',
        {
          sessionId: child.id,
          title: 'Further',
          assignment: { goal: 'Go on' },
          driverKind: 'codex',
          machine: 'other',
          idempotencyKey: 'three',
        },
      ],
    ] as const)
      await expect(sides.host.call(child.id, method, params), method).rejects.toMatchObject({
        code: 'scope_denied',
      })
  })

  it.each([
    ['signed out', { authStatus: 'unauthenticated' as const }, 'codex is signed out on sandbox'],
    ['missing', { installed: false }, 'codex is not installed on sandbox'],
  ])('refuses an agent that is %s there before anything starts', async (_name, state, words) => {
    const sides = await pair({ models: [{ ...MODELS[0]!, ...state }] })
    await expect(sides.spawn()).rejects.toMatchObject({
      code: 'provider_unavailable',
      message: expect.stringContaining(words),
    })
    await nothingThere(sides)
  })

  it('counts it in the concurrency cap, like an agent here', async () => {
    let finish!: () => void
    const finished = new Promise<void>((done) => (finish = done))
    const started: string[] = []
    const sides = await pair({
      there: async function* (turn) {
        started.push(turn.session.sessionId)
        await Promise.race([finished, turn.stopped])
        return 'Done.'
      },
    })
    sides.pc.policy = { ...sides.pc.policy, maxConcurrentChildren: 1, maxChildrenPerSession: 2 }
    const one = await sides.spawn()
    const two = await sides.spawn({ idempotencyKey: 'two' })
    await vi.waitFor(() => expect(started).toEqual([one.child.id]), { timeout: 10_000 })
    await expect(sides.spawn({ idempotencyKey: 'three' })).rejects.toMatchObject({
      code: 'max_children',
    })
    expect((await sides.pc.store.load(two.child.id)).queuedMessages).toHaveLength(1)
    finish()
    await vi.waitFor(() => expect(started).toEqual([one.child.id, two.child.id]), {
      timeout: 20_000,
    })
  })
})

describe('the project on the machine', () => {
  const cloned = (sides: () => PcAndMachine) => ({
    clones: {
      start: vi.fn((_device: string, input: { cloneId: string }) => {
        const { root, pcRepo, hostRepo, projects, project } = sides()
        git(root, 'clone', '-q', pcRepo, `${hostRepo}-new`)
        git(`${hostRepo}-new`, 'remote', 'set-url', 'origin', git(pcRepo, 'remote', 'get-url', 'origin'))
        projects.push({ ...project, path: `${hostRepo}-new` })
        return { ok: true as const, clone: clone(input.cloneId) }
      }),
      get: (_device: string, cloneId: string) => clone(cloneId),
      cancel: () => null,
    },
    found: { list: async () => [], add: async () => null },
    create: async () => ({ projectId: 'x', name: 'x' }),
  })
  const clone = (cloneId: string) => ({
    cloneId,
    name: 'Shared',
    status: 'done' as const,
    stage: 'adding' as const,
    percent: null,
    projectId: 'their-project',
    existing: false,
    error: null,
  })

  it('is cloned first when the machine does not have it', async () => {
    const projects = cloned(() => open!)
    const sides = await pair({ withoutProject: true, projects: projects as never })
    const { child } = await sides.spawn()
    expect(projects.clones.start).toHaveBeenCalledOnce()
    expect(projects.clones.start.mock.calls[0]![1]).toMatchObject({
      url: 'https://github.com/Acme/Shared.git',
    })
    expect((await sides.host.store.load(child.id)).session?.projectId).toBe('their-project')
  })

  it('is refused clearly when it has no Git remote', async () => {
    const sides = await pair({ withoutProject: true })
    sides.cloneUrl = null
    await expect(sides.spawn()).rejects.toMatchObject({
      code: 'project_not_on_machine',
      message: expect.stringContaining('has no Git remote that sandbox could clone it from'),
    })
    await nothingThere(sides)
  })
})

it('says that Ari there needs an update when the host is from before this', async () => {
  const sides = await pair({ old: true })
  await expect(sides.spawn()).rejects.toMatchObject({
    code: 'machine_outdated',
    message: 'Ari on sandbox needs an update before agents can work there.',
  })
  expect(await sides.pc.call('parent', 'machines.list', {})).toMatchObject({
    machines: [{ name: 'sandbox', status: 'online', note: expect.stringContaining('needs an update') }],
  })
  await nothingThere(sides)
})

it('starts one from Aria in a project, whose result Aria brings into it', async () => {
  const sides = await pair({
    there: async function* (turn) {
      const { writeFileSync } = await import('node:fs')
      writeFileSync(join(turn.cwd, 'made.txt'), 'there\n')
      return 'Made.'
    },
  })
  await sides.pc.add('aria', { projectId: 'helm' })
  await sides.ask('aria')
  const { child } = await sides.pc.call<Awaited<ReturnType<PcAndMachine['spawn']>>>(
    'aria',
    'session.spawn',
    {
      projectId: 'project',
      title: 'Build there',
      driverKind: 'codex',
      modelId: 'small',
      machine: 'sandbox',
      prompt: 'Do it',
      idempotencyKey: 'one',
    },
  )
  expect(child).toMatchObject({ projectId: 'project', createdBy: { sessionId: 'aria' } })
  expect(child.parentSessionId).toBeUndefined()
  const told = await sides.report('Made.', 'aria')
  expect(told).toContain('ari session integrate')
  const diff = await sides.pc.call<{ currentSnapshotCommit: string }>('aria', 'session.diff', {
    targetSessionId: child.id,
  })
  expect(existsSync(join(sides.pcRepo, 'made.txt'))).toBe(false)
  await sides.pc.call('aria', 'session.integrate', {
    targetSessionId: child.id,
    snapshotCommit: diff.currentSnapshotCommit,
    idempotencyKey: 'integrate',
  })
  expect(existsSync(join(sides.pcRepo, 'made.txt'))).toBe(true)
})
