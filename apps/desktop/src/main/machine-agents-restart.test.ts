// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { pcAndMachine, type FakeAgent, type PcAndMachine } from './testing/machine-agents'
import { useTempDirs } from './testing/temp-dirs'

vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 })

const temporary = useTempDirs()
let open: PcAndMachine | undefined
afterEach(async () => {
  await open?.close()
  open = undefined
})

/** A parent whose turn goes on until something ends it, whenever it is told one of these words. */
async function pair(there: FakeAgent, busyWith: string, timing = {}): Promise<PcAndMachine> {
  open = await pcAndMachine(temporary('ari-machine-restart-'), {
    there,
    timing,
    here: async function* (turn) {
      if (turn.prompt.includes(busyWith)) await turn.stopped
      yield* []
    },
  })
  await open.pc.add('parent')
  await open.ask()
  return open
}
const parent = (sides: PcAndMachine) => sides.pc.store.load('parent')
/** Gives the parent a task of the user that it is still at when Ari ends. */
async function keepBusy(sides: PcAndMachine): Promise<void> {
  await sides.pc.engine.dispatch({
    type: 'turn.start',
    sessionId: 'parent',
    text: 'Long work',
    attachments: [],
  })
  await sides.report('Long work')
}
const reported = (sides: PcAndMachine, words: string) =>
  sides.reports().filter((text) => text.includes(words))
/** Long enough for everything that waits for a session to go out. */
async function calm(sides: PcAndMachine): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 700))
  await sides.pc.engine.quiesce('parent')
}
/** An agent that ends its turn when the test lets it. */
function held() {
  let finish!: () => void
  const finished = new Promise<void>((done) => (finish = done))
  const agent: FakeAgent = async function* (turn) {
    yield* []
    await Promise.race([finished, turn.stopped])
    return 'Finished there.'
  }
  return { agent, finish: () => finish() }
}

describe.each([
  ['closed', false],
  ['gone after a crash', true],
])('a parent whose turn Ari left open when it was %s', (_, crash) => {
  it('gets the report of an agent on a machine whose question is answered after the start', async () => {
    const sides = await pair(async function* (turn) {
      return `It is ${yield* turn.ask('Which colour?')}.`
    }, 'Which colour?')
    const { child } = await sides.spawn()
    await sides.report('Which colour?')
    expect((await parent(sides)).activeTurnId).not.toBeNull()
    await sides.restartPc(undefined, crash)
    expect((await parent(sides)).lastTurn).toMatchObject({ stopReason: 'interrupted' })
    await calm(sides)
    expect(sides.reports()).toHaveLength(2)

    const inputId = await vi.waitFor(async () => {
      const [input] = (await sides.pc.store.load(child.id)).pendingInputs
      expect(input).toBeDefined()
      return input!.inputId
    })
    await sides.pc.engine.dispatch({
      type: 'input.respond',
      sessionId: child.id,
      inputId,
      value: 'green',
    })
    await sides.report('It is green.')
    await sides.pc.engine.quiesce('parent')
    await sides.restartPc()
    await sides.ask()
    await calm(sides)
    expect(reported(sides, 'It is green.')).toHaveLength(1)
  })

  it('hears that the machine is silent', async () => {
    const work = held()
    const sides = await pair(work.agent, 'Long work', { noticeMs: 300, reconnectMs: [50] })
    await sides.spawn()
    await keepBusy(sides)
    await sides.cut()
    await sides.restartPc(undefined, crash)
    await sides.report('has not answered for a while')
    work.finish()
    await sides.reconnect()
    await sides.report('Finished there.')
  })

  it('gets what was reported before the start when the user writes, and not sooner', async () => {
    const work = held()
    const sides = await pair(work.agent, 'Long work')
    const { child } = await sides.spawn()
    await keepBusy(sides)
    work.finish()
    await vi.waitFor(
      async () =>
        expect((await parent(sides)).childCompletions?.[child.id]).toMatchObject({
          acknowledged: false,
          stopReason: 'completed',
        }),
      { timeout: 20_000 },
    )
    await sides.restartPc(undefined, crash)
    await calm(sides)
    expect(reported(sides, 'Finished there.')).toEqual([])
    await sides.ask()
    await sides.report('Finished there.')
    await sides.pc.engine.quiesce('parent')
    await sides.restartPc()
    await sides.ask()
    await calm(sides)
    expect(reported(sides, 'Finished there.')).toHaveLength(1)
  })
})

it('starts nothing in a parent that the user stopped, also after a restart', async () => {
  const work = held()
  const sides = await pair(work.agent, 'Long work')
  const { child } = await sides.spawn()
  await keepBusy(sides)
  sides.pc.policy = { ...sides.pc.policy, cascadeStop: false }
  await sides.pc.engine.dispatch({ type: 'turn.interrupt', sessionId: 'parent' })
  await sides.pc.engine.quiesce('parent')
  await sides.restartPc()
  work.finish()
  await vi.waitFor(
    async () =>
      expect((await sides.pc.store.load(child.id)).lastTurn?.stopReason).toBe('completed'),
    { timeout: 20_000 },
  )
  await calm(sides)
  expect(reported(sides, 'Finished there.')).toEqual([])
  await sides.ask()
  await sides.report('Finished there.')
})
