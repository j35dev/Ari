import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { BOT_HUES, type TeamMessage, type TeamThread } from '@ari/contracts/bots'
import { botsState, openBotsPanel, resetBotsStore, toggleBotsPanel } from '../bots-store'
import { teamFixture, viewFixture } from '../test-fixtures'
import { nameList, TeamChat } from './TeamChat'
import { mentionDraft } from './TeamComposer'

const { invoke, useBotSession } = vi.hoisted(() => ({ invoke: vi.fn(), useBotSession: vi.fn() }))
vi.mock('../../../lib/rpc', () => ({ rpc: { invoke } }))
vi.mock('../chat/use-bot-session', () => ({ useBotSession }))
// Dictation and the canvas wash need a real browser; neither is what this covers.
vi.mock('../../composer/SpeechButton', () => ({ SpeechButton: () => null }))
vi.mock('../BotWash', () => ({ BotWash: () => null }))

const scout = viewFixture({ line: 'Fix pushed, checks green' })
const forge = viewFixture(
  {
    status: 'working',
    line: 'Running the release dry run',
    working: [{ sessionId: 'sess_dry', projectId: 'proj_ari', title: 'Release dry run' }],
  },
  { id: 'bot_forge01', name: 'Forge', look: { shape: 'hex', style: 'flat', colour: 1 } },
)
const quill = viewFixture(
  {},
  { id: 'bot_quill01', name: 'Quill', look: { shape: 'cloud', style: 'flat', colour: 2 } },
)
const team = teamFixture().team
const launch = {
  ...team,
  botIds: [scout.bot.id, forge.bot.id, quill.bot.id],
  leadBotId: forge.bot.id,
}

let n = 0
function message(from: TeamMessage['from'], text: string, mentions: string[] = []): TeamMessage {
  n++
  return { id: `msg${String(n).padStart(3, '0')}`, teamId: team.id, at: n, from, text, mentions }
}

const history = (): TeamMessage[] => [
  message({ kind: 'user' }, 'We ship on Thursday. @Forge what is open?', [forge.bot.id]),
  message({ kind: 'bot', botId: forge.bot.id }, 'Two things are open.'),
  message(
    { kind: 'bot', botId: forge.bot.id },
    '@Scout can you take the fix? `@Quill` stays put.',
    [scout.bot.id],
  ),
  message({ kind: 'system', botId: forge.bot.id }, 'Forge asked Scout'),
  message({ kind: 'bot', botId: scout.bot.id }, 'Fixed and pushed.'),
]

let thread: TeamThread
/** Answers the chat's reads from `thread`; `overrides` answers or rejects the rest. */
function serve(overrides: Record<string, (params: unknown) => unknown> = {}): void {
  invoke.mockImplementation((method: string, params: unknown) => {
    const override = overrides[method]
    if (override) {
      try {
        return Promise.resolve(override(params))
      } catch (error) {
        return Promise.reject(error instanceof Error ? error : new Error(String(error)))
      }
    }
    if (method === 'bots.list') return Promise.resolve([scout, forge, quill])
    if (method === 'bots.teams.list') return Promise.resolve([teamFixture({ team: thread.team })])
    if (method === 'bots.teams.thread') return Promise.resolve(thread)
    if (method === 'bots.teams.seen') return Promise.resolve({ seen: true })
    return Promise.resolve(undefined)
  })
}

const calls = (method: string): unknown[] =>
  invoke.mock.calls.filter((call) => call[0] === method).map((call) => call[1] as unknown)

beforeEach(() => {
  invoke.mockReset()
  useBotSession.mockReset()
  localStorage.removeItem('ari.bot-panel.open')
  resetBotsStore()
  n = 0
  thread = { team: launch, messages: history(), workingBotIds: [], waitingThreads: [] }
})

