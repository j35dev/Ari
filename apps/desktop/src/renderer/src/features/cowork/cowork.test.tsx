import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  COWORK_PROTOCOL,
  type CoworkEvent,
  type CoworkFile,
  type CoworkMessage,
  type CoworkRun,
  type CoworkSnapshot,
  type CoworkTask,
  type CoworkUpdate,
} from '@ari/contracts/cowork'
import { renderSharedMarkdown } from '../transcript/markdown'
import { CoworkSpace, coworkCrumbs } from './CoworkSpace'
import { CoworkTabs } from './CoworkTabs'
import { matchTargets, mentionQuery, mentionTargets, readMentions } from './cowork-mentions'
import {
  coworkState,
  onOpenCoworkSession,
  openCoworkThread,
  resetCoworkStore,
  setCoworkRoute,
} from './cowork-store'

const invoke = vi.hoisted(() => vi.fn())
const stream = vi.hoisted(() => ({ push: (_update: unknown): void => undefined }))
vi.mock('../../lib/rpc', () => ({
  rpc: {
    invoke,
    subscribe: (_name: string, _params: unknown, listener: (payload: unknown) => void) => {
      stream.push = listener
      return () => undefined
    },
  },
}))
// The pickers load provider catalogs; the dialog only needs their value.
vi.mock('../bots/BotBrain', async (original) => ({
  ...(await original<object>()),
  BrainPickers: ({ brain }: { brain: { driverKind: string } }) => <span>{brain.driverKind}</span>,
}))

const member = (id: string, name: string, role: 'owner' | 'member' = 'member') => ({
  id,
  name,
  role,
  color: 0,
  joinedAt: 1,
})
const PEOPLE = [member('jay', 'Jay'), member('maya', 'Maya', 'owner'), member('dev', 'Dev')]

function task(patch: Partial<CoworkTask> = {}): CoworkTask {
  return {
    id: 'task-1',
    projectId: 'web',
    number: 1,
    title: 'Ship the card',
    notes: '',
    status: 'todo',
    assigneeId: null,
    agent: false,
    threadId: null,
    createdBy: 'maya',
    createdAt: 1,
    updatedAt: 1,
    ...patch,
  }
}

function run(patch: Partial<CoworkRun> = {}): CoworkRun {
  return {
    id: 'run-1',
    threadId: 'thread-1',
    messageId: 'm1',
    taskId: null,
    ownerId: 'jay',
    askedBy: 'maya',
    kind: 'agent',
    prompt: 'Please check the toggle',
    status: 'asked',
    agent: null,
    activity: null,
    note: null,
    createdAt: 1,
    updatedAt: 1,
    ...patch,
  }
}

const MESSAGE: CoworkMessage = {
  id: 'm1',
  threadId: 'thread-1',
  author: { kind: 'member', memberId: 'maya' },
  text: 'Please check the toggle',
  at: 1,
}

const SETUP = {
  localProjectId: 'local',
  driverKind: 'claude' as const,
  modelId: null,
  effort: null,
  permissionMode: 'ask' as const,
}

function snapshot(patch: Partial<CoworkSnapshot> = {}): CoworkSnapshot {
  return {
    protocol: COWORK_PROTOCOL,
    team: { id: 'team-1', name: 'Northwind', createdAt: 1 },
    me: 'jay',
    members: PEOPLE,
    projects: [{ id: 'web', name: 'web', key: 'WEB', repo: null, createdBy: 'maya', createdAt: 1 }],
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
    runs: [],
    recap: null,
    presence: [{ memberId: 'jay', threadId: null, typing: false }],
    ...patch,
  }
}

let team: CoworkSnapshot
let messages: CoworkMessage[]
let setup: typeof SETUP | null

function ops(op: string): Record<string, unknown>[] {
  return invoke.mock.calls
    .filter((call) => call[0] === 'cowork.op')
    .map((call) => (call[1] as { body: Record<string, unknown> }).body)
    .filter((body) => body.op === op)
}

