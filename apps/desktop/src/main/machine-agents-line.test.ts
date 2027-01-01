/* eslint-disable require-yield -- A fake agent may only work and answer, without a report in between. */
// @vitest-environment node
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { RemoteError } from '@ari/remote-client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  git,
  pcAndMachine,
  type FakeAgent,
  type FixtureOptions,
  type PcAndMachine,
} from './testing/machine-agents'
import { useTempDirs } from './testing/temp-dirs'

vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 })

const temporary = useTempDirs()
let open: PcAndMachine | undefined
afterEach(async () => {
  await open?.close()
  open = undefined
})
async function pair(options?: FixtureOptions): Promise<PcAndMachine> {
  open = await pcAndMachine(temporary('ari-machine-line-'), options)
  await open.pc.add('parent')
  await open.ask()
  return open
}

/** An agent that says when it starts, and ends when the test lets it. */
function held() {
  let finish!: () => void
  const finished = new Promise<void>((done) => (finish = done))
  const started: string[] = []
  const folders: string[] = []
  const agent: FakeAgent = async function* (turn) {
    started.push(turn.prompt)
    folders.push(turn.cwd)
    await Promise.race([finished, turn.stopped])
    writeFileSync(join(turn.cwd, 'made.txt'), 'there\n')
    return 'Finished there.'
  }
  const running = (count = 1) =>
    vi.waitFor(() => expect(started).toHaveLength(count), { timeout: 20_000 })
  return { agent, finish: () => finish(), started, folders, running }
}
/** The work is over on the machine, whether or not this PC knows. */
const settledThere = (sides: PcAndMachine, sessionId: string) =>
  vi.waitFor(
    async () => {
      const model = await sides.host.store.load(sessionId)
      expect(model.activeTurnId).toBeNull()
      expect(model.lastTurn?.stopReason).toBe('completed')
    },
    { timeout: 20_000 },
  )

describe('a connection that is lost during a launch', () => {
  it.each(['agent.code', 'agent.start', 'agent.send'])(
    'starts one agent and one turn when the answer to %s is lost',
    async (op) => {
      const work = held()
      const sides = await pair({ there: work.agent })
      writeFileSync(join(sides.pcRepo, 'new.txt'), 'new\n')
      let lost = false
      sides.network.loseAnswer = (_path, body) => {
        if (lost || !body.includes(`"${op}"`)) return false
        return (lost = true)
      }
      const { child } = await sides.spawn()
      await work.running()
      expect(lost).toBe(true)
      work.finish()
      await sides.report('Finished there.')
      expect(work.started).toHaveLength(1)
      expect((await sides.host.store.listSessions()).map(({ id }) => id)).toEqual([child.id])
    },
  )

  it.each(['query', 'command'] as const)(
    'connects again when the connection is gone before a %s leaves',
    async (method) => {
      const sides = await pair()
      const gone = new RemoteError('unauthenticated', 'Reconnect or pair this computer first.')
      const real = sides.service[method].bind(sides.service) as (...args: unknown[]) => never
      let lost = false
      vi.spyOn(sides.service, method).mockImplementation(async (...args: unknown[]) => {
        if (lost || !/^agent\./.test((args[1] as { op: string }).op)) return real(...args)
        lost = true
        await sides.cut()
        sides.network.cut = false
        throw gone
      })
      const { child } = await sides.spawn()
      expect(lost).toBe(true)
      expect(sides.reached).toHaveLength(1)
      expect((await sides.host.store.listSessions()).map(({ id }) => id)).toEqual([child.id])
    },
  )

  it('goes on with the same agent when the same command is run again', async () => {
    const work = held()
    const sides = await pair({ there: work.agent })
    sides.network.loseAnswer = (_path, body) => {
      if (body.includes('"agent.start"')) sides.network.cut = true
      return false
    }
    await expect(sides.spawn()).rejects.toMatchObject({ code: 'machine_unreachable' })
    sides.network.loseAnswer = () => false
    // The machine did set it up, and keeps it for the launch that goes on.
    await vi.waitFor(async () => expect(await sides.host.store.listSessions()).toHaveLength(1), {
      timeout: 20_000,
    })
    sides.network.cut = false
    const first = await sides.spawn()
    const again = await sides.spawn()
    expect(again.child.id).toBe(first.child.id)
    await work.running()
    work.finish()
    await sides.report('Finished there.')
    expect(work.started).toHaveLength(1)
    expect(await sides.host.store.listSessions()).toHaveLength(1)
  })

  it('deletes what the machine set up when nobody goes on with it', async () => {
    const sides = await pair()
    sides.network.loseAnswer = (_path, body) => {
      if (body.includes('"agent.start"')) sides.network.cut = true
      return false
    }
    await expect(sides.spawn()).rejects.toThrow('cannot be reached')
    sides.network.loseAnswer = () => false
    await vi.waitFor(async () => expect(await sides.host.store.listSessions()).toHaveLength(1), {
      timeout: 20_000,
    })
    expect(sides.saved.removals()).toHaveLength(1)
    await sides.reconnect()
    await vi.waitFor(() => expect(sides.saved.removals()).toEqual([]), { timeout: 20_000 })
    expect(await sides.host.store.listSessions()).toEqual([])
    expect(git(sides.hostRepo, 'for-each-ref', 'refs/ari')).toBe('')
  })
})