describe('TeamChat', () => {
  it('says which messages Aria posted for the user', async () => {
    thread.messages = [
      message({ kind: 'user' }, 'Mine'),
      message({ kind: 'user', via: 'aria' }, 'Sent by Aria'),
    ]
    serve()
    render(<TeamChat teamId={team.id} />)
    const sent = await screen.findByText('Sent by Aria')
    const note = screen.getByText('Aria asked the team')
    expect(note.compareDocumentPosition(sent)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    expect(screen.getAllByText('Aria asked the team')).toHaveLength(1)
  })

  it('lets the user answer requests from the waiting team session', async () => {
    const sessionId = 'sess_team_forge'
    thread.waitingThreads = [{ botId: forge.bot.id, sessionId }]
    const respondApproval = vi.fn()
    const answer = vi.fn()
    useBotSession.mockReturnValue({
      approvals: [{ approvalId: 'approval-1', toolName: 'Write', summaryJson: '{}', options: [] }],
      question: { inputId: 'input-1', prompt: 'Which branch?', choicesJson: null },
      respondApproval,
      answer,
      error: null,
    })
    serve()
    render(<TeamChat teamId={team.id} />)

    const requests = within(await screen.findByRole('region', { name: 'Requests from Forge' }))
    expect(useBotSession).toHaveBeenCalledWith(sessionId)
    const root = document.querySelector('[data-approval-id] [data-ari-shield]')?.shadowRoot
    const approval = within(root as unknown as HTMLElement)
    await userEvent.click(approval.getByRole('button', { name: /^Allow$/ }))
    expect(respondApproval).toHaveBeenCalledWith('approval-1', { decision: 'allow' })
    await userEvent.type(requests.getByRole('textbox', { name: 'Answer' }), 'main{Enter}')
    expect(answer).toHaveBeenCalledWith('main')
  })

  it('shows the team, its members and every message under its sender', async () => {
    thread.workingBotIds = [forge.bot.id]
    serve()
    const { container } = render(<TeamChat teamId={team.id} />)
    expect(await screen.findByRole('heading', { name: 'launch' })).toBeInTheDocument()
    expect(screen.getByText('Scout, Forge and Quill')).toBeInTheDocument()
    await screen.findByText('Fixed and pushed.')

    const kinds = [...container.querySelectorAll('[data-from]')].map(
      (element) =>
        `${element.getAttribute('data-from') ?? ''}:${element.getAttribute('data-bot') ?? ''}`,
    )
    expect(kinds).toEqual([
      'me:',
      `bot:${forge.bot.id}`,
      `bot:${forge.bot.id}`,
      'system:',
      `bot:${scout.bot.id}`,
    ])
    // Each of Forge's two messages keeps its own face and name.
    const forgeRows = [...container.querySelectorAll(`[data-bot="${forge.bot.id}"]`)]
    expect(forgeRows).toHaveLength(2)
    for (const row of forgeRows) {
      expect(row.querySelectorAll('[data-message]')).toHaveLength(1)
      expect(within(row as HTMLElement).getByText('Forge')).toHaveClass('bot-name-ink')
      expect(row.querySelector('svg.bot-face')).not.toBeNull()
      expect(row.querySelector('time')).toHaveAttribute('datetime')
    }
    expect(screen.getByText('Forge asked Scout')).toBeInTheDocument()

    expect(screen.getByRole('status')).toHaveTextContent('Forge is working')
    expect(container.querySelectorAll('[data-typing]')).toHaveLength(1)
    await waitFor(() => expect(calls('bots.teams.seen')).toContainEqual({ teamId: team.id }))
  })

  it('colours each mention with the named bot’s hue, in the user’s text and in markdown', async () => {
    serve()
    const { container } = render(<TeamChat teamId={team.id} />)
    await screen.findByText('Fixed and pushed.')
    const mine = container.querySelector('[data-from="me"] [data-mention]') as HTMLElement
    expect(mine).toHaveTextContent('@Forge')
    expect(mine.style.getPropertyValue('--bot-h')).toBe(String(BOT_HUES[1]))
    await waitFor(() =>
      expect(
        container.querySelector(`[data-from="bot"] [data-mention="${scout.bot.id}"]`),
      ).not.toBeNull(),
    )
    const theirs = container.querySelector('[data-from="bot"] [data-mention]') as HTMLElement
    expect(theirs).toHaveTextContent('@Scout')
    expect(theirs.style.getPropertyValue('--bot-h')).toBe(String(BOT_HUES[0]))
    // A name inside code is left as written, and Quill was not mentioned.
    expect(container.querySelectorAll('[data-from="bot"] [data-mention]')).toHaveLength(1)
  })

  it('picks a member after @, sends the message and shows the thread that comes back', async () => {
    const sent: TeamThread = {
      team: launch,
      messages: [...thread.messages, message({ kind: 'user' }, '@Scout ship it', [scout.bot.id])],
      workingBotIds: [scout.bot.id],
      waitingThreads: [],
    }
    // The server's thread moves on with each call, as the next poll reads it back.
    serve({
      'bots.teams.send': () => (thread = sent),
      'bots.teams.stop': () => (thread = { ...sent, workingBotIds: [] }),
    })
    render(<TeamChat teamId={team.id} />)
    const input = await screen.findByRole('textbox', { name: 'Message launch' })
    await userEvent.click(screen.getByRole('button', { name: 'Mention a bot' }))
    expect(input).toHaveValue('@')
    await userEvent.type(input, 'sc')
    const options = within(screen.getByRole('listbox', { name: 'Mention a bot' })).getAllByRole(
      'option',
    )
    expect(options.map((option) => option.textContent)).toEqual(['ScoutReviews pull requests'])
    await userEvent.keyboard('{Enter}')
    expect(input).toHaveValue('@Scout ')
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    await userEvent.type(input, 'ship it{Enter}')
    await waitFor(() =>
      expect(calls('bots.teams.send')).toEqual([{ teamId: team.id, text: '@Scout ship it' }]),
    )
    expect(input).toHaveValue('')
    expect(await screen.findByRole('status')).toHaveTextContent('Scout is working')

    // While bots answer, the empty composer offers Stop.
    await userEvent.click(screen.getByRole('button', { name: 'Stop' }))
    await waitFor(() => expect(screen.queryByRole('status')).not.toBeInTheDocument())
    expect(calls('bots.teams.stop')).toEqual([{ teamId: team.id }])
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
  })

  it('stages a pasted image and sends it with a dropped document in a file-only message', async () => {
    const image = new File(['abc'], 'screenshot.png', { type: 'image/png' })
    Object.defineProperty(image, 'arrayBuffer', {
      value: async () => new Uint8Array([97, 98, 99]).buffer,
    })
    const file = new File(['pdf'], 'release plan.pdf', { type: 'application/pdf' })
    const document = { name: file.name, path: 'D:\\Work\\release plan.pdf' }
    Object.defineProperty(file, 'path', { value: document.path })
    const attachments = [{ id: 'att_team', name: image.name, mimeType: image.type, size: 3 }]
    const documents = [document]
    URL.createObjectURL = vi.fn(() => 'blob:team-preview')
    URL.revokeObjectURL = vi.fn()
    serve({
      'attachments.stage': () => ({ attachments }),
      'bots.teams.send': () => {
        thread = {
          ...thread,
          messages: [
            ...thread.messages,
            { ...message({ kind: 'user' }, ''), attachments, documents },
          ],
        }
        return thread
      },
    })

    const { container } = render(<TeamChat teamId={team.id} />)
    const input = await screen.findByRole('textbox', { name: 'Message launch' })
    fireEvent.paste(input, { clipboardData: { files: [image] } })
    fireEvent.drop(screen.getByRole('button', { name: 'Attach files' }), {
      dataTransfer: { types: ['Files'], files: [file] },
    })
    expect(screen.getByAltText(image.name)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Remove ' + file.name })).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => {
      expect(calls('attachments.stage')).toEqual([
        {
          files: [{ name: image.name, mimeType: image.type, dataBase64: 'YWJj' }],
        },
      ])
      expect(calls('bots.teams.send')).toEqual([
        { teamId: team.id, text: '', attachments, documents },
      ])
      const last = [...container.querySelectorAll('[data-from="me"]')].at(-1)
      expect(last).toHaveTextContent(image.name)
      expect(last).toHaveTextContent(file.name)
    })
  })

  it('keeps the draft and says why when a message is refused', async () => {
    serve({
      'bots.teams.send': () => {
        throw new Error('That team no longer exists.')
      },
    })
    render(<TeamChat teamId={team.id} />)
    const input = await screen.findByRole('textbox', { name: /Message launch/ })
    await userEvent.type(input, 'hello{Enter}')
    expect(await screen.findByText('That team no longer exists.')).toBeInTheDocument()
    expect(input).toHaveValue('hello')
  })

  it('says so when the thread cannot be read', async () => {
    serve({
      'bots.teams.thread': () => {
        throw new Error('Teams are unavailable.')
      },
    })
    render(<TeamChat teamId={team.id} />)
    expect(await screen.findByText('Teams are unavailable.')).toBeInTheDocument()
  })

  it('lists the members with what each is doing, and opens a bot’s chat from its row', async () => {
    thread.workingBotIds = [scout.bot.id]
    serve()
    render(<TeamChat teamId={team.id} />)
    const panel = await screen.findByRole('tabpanel', { name: 'Team' })
    await within(panel).findByText('Quill')
    expect(
      within(panel)
        .getAllByRole('button')
        .map((row) => row.textContent),
    ).toEqual([
      'ScoutAnswering here',
      'ForgeLeadRunning the release dry run',
      'QuillReviews pull requests',
    ])
    await userEvent.click(within(panel).getByRole('button', { name: /Quill/ }))
    expect(botsState().route).toEqual({ kind: 'chat', botId: quill.bot.id })
  })

  it('closes its panel, and stays closed after a restart until it is opened again', async () => {
    serve()
    const first = render(<TeamChat teamId={team.id} />)
    await userEvent.click(await screen.findByRole('button', { name: 'Close details' }))
    expect(screen.queryByRole('complementary')).toBeNull()
    expect(screen.queryByRole('separator', { name: 'Resize panel' })).toBeNull()
    first.unmount()

    resetBotsStore()
    const second = render(<TeamChat teamId={team.id} />)
    await screen.findByRole('region', { name: team.name })
    expect(screen.queryByRole('complementary')).toBeNull()
    // A shared file brings the panel up without changing what the user chose.
    act(() => openBotsPanel())
    expect(screen.getByRole('complementary')).toBeInTheDocument()
    second.unmount()
    resetBotsStore()
    expect(botsState().panelOpen).toBe(false)
    toggleBotsPanel()
    resetBotsStore()
    expect(botsState().panelOpen).toBe(true)
  })

  it('lists the sessions members are running under Work', async () => {
    serve()
    const onOpenSession = vi.fn()
    render(
      <TeamChat
        teamId={team.id}
        projectNameOf={(id) => (id === 'proj_ari' ? 'Ari' : null)}
        onOpenSession={onOpenSession}
      />,
    )
    const tab = await screen.findByRole('tab', { name: /Work/ })
    await waitFor(() => expect(tab).toHaveTextContent('Work1'))
    await userEvent.click(tab)
    const row = within(screen.getByRole('tabpanel', { name: 'Work' })).getByRole('button')
    expect(row).toHaveTextContent('Release dry runForgeAri')
    await userEvent.click(row)
    expect(onOpenSession).toHaveBeenCalledWith('sess_dry')
  })

  it('renames the team and deletes it from the menu', async () => {
    serve({
      'bots.teams.update': () => teamFixture({ team: launch }),
      'bots.teams.delete': () => ({ deleted: true }),
    })
    render(<TeamChat teamId={team.id} />)
    await userEvent.click(await screen.findByRole('button', { name: 'Team options' }))
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      'Rename',
      'Manage members',
      'Set lead',
      'Delete team',
    ])
    await userEvent.click(screen.getByRole('menuitem', { name: 'Rename' }))
    const name = screen.getByRole('textbox', { name: 'Name' })
    expect(name).toHaveValue('launch')
    await userEvent.clear(name)
    await userEvent.type(name, 'release')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(calls('bots.teams.update')).toEqual([{ teamId: team.id, patch: { name: 'release' } }]),
    )
    await waitFor(() =>
      expect(screen.queryByRole('textbox', { name: 'Name' })).not.toBeInTheDocument(),
    )

    await userEvent.click(screen.getByRole('button', { name: 'Team options' }))
    await userEvent.click(screen.getByRole('menuitem', { name: 'Delete team' }))
    await userEvent.click(screen.getByRole('button', { name: 'Delete team' }))
    await waitFor(() => expect(calls('bots.teams.delete')).toEqual([{ teamId: team.id }]))
    expect(botsState().route).toEqual({ kind: 'home' })
  })
})

