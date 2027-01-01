import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AgentEvent } from '@ari/contracts/agent-event'
import type { Command } from '@ari/contracts/commands'
import { SessionStore } from '@ari/engine/session-store'
import {
  UNKNOWN_PROVIDER_CAPABILITIES,
  type AdapterSession,
  type SessionAttachment,
  type SteerOutcome,
} from '@ari/providers/driver'
import { DriverRegistry } from '@ari/providers/registry'
import { Engine } from './engine'

/**
 * What happens to a message a person sends while the agent works, for every
 * answer an adapter can give and every moment the turn can end.
 */

const ID = 'chat'
type Steer = (id: string, text: string) => SteerOutcome | Promise<SteerOutcome>

/** One turn of a fake agent, held open until the test feeds it. */
class Turn {
  readonly events: AgentEvent[] = []
  readonly steered: string[] = []
  readonly images: (SessionAttachment[] | undefined)[] = []
  readonly withdrawn: string[] = []
  interrupted = false
  #wake: (() => void) | null = null
  constructor(
    readonly prompt: string,
    readonly steer: Steer,
    readonly giveBack: boolean,
  ) {}
  emit(...events: AgentEvent[]): void {
    this.events.push(...events)
    this.#wake?.()
  }
  done(stopReason: 'completed' | 'interrupted' = 'completed'): void {
    this.emit({ type: 'done', stopReason })
  }
  async *stream(): AsyncGenerator<AgentEvent> {
    for (;;) {
      const event = this.events.shift()
      if (event === undefined) {
        await new Promise<void>((resolve) => (this.#wake = resolve))
        continue
      }
      yield event
      if (event.type === 'done' || event.type === 'error') return
    }
  }
}

let dir: string
let store: SessionStore
let engine: Engine
let turns: Turn[]
/** How the agent answers a message; a test may swap it between messages. */
let steer: Steer
let steering: 'live' | false
let giveBack: boolean
let over: boolean
/** Holds an adapter's creation, for messages sent while a turn starts. */
let opening: Promise<void>

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ari-live-'))
  store = new SessionStore({ storage: 'jsonl', rootDir: dir })
  turns = []
  steer = () => 'pending'
  steering = 'live'
  giveBack = true
  over = false
  opening = Promise.resolve()
  engine = makeEngine()
  await store.append(ID, {
    type: 'session.created',
    session: {
      id: ID,
      projectId: 'project',
      title: 'Chat',
      driverKind: 'claude',
      modelId: null,
      permissionMode: 'ask',
      status: 'idle',
      createdAt: 1,
      updatedAt: 1,
    },
  })
})
afterEach(async () => {
  over = true
  for (const turn of turns) turn.done()
  await engine.quiesce(ID)
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

function makeEngine(): Engine {
  const mine = turns
  const registry = new DriverRegistry()
  registry.register({
    kind: 'claude',
    create: async (session: AdapterSession) => {
      await opening
      const turn = new Turn(session.prompt, (id, text) => steer(id, text), giveBack)
      // The test is over: whatever its engine still starts ends at once.
      if (mine !== turns || over) turn.done()
      else turns.push(turn)
      return {
        capabilities: () => ({
          ...UNKNOWN_PROVIDER_CAPABILITIES,
          steering,
          liveResponses: 'approvals-and-input',
        }),
        start: () => turn.stream(),
        interrupt: () => {
          turn.interrupted = true
          turn.done('interrupted')
        },
        respondApproval: () => undefined,
        dispose: async () => undefined,
        steer: (text, attachments, id = '') => {
          turn.steered.push(text)
          turn.images.push([...(attachments ?? [])])
          return turn.steer(id, text)
        },
        withdraw: async (id) => {
          turn.withdrawn.push(id)
          return turn.giveBack
        },
      }
    },
  })
  return new Engine({
    store,
    registry,
    publish: () => undefined,
    git: { captureCheckpoint: async () => ({ ok: true, value: null }) },
    resolveAttachmentPath: async (id) => `/staged/${id}.png`,
  })
}

const send = (text: string, extra: Partial<Extract<Command, { type: 'message.enqueue' }>> = {}) =>
  engine.dispatch({
    type: 'message.enqueue',
    live: true,
    sessionId: ID,
    text,
    attachments: [],
    ...extra,
  })
const stop = () => engine.dispatch({ type: 'turn.interrupt', sessionId: ID, keepWorkers: true })
const model = () => store.load(ID)
const said = async (): Promise<string[]> =>
  (await model()).messages.map(
    (message) =>
      `${message.role}: ${message.parts.map((part) => (part.type === 'text' ? part.text : part.type)).join('')}`,
  )
/** What has not reached the agent, as `text delivery`. */
const pending = async (): Promise<string[]> => {
  const { queuedMessages, unsentMessages = [] } = await model()
  return [...unsentMessages, ...queuedMessages].map(
    ({ text, delivery }) => `${text} ${delivery ?? 'queued'}`,
  )
}
const idOf = async (text: string): Promise<string> => {
  const { queuedMessages, unsentMessages = [] } = await model()
  return [...queuedMessages, ...unsentMessages].find((entry) => entry.text === text)!.id!
}
const idle = async (): Promise<boolean> => (await model()).activeTurnId === null

/** A running turn that has begun to answer. */
async function running(prompt = 'start'): Promise<Turn> {
  await send(prompt)
  await expect.poll(() => turns.length).toBe(1)
  turns[0]!.emit({ type: 'text-delta', text: 'Working.' })
  await expect.poll(said).toEqual([`user: ${prompt}`, 'assistant: Working.'])
  return turns[0]!
}

describe('an agent that takes messages while it works', () => {
  it('gets one at once, and the chat shows it where the agent read it', async () => {
    const turn = await running()
    await send('check the parser')
    await expect.poll(() => turn.steered).toEqual(['check the parser'])
    // Accepted is not read: it still says so.
    expect(await pending()).toEqual(['check the parser sending'])
    const id = await idOf('check the parser')
    turn.emit(
      { type: 'text-delta', text: ' Still on the first.' },
      { type: 'message-read', messageId: id },
      { type: 'text-delta', text: 'Parser now.' },
    )
    turn.done()
    await expect.poll(idle).toBe(true)
    expect(await said()).toEqual([
      'user: start',
      'assistant: Working. Still on the first.',
      'user: check the parser',
      'assistant: Parser now.',
    ])
    expect(await pending()).toEqual([])
    expect(turns).toHaveLength(1)
    expect((await model()).messages[2]?.id).toBe(id)
  })

  it('gets a quick burst in the order it was sent, without waiting for each to be read', async () => {
    const turn = await running()
    // The first answer is slow; the later ones must not overtake it.
    steer = async (_id, text): Promise<SteerOutcome> => {
      if (text === 'one') await new Promise((resolve) => setTimeout(resolve, 40))
      return 'pending'
    }
    await Promise.all([send('one'), send('two'), send('three')])
    await expect.poll(() => turn.steered).toEqual(['one', 'two', 'three'])
    for (const text of ['one', 'two', 'three'])
      turn.emit({ type: 'message-read', messageId: await idOf(text) })
    turn.done()
    await expect.poll(idle).toBe(true)
    expect((await said()).filter((line) => line.startsWith('user'))).toEqual([
      'user: start',
      'user: one',
      'user: two',
      'user: three',
    ])
    expect(turns).toHaveLength(1)
  })

  it('gets the images too', async () => {
    const turn = await running()
    await send('', { attachments: [{ id: 'a', name: 'a.png', mimeType: 'image/png', size: 3 }] })
    await expect
      .poll(() => turn.images)
      .toEqual([[{ id: 'a', name: 'a.png', mimeType: 'image/png', path: '/staged/a.png' }]])
  })

  it('gets one sent while its turn was still starting', async () => {
    let open!: () => void
    opening = new Promise((resolve) => (open = resolve))
    await send('start')
    await send('one more thing')
    expect(await pending()).toEqual(['one more thing sending'])
    open()
    await expect.poll(() => turns[0]?.steered).toEqual(['one more thing'])
    expect(turns).toHaveLength(1)
  })

  it('is offered a message again when it was not ready before its first output', async () => {
    steer = () => false
    await send('start')
    await expect.poll(() => turns.length).toBe(1)
    await send('early')
    await expect.poll(() => turns[0]!.steered).toEqual(['early'])
    steer = () => 'pending'
    turns[0]!.emit({ type: 'text-delta', text: 'Ready.' })
    await expect.poll(() => turns[0]!.steered).toEqual(['early', 'early'])
    expect(await pending()).toEqual(['early sending'])
  })

  it('never has an approval answered by a message', async () => {
    const turn = await running()
    turn.emit({
      type: 'approval-requested',
      approvalId: 'ap',
      toolName: 'Bash',
      summaryJson: '{}',
      options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }],
    })
    await expect.poll(async () => (await model()).pendingApprovals.length).toBe(1)
    await send('yes, and also run the tests')
    await expect.poll(() => turn.steered.length).toBe(1)
    expect((await model()).pendingApprovals.map(({ approvalId }) => approvalId)).toEqual(['ap'])
    expect(await pending()).toEqual(['yes, and also run the tests sending'])
  })
})