describe('a connection that is lost while an agent works', () => {
  it('delivers the report once when it is back, with the code', async () => {
    const work = held()
    const sides = await pair({ there: work.agent, timing: { reconnectMs: [] } })
    const { child } = await sides.spawn()
    await work.running()
    await sides.cut()
    work.finish()
    await settledThere(sides, child.id)
    // Looking does not wake the machine.
    for (const [method, params] of [
      ['session.status', { targetSessionId: child.id }],
      ['session.read', { targetSessionId: child.id }],
      ['session.wait', { targetSessionIds: [child.id], timeoutMs: 50 }],
      ['machines.list', {}],
    ] as const)
      await sides.pc.call('parent', method, params)
    expect(
      await sides.pc.call('parent', 'session.read', { targetSessionId: child.id }),
    ).toMatchObject({ machine: { name: 'sandbox', connected: false } })
    expect(sides.reached).toEqual([])
    expect(sides.reports().filter((text) => text.includes('Finished'))).toEqual([])

    await sides.reconnect()
    await sides.report('Finished there.')
    await sides.cut()
    await sides.reconnect()
    await sides.pc.engine.quiesce('parent')
    expect(sides.reports().filter((text) => text.includes('Finished there.'))).toHaveLength(1)
    expect(
      await sides.pc.call('parent', 'session.diff', { targetSessionId: child.id, patch: true }),
    ).toMatchObject({ patch: expect.stringContaining('+there') })
  })

  it('asks its question once after the connection is back, and takes the answer', async () => {
    let ready!: () => void
    const cut = new Promise<void>((done) => (ready = done))
    const sides = await pair({
      there: async function* (turn) {
        await cut
        const answer = yield* turn.ask('Which colour?')
        return `It is ${answer}.`
      },
    })
    const { child } = await sides.spawn()
    await vi.waitFor(async () =>
      expect((await sides.host.store.load(child.id)).activeTurnId).not.toBeNull(),
    )
    await sides.cut()
    ready()
    await vi.waitFor(
      async () => expect((await sides.host.store.load(child.id)).pendingInputs).toHaveLength(1),
      { timeout: 20_000 },
    )
    await sides.restartPc()
    await sides.reconnect()
    const question = await sides.report('Which colour?')
    await sides.cut()
    await sides.reconnect()
    await sides.pc.call('parent', 'session.answer', {
      targetSessionId: child.id,
      inputId: /--input (\S+)/.exec(question)![1],
      value: 'green',
      idempotencyKey: 'answer',
    })
    await sides.report('It is green.')
    expect(sides.reports().filter((text) => text.includes('is waiting for you'))).toHaveLength(1)
  })

  it('says nothing of a silent machine while its agent waits for an answer from here', async () => {
    const sides = await pair({
      there: async function* (turn) {
        return `It is ${yield* turn.ask('Which colour?')}.`
      },
      timing: { noticeMs: 100, reconnectMs: [50] },
    })
    const { child } = await sides.spawn()
    const question = await sides.report('Which colour?')
    await sides.pc.engine.quiesce('parent')
    await sides.cut()
    await sides.restartPc()
    await new Promise((resolve) => setTimeout(resolve, 1000))
    expect(sides.reached).toEqual([])
    sides.network.cut = false
    await sides.pc.call('parent', 'session.answer', {
      targetSessionId: child.id,
      inputId: /--input (\S+)/.exec(question)![1],
      value: 'green',
      idempotencyKey: 'answer',
    })
    await sides.report('It is green.')
    expect(sides.reports().filter((text) => text.includes('has not answered'))).toEqual([])
  })

  it('loses no entry and writes none twice when answers are lost on the way', async () => {
    const work = held()
    const sides = await pair({ there: work.agent, timing: { reconnectMs: [20, 20, 20, 20, 20] } })
    let drop = 0
    sides.network.loseAnswer = (path, body) =>
      `${path}${body}`.includes('agent.events') && ++drop % 2 === 1
    const { child } = await sides.spawn()
    await work.running()
    work.finish()
    await sides.report('Finished there.')
    sides.network.loseAnswer = () => false
    const there = await sides.host.store.load(child.id)
    const here = await sides.pc.store.load(child.id)
    expect(here.messages.map(({ parts }) => parts)).toEqual(there.messages.map(({ parts }) => parts))
    expect(here.activeTurnId).toBeNull()
  })

  it('keeps the agent at work while Ari on this PC is closed, and reports after it starts', async () => {
    const work = held()
    const sides = await pair({ there: work.agent })
    const { child } = await sides.spawn()
    await work.running()
    await sides.restartPc(async () => {
      work.finish()
      await settledThere(sides, child.id)
    })
    await sides.report('Finished there.')
    await sides.restartPc()
    await sides.pc.engine.quiesce('parent')
    expect(sides.reports().filter((text) => text.includes('Finished there.'))).toHaveLength(1)
    expect(work.started).toHaveLength(1)
    expect((await sides.pc.store.load(child.id)).lastTurn?.stopReason).toBe('completed')
  })

  it('tells the parent once that the machine is silent, and how to go on', async () => {
    const work = held()
    const sides = await pair({ there: work.agent, timing: { noticeMs: 300, reconnectMs: [50] } })
    const { child } = await sides.spawn()
    await work.running()
    await sides.cut()
    const notice = await sides.report('has not answered for a while')
    expect(notice).toContain('Ari keeps trying to connect')
    expect(notice).toContain(`ari session destroy ${child.id}`)
    // An order to it is refused with the reason instead of waiting.
    await expect(
      sides.pc.call('parent', 'session.prompt', {
        targetSessionId: child.id,
        text: 'And now?',
        idempotencyKey: 'next',
      }),
    ).rejects.toMatchObject({
      code: 'machine_unreachable',
      message: expect.stringContaining('the same command can work later'),
    })
    work.finish()
    await settledThere(sides, child.id)
    await sides.reconnect()
    await sides.report('Finished there.')
  })

  it.each(['nothing', 'only the start of the turn'])(
    'says that the machine is silent, and not that the task never began, when %s came back',
    async (came) => {
      const work = held()
      const sides = await pair({ there: work.agent, timing: { noticeMs: 300, reconnectMs: [50] } })
      const query = sides.service.query.bind(sides.service)
      let shown = came === 'nothing' ? -1 : undefined
      const copying = vi.spyOn(sides.service, 'query').mockImplementation(async (id, asked) => {
        const answer = await query(id, asked)
        if (asked.op !== 'agent.events' || !answer) return answer
        const { events } = answer as { events: { type: string; seq: number }[] }
        shown ??= events.find(({ type }) => type === 'turn.started')?.seq
        const until = shown ?? Infinity
        return {
          events: events.filter(({ seq }) => seq <= until),
          last:
            shown === undefined ? (answer as { last: number }).last : Math.max(asked.after, until),
          more: false,
        }
      })
      const { child } = await sides.spawn()
      await work.running()
      const here = () => sides.pc.store.load(child.id)
      await vi.waitFor(async () =>
        expect((await here()).activeTurnId === null).toBe(came === 'nothing'),
      )
      await sides.cut()
      copying.mockRestore()
      expect((await here()).messages).toEqual([])
      sides.saved.setAllowed(sides.machineId, false)
      await sides.restartPc()
      expect(await sides.report('has not answered for a while')).toContain(
        'the user no longer lets agents work there',
      )
      work.finish()
      await settledThere(sides, child.id)
      sides.network.cut = false
      await sides.pc.call('parent', 'session.diff', { targetSessionId: child.id })
      await sides.report('Finished there.')
      expect(sides.reports().filter((text) => text.includes('not started'))).toEqual([])
      expect(work.started).toHaveLength(1)
    },
  )

  it.each(['', ', also after Ari was closed'])(
    'connects by itself for an agent at work%s, and its report arrives',
    async (closed) => {
      const work = held()
      const sides = await pair({ there: work.agent })
      const { child } = await sides.spawn()
      await work.running()
      await sides.cut()
      if (closed) await sides.restartPc()
      work.finish()
      await settledThere(sides, child.id)
      sides.network.cut = false
      await sides.report('Finished there.')
      // Nothing is left to wait for, so a machine that goes to sleep now is left alone.
      await sides.pc.engine.quiesce('parent')
      const before = sides.reached.length
      await sides.cut()
      await new Promise((resolve) => setTimeout(resolve, 1000))
      expect(sides.reached).toHaveLength(before)
    },
  )

  it.each(['shell', 'subagent'] as const)(
    'wakes a machine for a %s that outlives the turn only when its result is awaited',
    async (kind) => {
      const sides = await pair({ timing: { noticeMs: 100, reconnectMs: [50] } })
      const { child } = await sides.spawn()
      await sides.report('Build there')
      // A parent whose own turn is cut off by the restart is not woken again.
      await sides.pc.engine.quiesce('parent')
      await sides.pc.engine.record(child.id, {
        type: 'background.task.updated',
        taskId: 'left-running',
        kind,
        label: 'Left running',
        status: 'running',
      })
      await sides.cut()
      await sides.restartPc()
      const before = sides.reached.length
      if (kind === 'subagent') await sides.report('has not answered for a while')
      else await new Promise((resolve) => setTimeout(resolve, 1000))
      expect(sides.reached.length > before).toBe(kind === 'subagent')
      expect(sides.reports().some((text) => text.includes('has not answered'))).toBe(
        kind === 'subagent',
      )
    },
  )

  it.each([
    ['the work is taken back', false],
    ['the user turns it on again', true],
  ])('does not connect to a machine that was turned off until %s', async (_, on) => {
    const work = held()
    const sides = await pair({ there: work.agent, timing: { noticeMs: 300, reconnectMs: [50] } })
    const { child } = await sides.spawn()
    await work.running()
    await sides.cut()
    sides.saved.setAllowed(sides.machineId, false)
    await sides.restartPc()
    work.finish()
    await settledThere(sides, child.id)
    sides.network.cut = false
    const before = sides.reached.length
    expect(await sides.report('has not answered for a while')).toContain(
      'the user no longer lets agents work there',
    )
    await expect(
      sides.pc.call('parent', 'session.message', {
        targetSessionId: child.id,
        text: 'Are you there?',
        idempotencyKey: 'there',
      }),
    ).rejects.toMatchObject({ code: 'machine_not_allowed' })
    expect(sides.reached).toHaveLength(before)
    if (on) sides.saved.setAllowed(sides.machineId, true)
    else await sides.pc.call('parent', 'session.diff', { targetSessionId: child.id })
    await sides.report('Finished there.')
  })

  it('tells the parent when Ari on the machine ended in the middle of a turn', async () => {
    const work = held()
    const sides = await pair({ there: work.agent })
    const { child } = await sides.spawn()
    await work.running()
    await sides.restartHost()
    await sides.reconnect()
    await sides.report('The turn was stopped on sandbox')
    expect((await sides.pc.store.load(child.id)).activeTurnId).toBeNull()
  })

  it('wakes nobody about a stop that was asked for here, even before the start was copied', async () => {
    const work = held()
    const sides = await pair({ there: work.agent })
    let copy!: () => void
    const copied = new Promise<void>((resolve) => (copy = resolve))
    const query = sides.service.query.bind(sides.service)
    vi.spyOn(sides.service, 'query').mockImplementation(async (id, asked) => {
      if (asked.op === 'agent.events') await copied
      return query(id, asked)
    })
    const { child } = await sides.spawn()
    await work.running()
    expect((await sides.pc.store.load(child.id)).activeTurnId).toBeNull()
    expect(
      await sides.pc.engine.dispatch({ type: 'turn.interrupt', sessionId: child.id }),
    ).toMatchObject({ accepted: true })
    copy()
    await vi.waitFor(
      async () =>
        expect((await sides.pc.store.load(child.id)).lastTurn?.stopReason).toBe('interrupted'),
      { timeout: 20_000 },
    )
    expect((await sides.host.store.load(child.id)).lastTurn?.stopReason).toBe('interrupted')
    await sides.pc.engine.quiesce('parent')
    expect(sides.reports()).toHaveLength(1)
  })
})