function serve(): void {
  invoke.mockImplementation((method: string, params?: { body?: { op: string } }) => {
    const answer = (): unknown => {
      switch (method) {
        case 'cowork.list':
          return [
            {
              teamId: 'team-1',
              teamName: 'Northwind',
              server: 'https://team.example.com',
              memberId: 'jay',
              status: 'online',
              error: null,
            },
          ]
        case 'cowork.snapshot':
          return team
        case 'cowork.links':
          return [{ teamId: 'team-1', threadId: 'thread-1', kind: 'agent', sessionId: 'sess-1' }]
        case 'cowork.agent.options':
          return {
            setup,
            suggested: SETUP,
            projects: [{ id: 'local', name: 'web-app', path: '/code/web' }],
          }
        case 'cowork.agent.save':
          setup = SETUP
          return SETUP
        case 'providers.models':
          return []
        case 'cowork.file.add':
          return { id: 'a' }
        case 'cowork.file.open':
          return { opened: true }
        case 'cowork.op':
          if (params?.body?.op === 'messages.page') return { messages, more: false }
          if (params?.body?.op === 'thread.create')
            return { thread: { ...team.threads[0] }, message: null }
          if (params?.body?.op === 'task.start')
            return { message: MESSAGE, runs: [], task: team.tasks[0] }
          return {}
        default:
          return {}
      }
    }
    return Promise.resolve(answer())
  })
}

function push(event: CoworkEvent): void {
  act(() => stream.push({ kind: 'event', teamId: 'team-1', event } satisfies CoworkUpdate))
}

async function openThread(): Promise<void> {
  render(<CoworkSpace />)
  await screen.findByRole('heading', { name: /Northwind/ })
  act(() => setCoworkRoute({ kind: 'thread', threadId: 'thread-1' }))
  await screen.findByText(messages[0]?.text ?? 'Nothing here yet')
}

beforeEach(() => {
  invoke.mockReset()
  localStorage.clear()
  resetCoworkStore()
  team = snapshot()
  messages = [MESSAGE]
  setup = SETUP
  serve()
})

describe('mentions', () => {
  const read = (text: string, picked?: Map<string, string>) =>
    readMentions(text, PEOPLE, 'jay', picked)

  it('reads people, agents and Aria from the text itself', () => {
    expect(read('@Maya can you look, and @Dev’s agent too. @aria plan it')).toEqual({
      mentions: ['maya'],
      ask: [
        { ownerId: 'dev', kind: 'agent' },
        { ownerId: 'jay', kind: 'lead' },
      ],
    })
    expect(read("@Jay's agent fix it").ask).toEqual([{ ownerId: 'jay', kind: 'agent' }])
  })

  it('leaves addresses, part-names and strangers alone', () => {
    expect(read('mail maya@Maya.com, ask @Mayabelle or @nobody')).toEqual({ mentions: [], ask: [] })
  })

  it('prefers the longest name, and the one picked when two people share it', () => {
    const people = [
      ...PEOPLE,
      member('ana', 'Ana'),
      member('anam', 'Ana Maria'),
      member('a2', 'Ana'),
    ]
    expect(readMentions('@Ana Maria hi', people, 'jay').mentions).toEqual(['anam'])
    expect(
      readMentions('@Ana hi', people, 'jay', new Map([['Ana', 'person:a2']])).mentions,
    ).toEqual(['a2'])
  })

  it('finds the word being typed and what it could be', () => {
    expect(mentionQuery('hey @ma', 7)).toEqual({ start: 4, query: 'ma' })
    expect(mentionQuery('me@ma', 5)).toBeNull()
    expect(matchTargets(mentionTargets(PEOPLE, 'jay'), 'ag').map((target) => target.label)).toEqual(
      ['Your agent', 'Maya’s agent', 'Dev’s agent'],
    )
  })
})

