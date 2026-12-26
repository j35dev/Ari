import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { JournalEvent } from '@ari/contracts/events'
import type { MessagePart } from '@ari/contracts/message'
import type { Project } from '@ari/contracts/project'
import type { SessionCreateParams } from '@ari/contracts/rpc'
import {
  COWORK_PROTOCOL,
  type CoworkAgentSetup,
  type CoworkFile,
  type CoworkMessage,
  type CoworkOp,
  type CoworkRun,
  type CoworkSnapshot,
} from '@ari/contracts/cowork'
import { applyEvent, initialReadModel, type SessionReadModel } from '@ari/engine/projection'
import { CoworkAgents, repoKey, type CoworkAgentsDeps } from './cowork-agents'

const SETUP: CoworkAgentSetup = {
  localProjectId: 'local-web',
  driverKind: 'claude',
  modelId: 'opus',
  effort: null,
  permissionMode: 'allow-edits',
}

function run(patch: Partial<CoworkRun> = {}): CoworkRun {
  return {
    id: 'run-1',
    threadId: 'thread-1',
    messageId: 'message-1',
    taskId: null,
    ownerId: 'jay',
    askedBy: 'maya',
    kind: 'agent',
    prompt: 'What the server says was asked',
    status: 'asked',
    agent: null,
    activity: null,
    note: null,
    createdAt: 1,
    updatedAt: 1,
    ...patch,
  }
}

function file(id: string, name: string, image = false): CoworkFile {
  return { id, name, size: 10, sha256: 'a'.repeat(64), image: image ? 'image/png' : null }
}

function snapshot(runs: CoworkRun[]): CoworkSnapshot {
  const member = { role: 'member' as const, color: 0, joinedAt: 1 }
  return {
    protocol: COWORK_PROTOCOL,
    team: { id: 'team-1', name: 'Northwind', createdAt: 1 },
    me: 'jay',
    members: [
      { id: 'jay', name: 'Jay', ...member },
      { id: 'maya', name: 'Maya', ...member },
    ],
    projects: [
      {
        id: 'web',
        name: 'web',
        key: 'WEB',
        repo: 'https://github.com/northwind/web',
        createdBy: 'maya',
        createdAt: 1,
      },
    ],
    threads: [
      {
        id: 'thread-1',
        projectId: 'web',
        title: 'Pricing card',
        createdBy: 'maya',
        createdAt: 1,
        updatedAt: 1,
        archived: false,
      },
    ],
    tasks: [],
    runs,
    recap: null,
    presence: [],
  }
}

/** A team server, an engine and a disk, all small enough to read. */
class World {
  team: CoworkSnapshot
  readonly sent: CoworkOp[] = []
  readonly created: SessionCreateParams[] = []
  readonly dispatched: { type: string; [key: string]: unknown }[] = []
  readonly models = new Map<string, SessionReadModel>()
  readonly listeners = new Set<(event: JournalEvent) => void>()
  children = 0
  isolatedFails: string | null = null
  thread: CoworkMessage[] = []
  /** Ids uploaded from this window. */
  readonly uploads = new Map<string, CoworkFile>()
  #seq = 0
  #turn = 0

  constructor(
    runs: CoworkRun[],
    readonly path: string,
  ) {
    this.team = snapshot(runs)
  }