it('opens a long team chat with its newest messages', async () => {
  const waiting: Element[] = []
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe(element: Element): void {
        waiting.push(element)
      }
      unobserve(): void {}
      disconnect(): void {}
    },
  )
  try {
    const long = 'word '.repeat(200)
    thread = {
      ...thread,
      messages: Array.from({ length: 80 }, (_, index) =>
        message({ kind: 'bot', botId: forge.bot.id }, `Reply ${String(index)} ${long}`),
      ),
    }
    serve()
    render(<TeamChat teamId={team.id} />)
    expect(await screen.findByText(/^Reply 79 /)).toBeInTheDocument()
    expect(screen.queryByText(/^Reply 0 /)).not.toBeInTheDocument()
    expect(waiting.length).toBeGreaterThan(40)
  } finally {
    vi.unstubAllGlobals()
  }
})

describe('team chat helpers', () => {
  it('finds the @word at the caret', () => {
    expect(mentionDraft('ask @sc', 7)).toEqual({ start: 4, query: 'sc' })
    expect(mentionDraft('@', 1)).toEqual({ start: 0, query: '' })
    expect(mentionDraft('me@scout', 8)).toBeNull()
    expect(mentionDraft('@Scout done', 11)).toBeNull()
  })

  it('writes member names as a sentence list', () => {
    expect(nameList(['Scout'])).toBe('Scout')
    expect(nameList(['Scout', 'Forge'])).toBe('Scout and Forge')
    expect(nameList(['Scout', 'Forge', 'Quill'])).toBe('Scout, Forge and Quill')
  })
})