describe('a message the turn does not take', () => {
  it('runs once, as the next turn, with a provider that cannot be steered', async () => {
    steering = false
    const turn = await running()
    await send('next')
    await send('and then')
    await expect.poll(pending).toEqual(['next waiting', 'and then waiting'])
    expect(turn.steered).toEqual([])
    expect(turn.interrupted).toBe(false)
    turn.done()
    await expect.poll(() => turns.map(({ prompt }) => prompt)).toEqual(['start', 'next'])
    expect(await pending()).toEqual(['and then waiting'])
    turns[1]!.done()
    await expect.poll(() => turns.length).toBe(3)
    expect(turns[2]!.prompt).toBe('and then')
    expect(await pending()).toEqual([])
  })

  it('holds back later ones, so none overtakes another', async () => {
    const turn = await running()
    steer = (_id, text) => (text === 'refused' ? false : 'pending')
    await send('refused')
    await expect.poll(pending).toEqual(['refused waiting'])
    await send('later')
    await expect.poll(pending).toEqual(['refused waiting', 'later waiting'])
    expect(turn.steered).toEqual(['refused'])
  })

  it('runs once when it arrives as the turn ends', async () => {
    const turn = await running()
    // The adapter accepted it, then the turn ended with it still unread.
    await send('just in time')
    await expect.poll(() => turn.steered.length).toBe(1)
    turn.emit({
      type: 'message-dropped',
      messageId: await idOf('just in time'),
      outcome: 'unsent',
    })
    turn.done()
    // The journal syncs to disk several times in between, which can take over a second.
    await expect.poll(() => turns.length, { timeout: 10_000 }).toBe(2)
    expect(turns[1]!.prompt).toBe('just in time')
    turns[1]!.done()
    await expect.poll(idle).toBe(true)
    expect((await said()).filter((line) => line === 'user: just in time')).toHaveLength(1)
    expect(await pending()).toEqual([])
  })

  it('runs once when the turn ends while the adapter is still answering', async () => {
    const turn = await running()
    let answer!: (outcome: SteerOutcome) => void
    steer = () => new Promise((resolve) => (answer = resolve))
    await send('racing')
    await expect.poll(() => turn.steered.length).toBe(1)
    turn.done()
    await expect.poll(idle).toBe(true)
    // Undecided: starting it now could run it twice.
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(turns).toHaveLength(1)
    answer(false)
    await expect.poll(() => turns.length).toBe(2)
    expect(turns[1]!.prompt).toBe('racing')
  })

  it('keeps a slash command for a turn of its own', async () => {
    const turn = await running()
    turn.emit({
      type: 'commands',
      commands: [
        {
          name: 'compact',
          description: '',
          argumentHint: null,
          source: 'builtin',
          run: 'prompt-text',
        },
      ],
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    await send('/compact')
    await expect.poll(pending).toEqual(['/compact waiting'])
    expect(turn.steered).toEqual([])
  })
})

describe('when nobody can say whether it arrived', () => {
  it('says so and does not send it again', async () => {
    const turn = await running()
    steer = () => Promise.reject(new Error('reply lost'))
    await send('maybe')
    await expect.poll(pending).toEqual(['maybe uncertain'])
    turn.done()
    await expect.poll(idle).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(turns).toHaveLength(1)
    expect(await pending()).toEqual(['maybe uncertain'])
  })

  it('settles the doubt when the agent shows the message after all', async () => {
    const turn = await running()
    steer = () => Promise.reject(new Error('reply lost'))
    await send('maybe')
    await expect.poll(pending).toEqual(['maybe uncertain'])
    turn.emit({ type: 'message-read', messageId: await idOf('maybe') })
    await expect.poll(pending).toEqual([])
    expect(await said()).toContain('user: maybe')
  })

  it('says so when the stream ends without a word about it', async () => {
    const turn = await running()
    await send('lost')
    await expect.poll(() => turn.steered.length).toBe(1)
    turn.emit({ type: 'error', message: 'The agent crashed.', rawJson: null })
    await expect.poll(pending).toEqual(['lost uncertain'])
    expect(turns).toHaveLength(1)
  })

  it('sends it again only when asked, under a name of its own', async () => {
    const turn = await running()
    steer = () => Promise.reject(new Error('reply lost'))
    await send('maybe')
    await expect.poll(pending).toEqual(['maybe uncertain'])
    const first = await idOf('maybe')
    steer = () => 'pending'
    await engine.dispatch({
      type: 'message.steer',
      sessionId: ID,
      messageId: first,
      text: 'maybe',
      attachments: [],
    })
    await expect.poll(pending).toEqual(['maybe sending'])
    await expect.poll(() => turn.steered).toEqual(['maybe', 'maybe'])
    expect(await idOf('maybe')).not.toBe(first)
  })
})

describe('Stop', () => {
  it('keeps an unread message and does not start it', async () => {
    const turn = await running()
    await send('unread')
    await expect.poll(() => turn.steered.length).toBe(1)
    const id = await idOf('unread')
    turn.emit({ type: 'message-dropped', messageId: id, outcome: 'unsent' })
    await stop()
    await expect.poll(pending).toEqual(['unread stopped'])
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(turns).toHaveLength(1)

    // It is still the person's to send.
    await engine.dispatch({
      type: 'message.steer',
      sessionId: ID,
      messageId: id,
      text: 'unread',
      attachments: [],
    })
    await expect.poll(() => turns.length).toBe(2)
    expect(turns[1]!.prompt).toBe('unread')
    expect(await pending()).toEqual([])
  })

  it.each(['taken by', 'on its way to'])(
    'keeps one that was %s the agent, though a new message follows at once',
    async (where) => {
      const turn = await running()
      let answer: ((outcome: SteerOutcome) => void) | undefined
      if (where === 'on its way to')
        steer = () => new Promise((resolve) => (answer = resolve))
      await send('unread')
      await expect.poll(() => turn.steered.length).toBe(1)
      const id = await idOf('unread')
      steer = () => 'pending'
      // An agent winds down for a while after Stop, and reports the message then.
      const end = turn.done.bind(turn)
      turn.done = () => undefined
      await stop()
      await send('instead')
      if (answer) answer(false)
      else turn.emit({ type: 'message-dropped', messageId: id, outcome: 'unsent' })
      end('interrupted')
      await expect.poll(() => turns.length).toBe(2)
      turns[1]!.emit({ type: 'text-delta', text: 'Sure.' })
      await expect.poll(pending).toEqual(['unread stopped'])
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(turns[1]!.prompt).toBe('instead')
      expect(turns[1]!.steered).toEqual([])
      expect(await pending()).toEqual(['unread stopped'])
    },
  )

  it('keeps one that was waiting for the turn to end', async () => {
    steering = false
    await running()
    await send('waiting')
    await expect.poll(pending).toEqual(['waiting waiting'])
    await stop()
    await expect.poll(pending).toEqual(['waiting stopped'])
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(turns).toHaveLength(1)
  })

  it('is not held up by an adapter that never answers', async () => {
    const turn = await running()
    steer = () => new Promise(() => undefined)
    await send('stuck')
    await expect.poll(() => turn.steered.length).toBe(1)
    expect(await stop()).toEqual({ accepted: true })
    expect(turn.interrupted).toBe(true)
  })

  it('leaves work Ari queued as it was', async () => {
    await running()
    await engine.dispatch(
      { type: 'message.enqueue', sessionId: ID, text: 'assignment', attachments: [] },
      { kind: 'session', sessionId: 'lead' },
    )
    await stop()
    await expect.poll(idle).toBe(true)
    expect(await pending()).toEqual(['assignment queued'])
  })
})

it('keeps what was unsent when a turn fails', async () => {
  steering = false
  const turn = await running()
  await send('after that')
  await expect.poll(pending).toEqual(['after that waiting'])
  turn.emit({ type: 'error', message: 'Out of credit.', rawJson: null })
  await expect.poll(pending).toEqual(['after that stopped'])
  expect(turns).toHaveLength(1)
})

describe('taking a message back', () => {
  const remove = async (text: string) =>
    engine.dispatch({
      type: 'message.dequeue',
      sessionId: ID,
      messageId: await idOf(text),
      text,
      attachments: [],
    })

  it('works while the agent has not read it', async () => {
    const turn = await running()
    await send('never mind')
    await expect.poll(() => turn.steered.length).toBe(1)
    expect(await remove('never mind')).toEqual({ accepted: true })
    expect(turn.withdrawn).toHaveLength(1)
    expect(await pending()).toEqual([])
    turn.done()
    await expect.poll(idle).toBe(true)
    expect(turns).toHaveLength(1)
  })

  it('is refused once the agent has it', async () => {
    giveBack = false
    const turn = await running()
    await send('too late')
    await expect.poll(() => turn.steered.length).toBe(1)
    expect(await remove('too late')).toEqual({
      accepted: false,
      reason: 'The agent already has this message.',
    })
    expect(await pending()).toEqual(['too late sending'])
  })
})

describe('after Ari restarts', () => {
  it('says what may have arrived, keeps what did not, and starts neither', async () => {
    await running()
    await send('handed over')
    await expect.poll(() => turns[0]!.steered.length).toBe(1)
    await store.append(ID, {
      type: 'message.enqueued',
      id: 'msg_waiting',
      delivery: 'waiting',
      text: 'waiting its turn',
      attachments: [],
    })
    // The process dies here; the next one reads the same journal.
    store = new SessionStore({ storage: 'jsonl', rootDir: dir })
    engine = makeEngine()
    await engine.recoverInterruptedTurns()
    expect(await pending()).toEqual(['handed over uncertain', 'waiting its turn stopped'])
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(turns).toHaveLength(1)
  })

  it('still runs what an older Ari had queued, after the next finished turn', async () => {
    await store.append(ID, { type: 'message.enqueued', text: 'from before', attachments: [] })
    const turn = await running('hello')
    turn.done()
    await expect.poll(() => turns.length).toBe(2)
    expect(turns[1]!.prompt).toBe('from before')
    expect(await pending()).toEqual([])
  })
})

it('gives an older client’s queue-then-steer the same single delivery', async () => {
  const turn = await running()
  await send('once')
  // An older bot chat sent this right after, naming only the words.
  expect(
    await engine.dispatch({
      type: 'message.steer',
      sessionId: ID,
      text: 'once',
      attachments: [],
    }),
  ).toEqual({ accepted: true })
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(turn.steered).toEqual(['once'])
  expect(await pending()).toEqual(['once sending'])
})
