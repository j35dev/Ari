// @vitest-environment node
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MachineAgentFollower } from './machine-agent-follow'
import { pcAndMachine, type FakeAgent, type PcAndMachine } from './testing/machine-agents'
import { useTempDirs } from './testing/temp-dirs'

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

const temporary = useTempDirs()
let open: PcAndMachine | undefined
afterEach(async () => {
  await open?.close()
  open = undefined
  vi.restoreAllMocks()
})

/** An agent that works on `Long work` until the test lets it end, and asks about `Ask`. */
function agent() {
  let finish!: () => void
  const finished = new Promise<void>((done) => (finish = done))
  const there: FakeAgent = async function* (turn) {
    if (turn.prompt.includes('Ask')) yield* turn.ask('Which colour?')
    if (turn.prompt.includes('Long work')) await Promise.race([finished, turn.stopped])
    writeFileSync(join(turn.cwd, 'made.txt'), 'there\n')
    return 'Finished there.'
  }
  return { there, finish: () => finish() }
}

async function pair(there: FakeAgent, timing = {}) {
  open = await pcAndMachine(temporary('ari-machine-code-'), {
    there,
    timing: { reconnectMs: [], ...timing },
  })
  const sides = open
  sides.pc.policy = { ...sides.pc.policy, maxDepth: 2, recursiveDelegation: true }
  await sides.pc.add('lead')
  await sides.pc.add('parent', { parentSessionId: 'lead', rootSessionId: 'lead' })
  await sides.ask()
  const asked: string[] = []
  const query = sides.service.query.bind(sides.service)
  const seen = vi.spyOn(sides.service, 'query').mockImplementation((id, asking) => {
    asked.push(asking.op)
    return query(id, asking)
  })
  const settled = (id: string) =>
    vi.waitFor(
      async () => expect((await sides.pc.store.load(id)).lastTurn?.stopReason).toBe('completed'),
      { timeout: 20_000 },
    )
  return { sides, asked, query, seen, settled }
}

/**
 * The answer to a request that must not take as long as a turn does, which never ends by itself
 * here. A slow computer may still need many seconds, most of them for Git on both sides.
 */
function soon<T>(answer: Promise<T>): Promise<T> {
  return Promise.race([
    answer,
    new Promise<never>((_, reject) => {
      setTimeout(() => reject(new Error('It still waits.')), 30_000).unref()
    }),
  ])
}
const params = (method: 'session.diff' | 'session.integrate', targetSessionId: string) =>
  method === 'session.diff'
    ? { targetSessionId }
    : { targetSessionId, snapshotCommit: 'a'.repeat(40), idempotencyKey: 'take' }
const WAIT = {
  code: 'invalid_request',
  message: 'Wait for the child to settle before inspecting its snapshot.',
}

describe('the code of an agent that is at work', () => {
  it.each([
    ['session.diff', 'works', 'Long work'],
    ['session.integrate', 'waits for an answer', 'Ask'],
  ] as const)('is refused at once: %s of one that %s', async (method, _, prompt) => {
    const { sides, asked } = await pair(agent().there)
    const { child } = await sides.spawn({ prompt })
    await vi.waitFor(async () => {
      const here = await sides.pc.store.load(child.id)
      expect(here.activeTurnId).not.toBeNull()
      expect(here.pendingInputs).toHaveLength(prompt === 'Ask' ? 1 : 0)
    })
    await expect(
      soon(sides.pc.call('parent', method, params(method, child.id))),
    ).rejects.toMatchObject(WAIT)
    expect(asked).not.toContain('agent.result')
  })

  it('is refused also when the machine has to be connected first', async () => {
    const { sides, asked } = await pair(agent().there)
    const { child } = await sides.spawn({ prompt: 'Long work' })
    await vi.waitFor(async () =>
      expect((await sides.pc.store.load(child.id)).activeTurnId).not.toBeNull(),
    )
    await sides.cut()
    sides.network.cut = false
    await expect(
      soon(sides.pc.call('parent', 'session.diff', { targetSessionId: child.id })),
    ).rejects.toMatchObject(WAIT)
    expect(asked).not.toContain('agent.result')
  })

  it.each(['before', 'while'])(
    'is refused when somebody at the machine gave it more work %s it was asked for',
    async (when) => {
      const { sides, seen, query, settled } = await pair(agent().there)
      const { child } = await sides.spawn()
      await settled(child.id)
      const more = async () => {
        await sides.host.engine.dispatch({
          type: 'turn.start',
          sessionId: child.id,
          text: 'Long work',
          attachments: [],
        })
      }
      if (when === 'before') await more()
      else {
        let begun: Promise<void> | undefined
        // Only once this PC has stopped listening, as it does to an agent without work.
        const later = () => new Promise((done) => setTimeout(done, 1_000)).then(more)
        seen.mockImplementation(async (id, asking) => {
          if (asking.op === 'agent.result') await (begun ??= later())
          return query(id, asking)
        })
      }
      await expect(
        soon(sides.pc.call('parent', 'session.diff', { targetSessionId: child.id })),
      ).rejects.toMatchObject(WAIT)
    },
  )
})