describe('text from other machines', () => {
  it('cannot open a local file, load an image or run anything', () => {
    const html = renderSharedMarkdown(
      [
        '[a](file:///C:/x.html) [b](C:/x.html) [c](#ari-file=C%3A%2Fx.html) `./out/x.html`',
        '![pixel](https://evil.example/p.png) <img src=x onerror=alert(1)> [d](javascript:alert(1))',
        '[ok](https://example.com)',
      ].join('\n\n'),
    )
    const root = document.createElement('div')
    root.innerHTML = html
    expect(root.querySelector('img')).toBeNull()
    expect([...root.querySelectorAll('a[href]')].map((a) => a.getAttribute('href'))).toEqual([
      'https://evil.example/p.png',
      'https://example.com',
    ])
  })
})

describe('a thread with agents', () => {
  it('sends who a message calls on', async () => {
    await openThread()
    const field = screen.getByRole('textbox', { name: 'Message the thread' })
    await userEvent.type(field, '@may')
    await userEvent.click(await screen.findByRole('option', { name: /Maya’s agent/ }))
    expect(field).toHaveValue('@Maya’s agent ')
    await userEvent.type(field, 'try it{Enter}')
    await waitFor(() =>
      expect(ops('message.send')).toEqual([
        {
          op: 'message.send',
          threadId: 'thread-1',
          text: '@Maya’s agent try it',
          ask: [{ ownerId: 'maya', kind: 'agent' }],
        },
      ]),
    )
  })

  it('asks where your agent works before the first message that needs it', async () => {
    setup = null
    await openThread()
    const field = screen.getByRole('textbox', { name: 'Message the thread' })
    await userEvent.type(field, '@Jay’s agent go{Enter}')
    const dialog = await screen.findByRole('dialog', { name: 'Your agent for web' })
    expect(ops('message.send')).toEqual([])
    await userEvent.click(await within(dialog).findByRole('button', { name: 'Use this agent' }))
    await waitFor(() => expect(ops('message.send')).toHaveLength(1))
  })

  it('keeps the message when that dialog is closed', async () => {
    setup = null
    await openThread()
    const field = screen.getByRole('textbox', { name: 'Message the thread' })
    await userEvent.type(field, '@Jay’s agent go{Enter}')
    await userEvent.click(await screen.findByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(field).toHaveValue('@Jay’s agent go')
    expect(ops('message.send')).toEqual([])
  })

  it('shows a teammate’s request with where it would run, and allows that exact text', async () => {
    team = snapshot({ runs: [run()] })
    await openThread()
    const card = screen.getByRole('group', { name: 'Agent request' })
    expect(card).toHaveTextContent('Maya is asking your agent to do this')
    await waitFor(() => expect(card).toHaveTextContent(/in web-app · asks first/))
    await userEvent.click(within(card).getByRole('button', { name: 'Run it' }))
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith('cowork.run.answer', {
        teamId: 'team-1',
        runId: 'run-1',
        allow: true,
        prompt: 'Please check the toggle',
        files: [],
      }),
    )
  })

  it('shows the request itself when it is not the message above it', async () => {
    team = snapshot({ runs: [run({ prompt: 'Delete the repository' })] })
    await openThread()
    expect(screen.getByRole('group', { name: 'Agent request' })).toHaveTextContent(
      'Delete the repository',
    )
  })

  const shared = (id: string, name: string): CoworkFile => ({
    id,
    name,
    size: 2048,
    sha256: id.repeat(64).slice(0, 64),
    image: null,
  })

  it('uploads what is attached and sends it, with or without words', async () => {
    await openThread()
    const input = screen.getByTestId('cowork-file-input')
    await userEvent.upload(input, [
      new File(['# Brief'], 'brief.md', { type: 'text/markdown' }),
      new File([], 'nothing.txt'),
    ])
    expect(screen.getByRole('alert')).toHaveTextContent('nothing.txt is empty')
    await userEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() =>
      expect(ops('message.send')).toEqual([
        { op: 'message.send', threadId: 'thread-1', text: '', files: ['a'] },
      ]),
    )
    expect(invoke).toHaveBeenCalledWith('cowork.file.add', {
      teamId: 'team-1',
      name: 'brief.md',
      dataBase64: btoa('# Brief'),
    })
    expect(screen.queryByRole('list', { name: 'Attached files' })).toBeNull()
  })

  it('shows a message’s files and allows a request with exactly those', async () => {
    const files = [shared('a', 'brief.md'), shared('b', 'prices.csv')]
    team = snapshot({ runs: [run()] })
    messages = [{ ...MESSAGE, files }]
    await openThread()
    const group = screen.getByRole('group', { name: 'Files' })
    expect(group).toHaveTextContent('brief.mdDocument · MD · 2.0 KB')
    await userEvent.click(within(group).getByRole('button', { name: 'Open prices.csv' }))
    expect(invoke).toHaveBeenCalledWith('cowork.file.open', {
      teamId: 'team-1',
      file: files[1],
      reveal: false,
    })
    const card = screen.getByRole('group', { name: 'Agent request' })
    expect(card).toHaveTextContent('Gets the 2 files above')
    await userEvent.click(within(card).getByRole('button', { name: 'Run it' }))
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith(
        'cowork.run.answer',
        expect.objectContaining({ runId: 'run-1', allow: true, files }),
      ),
    )
  })

  it('lets nobody answer for someone else’s agent, but lets the asker cancel', async () => {
    team = snapshot({ runs: [run({ ownerId: 'maya', askedBy: 'jay' })] })
    await openThread()
    expect(screen.queryByRole('button', { name: 'Run it' })).toBeNull()
    expect(screen.getAllByText('is waiting for Maya to allow it').length).toBeGreaterThan(0)
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(ops('run.stop')).toEqual([{ op: 'run.stop', runId: 'run-1' }]))
  })

  it('follows a run live and opens its session, keeping the thread a tab away', async () => {
    const opened = vi.fn()
    onOpenCoworkSession(opened)
    await openThread()
    push({
      kind: 'run',
      run: run({ status: 'running', activity: 'Editing files', agent: { name: 'Claude' } }),
    })
    expect(screen.getAllByText('editing files').length).toBeGreaterThan(0)
    await userEvent.click(screen.getByRole('button', { name: 'Open session' }))
    expect(opened).toHaveBeenCalledWith('sess-1')
    expect(coworkState().tabs).toEqual([{ teamId: 'team-1', threadId: 'thread-1' }])
  })

  it('puts Aria’s plan on the board once, and shows who did', async () => {
    const plan = {
      tasks: [{ title: 'Write docs', assigneeId: 'maya', agent: true }],
      addedBy: null,
    }
    messages = [
      { ...MESSAGE, author: { kind: 'agent', memberId: 'jay', agent: { name: 'Aria' } }, plan },
    ]
    await openThread()
    await userEvent.click(screen.getByRole('button', { name: 'Add to board' }))
    expect(ops('plan.add')).toEqual([{ op: 'plan.add', messageId: 'm1' }])
    push({
      kind: 'message',
      message: { ...(messages[0] as CoworkMessage), plan: { ...plan, addedBy: 'maya' } },
    })
    expect(await screen.findByText('Maya added this to the board')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Add to board' })).toBeNull()
  })
})