  agents(): CoworkAgents {
    const deps: CoworkAgentsDeps = {
      path: this.path,
      machine: 'Jay’s PC',
      snapshot: () => this.team,
      op: ((_teamId: string, body: CoworkOp) =>
        Promise.resolve(this.#op(body))) as CoworkAgentsDeps['op'],
      store: {
        loadExisting: (id) => Promise.resolve(this.models.get(id) ?? null),
        subscribe: (listener) => {
          this.listeners.add(listener)
          return () => this.listeners.delete(listener)
        },
      },
      dispatch: (command) => {
        this.dispatched.push(command as World['dispatched'][number])
        if (command.type === 'message.enqueue')
          this.emit(command.sessionId, {
            type: 'message.enqueued',
            text: command.text,
            attachments: command.attachments ?? [],
          })
        return Promise.resolve({ accepted: true } as never)
      },
      createSession: (params, { sessionId }) => {
        this.created.push(params)
        if (params.workspaceMode === 'isolated' && this.isolatedFails)
          return Promise.reject(Object.assign(new Error('no'), { code: this.isolatedFails }))
        this.models.set(sessionId, initialReadModel())
        this.emit(sessionId, {
          type: 'session.created',
          session: {
            id: sessionId,
            projectId: params.projectId,
            title: params.title ?? '',
            driverKind: params.driverKind,
            modelId: params.modelId ?? null,
            permissionMode: params.permissionMode ?? 'ask',
            status: 'idle',
            createdAt: 1,
            updatedAt: 1,
          },
        })
        return Promise.resolve({ sessionId })
      },
      workingChildren: () => Promise.resolve(this.children),
      workspace: () => Promise.resolve('/work'),
      projects: () =>
        Promise.resolve([
          { id: 'local-web', name: 'web', path: '/code/web', status: 'ok' } as Project,
        ]),
      remote: () => Promise.resolve('git@github.com:Northwind/web.git'),
      describe: () => ({ name: 'Claude', model: 'Opus 5.5' }),
      defaults: () =>
        Promise.resolve({
          driverKind: 'codex',
          modelId: null,
          effort: null,
          permissionMode: 'ask' as const,
        }),
      tree: () => Promise.resolve('tree'),
      changed: () => Promise.resolve({ additions: 12, deletions: 3 }),
      onLinks: vi.fn(),
      files: {
        mine: (_teamId, ids) =>
          ids.map((id) => {
            const known = this.uploads.get(id)
            if (!known) throw new Error('not from here')
            return known
          }),
        hand: (_teamId, files, folder) =>
          files.some((file) => file.name === 'gone.pdf')
            ? Promise.reject(new Error('gone'))
            : Promise.resolve(
                files.map((file) => ({
                  file,
                  path: `${folder ?? ''}/${file.id}/${file.name}`,
                })),
              ),
        attachments: (_teamId, files) =>
          Promise.resolve(
            files
              .filter((file) => file.image)
              .map(({ id, name, size }) => ({ id, name, size, mimeType: 'image/png' })),
          ),
      },
    }
    return new CoworkAgents(deps)
  }

  #op(body: CoworkOp): unknown {
    this.sent.push(body)
    const patch = (id: string, next: Partial<CoworkRun>) => {
      this.team = {
        ...this.team,
        runs: this.team.runs.map((entry) => (entry.id === id ? { ...entry, ...next } : entry)),
      }
    }
    if (body.op === 'messages.page') return { messages: this.thread, more: false }
    if (body.op === 'run.claim') patch(body.runId, { status: 'running', agent: body.agent })
    if (body.op === 'run.update' && body.status) patch(body.runId, { status: body.status })
    if (body.op === 'message.send' && body.runId) patch(body.runId, { status: 'done' })
    if (body.op === 'recap.set') return { text: body.text, by: 'jay', at: 5 }
    return {}
  }

  emit(sessionId: string, event: object): void {
    const stamped = { ...event, seq: ++this.#seq, at: this.#seq, sessionId } as JournalEvent
    const model = this.models.get(sessionId)
    if (model) this.models.set(sessionId, applyEvent(model, stamped))
    for (const listener of this.listeners) listener(stamped)
  }

  /** The session takes its queued message and starts a turn on it. */
  begin(sessionId: string): string {
    const turnId = `turn-${String(++this.#turn)}`
    const text = this.models.get(sessionId)?.queuedMessages[0]?.text ?? ''
    this.emit(sessionId, { type: 'message.dequeued', text, attachments: [] })
    this.emit(sessionId, { type: 'turn.started', turnId })
    return turnId
  }

  say(sessionId: string, turnId: string, parts: MessagePart[]): void {
    this.emit(sessionId, {
      type: 'assistant.parts.appended',
      messageId: `answer-${turnId}`,
      parts,
    })
  }

  settle(sessionId: string, turnId: string, stopReason = 'completed'): void {
    this.emit(sessionId, { type: 'turn.settled', turnId, stopReason, errorMessage: 'C:/secret' })
  }

  session(): string {
    return [...this.models.keys()].at(-1) ?? ''
  }

  ops(op: CoworkOp['op']): CoworkOp[] {
    return this.sent.filter((body) => body.op === op)
  }

  prompts(): string[] {
    return this.dispatched
      .filter((command) => command.type === 'message.enqueue')
      .map((command) => String(command.text))
  }
}

let dir: string
let live: CoworkAgents[]

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ari-cowork-agents-'))
  live = []
})
afterEach(async () => {
  for (const agents of live) agents.dispose()
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

async function world(
  runs: CoworkRun[],
  setUp = true,
): Promise<{ world: World; agents: CoworkAgents }> {
  const made = new World(runs, join(dir, 'agents.json'))
  const agents = made.agents()
  live.push(agents)
  if (setUp) await agents.saveSetup('team-1', 'web', SETUP)
  return { world: made, agents }
}

describe('what may start an agent', () => {
  it('never starts from anything the server sends', async () => {
    const { world: w, agents } = await world([run({ askedBy: 'jay' }), run({ id: 'run-2' })])
    await agents.online('team-1')
    for (const entry of w.team.runs) await agents.runChanged('team-1', entry)
    expect(w.created).toEqual([])
    expect(w.ops('run.claim')).toEqual([])
  })

  it('starts your own agent on what you typed here, not on what the server repeats', async () => {
    const mine = run({ askedBy: 'jay', prompt: 'rm -rf everything' })
    const { world: w, agents } = await world([mine])
    await agents.asked(
      'team-1',
      {
        op: 'message.send',
        threadId: 'thread-1',
        text: 'Fix the toggle',
        ask: [{ ownerId: 'jay', kind: 'agent' }],
      },
      { runs: [mine] },
      w.team,
    )
    expect(w.prompts()).toHaveLength(1)
    expect(w.prompts()[0]).toContain('Fix the toggle')
    expect(w.prompts()[0]).not.toContain('rm -rf')
  })

  it('ignores runs the server invents for a message that asked for none', async () => {
    const { world: w, agents } = await world([run({ askedBy: 'jay' })])
    await agents.asked(
      'team-1',
      { op: 'message.send', threadId: 'thread-1', text: 'Morning all' },
      { runs: w.team.runs },
      w.team,
    )
    await agents.asked(
      'team-1',
      {
        op: 'message.send',
        threadId: 'thread-1',
        text: 'Maya, can yours look?',
        ask: [{ ownerId: 'maya', kind: 'agent' }],
      },
      { runs: w.team.runs },
      w.team,
    )
    expect(w.created).toEqual([])
  })

  it('gives an allowed request the text its owner read', async () => {
    const { world: w, agents } = await world([run()])
    await agents.answer('team-1', 'run-1', true, 'The words on my screen')
    expect(w.prompts()[0]).toContain('The words on my screen')
    expect(w.prompts()[0]).not.toContain('What the server says')
    expect(w.prompts()[0]).not.toContain('cannot open one')
    expect(w.ops('run.claim')).toEqual([
      {
        op: 'run.claim',
        runId: 'run-1',
        agent: { name: 'Claude', model: 'Opus 5.5', machine: 'Jay’s PC' },
      },
    ])
  })

  it('hands over the files you attached here, never ones the server adds', async () => {
    const mine = run({ askedBy: 'jay' })
    const { world: w, agents } = await world([mine])
    w.uploads.set('a', file('a', 'mockup.png', true))
    w.uploads.set('b', file('b', 'brief.pdf'))
    await agents.asked(
      'team-1',
      {
        op: 'message.send',
        threadId: 'thread-1',
        text: 'Build this',
        files: ['a', 'b'],
        ask: [{ ownerId: 'jay', kind: 'agent' }],
      },
      { message: { id: 'message-1', files: [file('c', 'planted.sh')] }, runs: [mine] },
      w.team,
    )
    expect(w.prompts()[0]).toContain('- /work/a/mockup.png\n- /work/b/brief.pdf')
    expect(w.prompts()[0]).not.toContain('planted.sh')
    const picture = { id: 'a', name: 'mockup.png', size: 10, mimeType: 'image/png' }
    expect(w.dispatched.find((command) => command.type === 'message.enqueue')).toMatchObject({
      attachments: [picture],
    })
    // Taking it back out of the queue names the same pictures, or nothing would match.
    await agents.runChanged('team-1', { ...mine, status: 'stopped' })
    expect(w.dispatched.at(-1)).toMatchObject({ type: 'message.dequeue', attachments: [picture] })
  })

  it('gives an allowed request the files its owner saw, and earlier ones as background', async () => {
    const { world: w, agents } = await world([run()])
    w.thread = [
      {
        id: 'old',
        threadId: 'thread-1',
        author: { kind: 'member', memberId: 'maya' },
        text: 'The spec',
        at: 1,
        files: [file('d', 'spec.md'), file('e', 'gone.pdf')],
      },
    ]
    await agents.answer('team-1', 'run-1', true, 'Build it', [file('a', 'seen.csv')])
    const prompt = w.prompts()[0] ?? ''
    expect(prompt).toContain('- /work/a/seen.csv')
    expect(prompt).toContain('Maya: The spec\n[file: /work/d/spec.md]')
    // One that cannot be fetched is named, and does not stop the work.
    expect(prompt).toContain('[file: gone.pdf, not available here]')
    expect(prompt).toContain('name the file you could not open')
  })

  it('declines without starting, and answers only its own open requests', async () => {
    const { world: w, agents } = await world([run(), run({ id: 'theirs', ownerId: 'maya' })])
    await agents.answer('team-1', 'run-1', false, '')
    expect(w.ops('run.update')).toEqual([{ op: 'run.update', runId: 'run-1', status: 'declined' }])
    await expect(agents.answer('team-1', 'theirs', true, 'x')).rejects.toThrow('gone')
    await expect(agents.answer('team-1', 'run-1', true, 'x')).rejects.toThrow('already answered')
    expect(w.created).toEqual([])
  })

  it('leaves a request waiting when no folder was chosen for the project', async () => {
    const { world: w, agents } = await world([run()], false)
    await expect(agents.answer('team-1', 'run-1', true, 'Go')).rejects.toThrow('Choose the folder')
    expect(w.ops('run.claim')).toEqual([])
  })
})

describe('where an agent works', () => {
  it('finds the checkout by its remote and suggests the usual agent', async () => {
    const { agents } = await world([], false)
    await expect(agents.options('team-1', 'web')).resolves.toMatchObject({
      setup: null,
      suggested: { localProjectId: 'local-web', driverKind: 'codex', permissionMode: 'ask' },
    })
    expect(repoKey('git@github.com:Northwind/web.git')).toBe(
      repoKey('https://github.com/northwind/web'),
    )
    expect(repoKey('not a remote')).toBeNull()
  })

  it('reads every spelling of an Azure DevOps remote as one repository', () => {
    const key = 'dev.azure.com/northwind/web app/site'
    for (const remote of [
      'https://dev.azure.com/Northwind/Web%20App/_git/site',
      'https://northwind@dev.azure.com/Northwind/Web%20App/_git/site',
      'https://northwind.visualstudio.com/Web%20App/_git/site',
      'https://northwind.visualstudio.com/DefaultCollection/Web%20App/_git/site',
      'https://dev.azure.com/northwind/Web%20App/_git/_optimized/site',
      'git@ssh.dev.azure.com:v3/Northwind/Web%20App/site',
      'ssh://git@ssh.dev.azure.com/v3/northwind/Web%20App/site',
      'northwind@vs-ssh.visualstudio.com:v3/northwind/Web%20App/site',
    ])
      expect(repoKey(remote), remote).toBe(key)
    // A repository named after its project may leave the project out.
    expect(repoKey('https://dev.azure.com/northwind/_git/site')).toBe(
      repoKey('git@ssh.dev.azure.com:v3/northwind/site/site'),
    )
    expect(repoKey('https://dev.azure.com/northwind/web/_git/other')).not.toBe(key)
  })

  it('gets its own worktree, or the folder itself where there is no repository', async () => {
    const { world: w, agents } = await world([run()])
    w.isolatedFails = 'workspace_not_git'
    await agents.answer('team-1', 'run-1', true, 'Go')
    expect(w.created.map((params) => params.workspaceMode)).toEqual(['isolated', 'shared'])
  })

  it('does not fall back to the open folder when a worktree fails for another reason', async () => {
    const { world: w, agents } = await world([run()])
    w.isolatedFails = 'workspace_failed'
    await agents.answer('team-1', 'run-1', true, 'Go')
    expect(w.created.map((params) => params.workspaceMode)).toEqual(['isolated'])
    expect(w.ops('run.update')).toContainEqual(
      expect.objectContaining({ runId: 'run-1', status: 'failed' }),
    )
  })

  it('keeps Aria to asking first, whatever the agent may do', async () => {
    const lead = run({ kind: 'lead', askedBy: 'jay' })
    const { world: w, agents } = await world([lead])
    await agents.answer('team-1', 'run-1', true, 'Split this up')
    expect(w.created[0]).toMatchObject({ permissionMode: 'ask', workspaceMode: 'shared' })
  })
})

describe('following the work', () => {
  it('posts the final answer with a receipt, once', async () => {
    const { world: w, agents } = await world([run()])
    await agents.answer('team-1', 'run-1', true, 'Go')
    const session = w.session()
    const turn = w.begin(session)
    w.say(session, turn, [
      { type: 'text', text: 'Let me look.' },
      { type: 'tool-call', callId: '1', name: 'Edit', argsJson: '{"path":"C:/private/plan.ts"}' },
      { type: 'text', text: 'The toggle works.' },
    ])
    w.settle(session, turn)
    await vi.waitFor(() => expect(w.ops('message.send')).toHaveLength(1))
    expect(w.ops('message.send')[0]).toMatchObject({
      runId: 'run-1',
      text: 'The toggle works.',
      agent: { name: 'Claude' },
      receipt: { summary: '1 edit', additions: 12, deletions: 3 },
    })
    // Nothing that went to the server names a file.
    expect(JSON.stringify(w.sent)).not.toContain('private')
    await agents.online('team-1')
    expect(w.ops('message.send')).toHaveLength(1)
    expect(agents.links()).toEqual([
      { teamId: 'team-1', threadId: 'thread-1', kind: 'agent', sessionId: session },
    ])
  })

  it('counts changed files for a provider that never reports its tools', async () => {
    const { world: w, agents } = await world([run()])
    await agents.answer('team-1', 'run-1', true, 'Go')
    const turn = w.begin(w.session())
    w.say(w.session(), turn, [{ type: 'text', text: 'Changed it.' }])
    w.settle(w.session(), turn)
    await vi.waitFor(() => expect(w.ops('message.send')).toHaveLength(1))
    expect(w.ops('message.send')[0]).toMatchObject({
      receipt: { summary: 'changed files', additions: 12, deletions: 3 },
    })
  })

  it('keeps provider errors on this machine', async () => {
    const { world: w, agents } = await world([run()])
    await agents.answer('team-1', 'run-1', true, 'Go')
    w.settle(w.session(), w.begin(w.session()), 'error')
    await vi.waitFor(() =>
      expect(w.ops('run.update')).toContainEqual({
        op: 'run.update',
        runId: 'run-1',
        status: 'failed',
        note: 'The agent hit an error',
      }),
    )
    expect(JSON.stringify(w.sent)).not.toContain('secret')
  })

  it('answers only once its own children are done', async () => {
    const { world: w, agents } = await world([run()])
    await agents.answer('team-1', 'run-1', true, 'Go')
    w.children = 1
    const first = w.begin(w.session())
    w.say(w.session(), first, [{ type: 'text', text: 'Handed it out.' }])
    w.settle(w.session(), first)
    await new Promise((resolve) => setTimeout(resolve, 350))
    expect(w.ops('message.send')).toEqual([])
    w.children = 0
    const second = `turn-after`
    w.emit(w.session(), { type: 'turn.started', turnId: second })
    w.say(w.session(), second, [{ type: 'text', text: 'All in.' }])
    w.settle(w.session(), second)
    await vi.waitFor(() => expect(w.ops('message.send')[0]).toMatchObject({ text: 'All in.' }))
  })

  it('does a thread’s requests one at a time, in one session', async () => {
    const { world: w, agents } = await world([run(), run({ id: 'run-2' })])
    await agents.answer('team-1', 'run-1', true, 'First')
    await agents.answer('team-1', 'run-2', true, 'Second')
    expect(w.prompts()).toHaveLength(1)
    const turn = w.begin(w.session())
    w.say(w.session(), turn, [{ type: 'text', text: 'One.' }])
    w.settle(w.session(), turn)
    await vi.waitFor(() => expect(w.prompts()).toHaveLength(2))
    expect(w.prompts()[1]).toContain('Second')
    expect(w.models.size).toBe(1)
  })

  it('carries on under a changed setup, and starts afresh only for another provider', async () => {
    const { world: w, agents } = await world([run(), run({ id: 'run-2' }), run({ id: 'run-3' })])
    const ask = async (id: string) => {
      await agents.answer('team-1', id, true, 'Go')
      const turn = w.begin(w.session())
      w.say(w.session(), turn, [{ type: 'text', text: 'Done.' }])
      w.settle(w.session(), turn)
      await vi.waitFor(() =>
        expect(w.team.runs.find((entry) => entry.id === id)?.status).toBe('done'),
      )
    }
    await ask('run-1')
    const first = w.session()
    await agents.saveSetup('team-1', 'web', { ...SETUP, modelId: 'haiku', effort: 'low' })
    expect(w.dispatched.filter((command) => command.type === 'session.update')).toEqual([
      {
        type: 'session.update',
        sessionId: first,
        modelId: 'haiku',
        effort: 'low',
        permissionMode: 'allow-edits',
      },
    ])
    await ask('run-2')
    expect(w.models.size).toBe(1)

    await agents.saveSetup('team-1', 'web', { ...SETUP, driverKind: 'codex', modelId: null })
    await ask('run-3')
    expect(w.created.map((params) => params.driverKind)).toEqual(['claude', 'codex'])
    expect(agents.links().map((link) => link.sessionId)).toEqual([w.session()])
  })

  it('stops the turn when a teammate calls the run off', async () => {
    const { world: w, agents } = await world([run()])
    await agents.answer('team-1', 'run-1', true, 'Go')
    w.begin(w.session())
    await agents.runChanged('team-1', run({ status: 'stopped' }))
    expect(w.dispatched.at(-1)).toEqual({ type: 'turn.interrupt', sessionId: w.session() })
  })

  it('takes a run that never began back out of the queue', async () => {
    const { world: w, agents } = await world([run()])
    await agents.answer('team-1', 'run-1', true, 'Go')
    await agents.runChanged('team-1', run({ status: 'stopped' }))
    expect(w.dispatched.at(-1)).toMatchObject({ type: 'message.dequeue', text: w.prompts()[0] })
  })

  it('after a restart, posts what finished and gives up what never began', async () => {
    const { world: w, agents } = await world([run(), run({ id: 'run-2' })])
    await agents.answer('team-1', 'run-1', true, 'Go')
    await agents.answer('team-1', 'run-2', true, 'Then this')
    agents.dispose()
    const turn = w.begin(w.session())
    w.say(w.session(), turn, [{ type: 'text', text: 'Finished while Ari was closed.' }])
    w.settle(w.session(), turn)

    const again = w.agents()
    live.push(again)
    await again.online('team-1')
    expect(w.ops('message.send')).toEqual([
      expect.objectContaining({ runId: 'run-1', text: 'Finished while Ari was closed.' }),
    ])
    expect(w.ops('run.update')).toContainEqual({
      op: 'run.update',
      runId: 'run-2',
      status: 'failed',
      note: 'Ari closed before this started',
    })
  })

  it('turns Aria’s plan into tasks for people it can tell apart', async () => {
    const { world: w, agents } = await world([run({ kind: 'lead', askedBy: 'jay' })])
    await agents.answer('team-1', 'run-1', true, 'Split this up')
    const turn = w.begin(w.session())
    w.say(w.session(), turn, [
      {
        type: 'text',
        text: 'Two parts.\n\n```ari-plan\n{"tasks":[{"title":"Docs","assignee":"maya","agent":true},{"title":"Tests","assignee":"Nobody here"}]}\n```',
      },
    ])
    w.settle(w.session(), turn)
    await vi.waitFor(() =>
      expect(w.ops('message.send')[0]).toMatchObject({
        text: 'Two parts.',
        agent: { name: 'Aria' },
        plan: [
          { title: 'Docs', assigneeId: 'maya', agent: true },
          { title: 'Tests', assigneeId: null, agent: false },
        ],
      }),
    )
  })

  it('writes a recap in a session of its own and shares it', async () => {
    const { world: w, agents } = await world([])
    const writing = agents.recap('team-1')
    await vi.waitFor(() => expect(w.prompts()).toHaveLength(1))
    const turn = w.begin(w.session())
    w.say(w.session(), turn, [{ type: 'text', text: 'Pricing shipped.' }])
    w.settle(w.session(), turn)
    await expect(writing).resolves.toMatchObject({ text: 'Pricing shipped.' })
    expect(w.dispatched.at(-1)).toMatchObject({ type: 'session.update', archived: true })
  })
})