describe('the code of an agent that has finished', () => {
  it.each([
    ['right after a reconnect', 'first', 'longer than'],
    ['right after a reconnect', 'second', 'less than'],
    ['while it is on its way', 'first', 'less than'],
  ])(
    'comes %s, for the %s turn, when it takes %s a look at the agent',
    async (when, turn, takes) => {
      const work = agent()
      const { sides, seen, query, settled } = await pair(work.there, { catchUpMs: 5_000 })
      const { child } = await sides.spawn(turn === 'first' ? { prompt: 'Long work' } : {})
      if (turn === 'second') {
        await settled(child.id)
        await sides.pc.call('parent', 'session.prompt', {
          targetSessionId: child.id,
          text: 'Long work',
          idempotencyKey: 'more',
        })
      }
      await vi.waitFor(async () =>
        expect((await sides.pc.store.load(child.id)).activeTurnId).not.toBeNull(),
      )
      let ready = false
      const collected = vi.fn()
      seen.mockImplementation(async (id, asking) => {
        if (asking.op !== 'agent.result') return query(id, asking)
        collected()
        return ready ? query(id, asking) : { state: 'working' }
      })
      if (when === 'right after a reconnect') await sides.cut()
      work.finish()
      await vi.waitFor(async () =>
        expect((await sides.host.store.load(child.id)).activeTurnId).toBeNull(),
      )
      if (when === 'right after a reconnect') sides.network.cut = false
      else await vi.waitFor(() => expect(collected).toHaveBeenCalled(), { timeout: 10_000 })
      expect((await sides.pc.store.load(child.id)).activeTurnId).not.toBeNull()
      const looks = vi.spyOn(MachineAgentFollower.prototype, 'catchUp')
      const taken = sides.pc.call('parent', 'session.diff', {
        targetSessionId: child.id,
        patch: true,
      })
      // A second look begins once the first had its time.
      await vi.waitFor(() => expect(looks).toHaveBeenCalledTimes(takes === 'longer than' ? 2 : 1), {
        timeout: 20_000,
      })
      ready = true
      expect(await taken).toMatchObject({ patch: expect.stringContaining('+there') })
      const here = await sides.pc.store.load(child.id)
      expect(here.activeTurnId).toBeNull()
      expect(here.lastTurn).toMatchObject({
        stopReason: 'completed',
        turnId: (await sides.host.store.load(child.id)).lastTurn?.turnId,
      })
    },
  )

  it.each([
    ['the line died, and the old request never ends', 'never'],
    ['the line died just before the old request went out', 'before'],
    ['the line died, and the old request is answered after the new one began', 'late'],
    ['the first request on the new line gets no answer', 'first'],
  ])('comes right after a reconnect when %s', async (_, what) => {
    const work = agent()
    const { sides, seen, query } = await pair(work.there)
    let sent = 0
    let onTheNewLine: (() => Promise<void>) | undefined
    seen.mockImplementation(async (id, asking) => {
      if (asking.op !== 'agent.events') return query(id, asking)
      try {
        const answer = query(id, asking)
        answer.catch(() => undefined)
        await onTheNewLine?.()
        return await answer
      } finally {
        sent = 0
      }
    })
    sides.network.onRequest = (_path, body) => {
      if (body.includes('agent.events') && !body.includes('"waitMs":0')) sent = Date.now()
    }
    const { child } = await sides.spawn({ prompt: 'Long work' })
    await vi.waitFor(async () =>
      expect((await sides.pc.store.load(child.id)).activeTurnId).not.toBeNull(),
    )
    // This PC has everything there is, and its question for more is on its way.
    await vi.waitFor(() => expect(sent && Date.now() - sent).toBeGreaterThan(300))
    let answerLate!: () => void
    const late = vi.fn((_body: string) => new Promise<void>((done) => (answerLate = done)))
    if (what !== 'first') sides.network.late = late
    if (what === 'before') {
      // Each request asks first who is there, and that is what hears nothing any more.
      await new Promise<void>((done) => {
        sides.network.onRequest = (path) => {
          if (path.includes('/query')) return
          sides.network.onRequest = () => undefined
          queueMicrotask(() => {
            sides.network.cut = true
            done()
          })
        }
      })
    }
    await sides.cut()
    work.finish()
    await vi.waitFor(async () =>
      expect((await sides.host.store.load(child.id)).activeTurnId).toBeNull(),
    )
    if (what !== 'first')
      await vi.waitFor(() => {
        expect(late).toHaveBeenCalled()
        const question = late.mock.calls.some(([body]) => body.includes('agent.events'))
        expect(question).toBe(what !== 'before')
      })
    sides.network.late = undefined
    onTheNewLine = async () => {
      onTheNewLine = undefined
      if (what === 'late') answerLate()
      if (what !== 'first') return
      await new Promise((done) => setTimeout(done, 500))
      throw new Error('No answer.')
    }
    sides.network.cut = false
    expect(
      await soon(
        sides.pc.call('parent', 'session.diff', { targetSessionId: child.id, patch: true }),
      ),
    ).toMatchObject({ patch: expect.stringContaining('+there') })
    expect(sides.reached).toHaveLength(1)

    // Each entry is here once, and in the order of the machine.
    await new Promise((done) => setTimeout(done, 300))
    const copied: number[] = []
    for await (const chunk of (await sides.pc.store.openJournal(child.id)).readByChunk())
      for (const { kind, value } of chunk as { kind: string; value: { remoteSeq?: number } }[])
        if (kind === 'value' && value.remoteSeq !== undefined) copied.push(value.remoteSeq)
    expect(copied.length).toBeGreaterThan(3)
    expect(copied).toEqual([...new Set(copied)].sort((a, b) => a - b))
  })

  it('is taken from this PC without a word to its machine when it is here', async () => {
    const { sides, asked, settled } = await pair(agent().there)
    const { child } = await sides.spawn()
    await settled(child.id)
    await sides.cut()
    const before = asked.length
    await sides.pc.call('parent', 'session.diff', { targetSessionId: child.id })
    expect(sides.reached).toEqual([])
    expect(asked).toHaveLength(before)
  })
})

it('does not connect a machine for a session that may not have the code', async () => {
  const { sides, asked } = await pair(agent().there)
  const { child } = await sides.spawn({ prompt: 'Long work' })
  await vi.waitFor(async () =>
    expect((await sides.pc.store.load(child.id)).activeTurnId).not.toBeNull(),
  )
  await sides.cut()
  sides.network.cut = false
  const before = asked.length
  for (const method of ['session.diff', 'session.integrate'] as const)
    await expect(
      soon(sides.pc.call('lead', method, params(method, child.id))),
    ).rejects.toMatchObject({
      code: 'scope_denied',
      message: 'Only direct child changes may be inspected or integrated.',
    })
  expect(sides.reached).toEqual([])
  expect(asked).toHaveLength(before)
})