describe('deleting an agent', () => {
  it('deletes it here at once and there when the machine is back, also after a restart', async () => {
    const work = held()
    const sides = await pair({ there: work.agent, timing: { reconnectMs: [] } })
    const { child } = await sides.spawn()
    await work.running()
    await sides.cut()
    expect(
      await sides.pc.call('parent', 'session.destroy', {
        targetSessionId: child.id,
        idempotencyKey: 'destroy',
      }),
    ).toMatchObject({
      destroyed: true,
      note: expect.stringContaining('on sandbox are deleted when that machine is connected again'),
    })
    expect(await sides.pc.store.exists(child.id)).toBe(false)
    expect(git(sides.pcRepo, 'for-each-ref', 'refs/ari')).toBe('')
    expect(sides.reached).toEqual([])
    await sides.restartPc()
    expect(await sides.host.store.exists(child.id)).toBe(true)
    await sides.reconnect()
    await vi.waitFor(() => expect(sides.saved.removals()).toEqual([]), { timeout: 20_000 })
    expect(await sides.host.store.exists(child.id)).toBe(false)
    expect(existsSync(work.folders[0]!)).toBe(false)
  })

  it('says so when the agent was deleted on its machine', async () => {
    const work = held()
    const sides = await pair({ there: work.agent })
    const { child } = await sides.spawn()
    await work.running()
    await sides.cut()
    work.finish()
    await settledThere(sides, child.id)
    await sides.host.runtime.revoke(child.id, 'destroy')
    await sides.host.store.destroy(child.id)
    await sides.reconnect()
    await sides.report('is not on sandbox any more')
  })
})

it('takes no code that is not the work of its agent', async () => {
  const work = held()
  const sides = await pair({ there: work.agent })
  const { child } = await sides.spawn()
  await work.running()
  const before = git(sides.pcRepo, 'for-each-ref')
  sides.network.rewrite = (answer) =>
    answer.replace(/(?<="dataBase64":")[^"]+/, (data) =>
      Buffer.alloc(Buffer.from(data, 'base64').length, 'junk').toString('base64'),
    )
  work.finish()
  // The report comes all the same; only the code is missing.
  await sides.report('Finished there.')
  await expect(
    sides.pc.call('parent', 'session.diff', { targetSessionId: child.id }),
  ).rejects.toMatchObject({ code: 'code_refused' })
  expect(git(sides.pcRepo, 'for-each-ref')).toBe(before)
  sides.network.rewrite = undefined
  await sides.pc.call('parent', 'session.diff', { targetSessionId: child.id })
})