describe('the board', () => {
  async function openBoard(): Promise<void> {
    render(<CoworkSpace />)
    await screen.findByRole('heading', { name: /Northwind/ })
    act(() => setCoworkRoute({ kind: 'board', projectId: null }))
  }

  it('sorts tasks into columns and adds one where asked', async () => {
    team = snapshot({
      tasks: [task(), task({ id: 't2', number: 2, title: 'Docs', status: 'review' })],
    })
    await openBoard()
    expect(
      within(screen.getByRole('region', { name: 'To do' })).getByText('Ship the card'),
    ).toBeInTheDocument()
    expect(
      within(screen.getByRole('region', { name: 'Review' })).getByText('Docs'),
    ).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'New task in In progress' }))
    await userEvent.type(screen.getByRole('textbox', { name: 'New task' }), 'Tests{Enter}')
    expect(ops('task.create')).toEqual([
      { op: 'task.create', projectId: 'web', title: 'Tests', status: 'in_progress' },
    ])
    expect(coworkCrumbs(coworkState())).toEqual(['Northwind', 'Board'])
  })

  it('shows only yours when asked', async () => {
    team = snapshot({
      tasks: [task(), task({ id: 't2', number: 2, title: 'Mine', assigneeId: 'jay' })],
    })
    await openBoard()
    await userEvent.click(screen.getByRole('button', { name: 'Mine' }))
    expect(screen.queryByText('Ship the card')).toBeNull()
    expect(screen.getByText('WEB-2')).toBeInTheDocument()
  })

  it('asks the assigned agent from a task, then shows its thread', async () => {
    team = snapshot({ tasks: [task({ assigneeId: 'maya', agent: true })] })
    await openBoard()
    await userEvent.click(screen.getByText('Ship the card'))
    await userEvent.click(await screen.findByRole('button', { name: 'Ask Maya’s agent' }))
    await waitFor(() =>
      expect(coworkState().route).toEqual({ kind: 'thread', threadId: 'thread-1' }),
    )
    expect(ops('task.start')).toEqual([{ op: 'task.start', taskId: 'task-1', ownerId: 'maya' }])
  })

  it('saves a title when the field is left, and deletes only after asking', async () => {
    team = snapshot({ tasks: [task()] })
    await openBoard()
    await userEvent.click(screen.getByText('Ship the card'))
    const title = await screen.findByRole('textbox', { name: 'Title' })
    await userEvent.clear(title)
    await userEvent.type(title, 'Ship it{Enter}')
    expect(ops('task.update')).toEqual([{ op: 'task.update', taskId: 'task-1', title: 'Ship it' }])
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }))
    expect(ops('task.remove')).toEqual([])
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(ops('task.remove')).toHaveLength(1))
  })
})

describe('team home', () => {
  it('lists what only you can answer, and Aria’s recap', async () => {
    team = snapshot({
      runs: [run()],
      tasks: [task({ assigneeId: 'jay' })],
      recap: { text: 'Pricing **shipped**.', by: 'maya', at: Date.now() },
    })
    render(<CoworkSpace />)
    const needs = await screen.findByRole('region', { name: 'Needs you' })
    expect(needs).toHaveTextContent('Maya is asking your agent')
    expect(needs).toHaveTextContent('Ship the card')
    expect(screen.getByText('shipped')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('cowork.recap', { teamId: 'team-1' }))
  })

  it('starts a thread that calls on an agent straight away', async () => {
    render(<CoworkSpace />)
    const field = await screen.findByRole('textbox', { name: 'Start a team thread' })
    await userEvent.type(field, 'Look at this @Maya{Enter}')
    await waitFor(() =>
      expect(ops('message.send')).toEqual([
        {
          op: 'message.send',
          threadId: 'thread-1',
          text: 'Look at this @Maya',
          mentions: ['maya'],
        },
      ]),
    )
    expect(coworkState().route).toEqual({ kind: 'thread', threadId: 'thread-1' })
  })
})

describe('threads as tabs', () => {
  it('opens beside the sessions and closes without touching the thread', async () => {
    localStorage.setItem(
      'ari.cowork.tabs',
      JSON.stringify([{ teamId: 'team-1', threadId: 'thread-1' }]),
    )
    resetCoworkStore()
    render(<CoworkTabs shown={false} />)
    await userEvent.click(await screen.findByRole('button', { name: 'Pricing card' }))
    expect(coworkState()).toMatchObject({
      onStage: true,
      route: { kind: 'thread', threadId: 'thread-1' },
    })
    act(() => openCoworkThread('team-1', 'thread-1', true))
    await userEvent.click(screen.getByRole('button', { name: 'Close Pricing card' }))
    expect(coworkState()).toMatchObject({ onStage: false, tabs: [] })
    expect(ops('thread.archive')).toEqual([])
  })
})
