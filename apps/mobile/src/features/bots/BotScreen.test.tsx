// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RemoteBot, RemoteBotDetails, RemoteModelCatalog } from '@ari/contracts/remote'
import { parseCard } from '@ari/contracts/bot-cards'
import { BotCard, useBotCards } from './BotCard'
import type { BotMode } from './BotScreen'
import { BotScreen } from './BotScreen'
import { BotsScreen } from './BotsScreen'

const app = vi.hoisted(() => ({
  connection: 'connected',
  wake: 0,
  origin: 'https://phone.test',
  projects: [],
  sessions: [],
  bots: [] as RemoteBot[],
  catalog: ((): RemoteModelCatalog | null => null)(),
  refresh: vi.fn(async () => {}),
  session: {
    usable: true,
    supports: vi.fn((_op: string) => true),
    query: vi.fn<(op: string, params?: unknown) => Promise<unknown>>(),
    send: vi.fn<(command: Record<string, unknown>) => Promise<unknown>>(),
  },
}))
vi.mock('../../lib/app-state', () => ({ useApp: () => app }))
/** Stands in for the chat: names the session, the bot, and whether cards reach it. */
function FakeChat({ sessionId, bot }: { sessionId: string; bot?: BotMode }) {
  const cards = useBotCards()
  return (
    <div>
      <p>{`chat ${sessionId} as ${bot?.bot.name ?? 'a session'}`}</p>
      <button type="button" onClick={() => cards?.set('dabc', { status: 'done' })}>
        finish card
      </button>
      <button
        type="button"
        onClick={() => void bot?.send({ op: 'bots.memory.add', text: 'Likes short posts' })}
      >
        remember
      </button>
    </div>
  )
}
vi.mock('../session/SessionScreen', () => ({ SessionScreen: FakeChat }))

const scout: RemoteBot = {
  id: 'bot_scout00',
  name: 'Scout',
  role: 'Finds news',
  look: { shape: 'round', style: 'flat', colour: 0 },
  driverKind: 'claude',
  modelId: 'sonnet',
  effort: null,
  permissionMode: 'full',
  sessionId: 'chat-scout',
  status: 'idle',
  line: 'Three things changed overnight.',
  lineAt: 1,
  unread: true,
  nextRunAt: null,
  routineCount: 0,
  working: 0,
}
const details: RemoteBotDetails = {
  bot: scout,
  instructions: '',
  routines: [],
  facts: [],
  runs: [],
  cards: [],
}

beforeEach(() => {
  app.bots = [scout]
  app.connection = 'connected'
  app.session.supports.mockImplementation(() => true)
  app.session.query.mockResolvedValue(details)
  app.session.send.mockResolvedValue({ ok: true, result: {} })
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('a bot on the phone', () => {
  it('opens its chat as the bot and marks what it said as seen', async () => {
    render(<BotScreen botId="bot_scout00" onBack={vi.fn()} onOpenSession={vi.fn()} />)
    expect(await screen.findByText('chat chat-scout as Scout')).toBeTruthy()
    expect(app.session.query).toHaveBeenCalledWith('bots.get', { botId: 'bot_scout00' })
    await waitFor(() =>
      expect(app.session.send).toHaveBeenCalledWith({ op: 'bots.seen', botId: 'bot_scout00' }),
    )
  })

  it('saves card changes and panel edits against this bot', async () => {
    render(<BotScreen botId="bot_scout00" onBack={vi.fn()} onOpenSession={vi.fn()} />)
    fireEvent.click(await screen.findByRole('button', { name: 'finish card' }))
    expect(app.session.send).toHaveBeenCalledWith({
      op: 'bots.cards.set',
      botId: 'bot_scout00',
      id: 'dabc',
      status: 'done',
    })
    fireEvent.click(screen.getByRole('button', { name: 'remember' }))
    await waitFor(() =>
      expect(app.session.send).toHaveBeenCalledWith({
        op: 'bots.memory.add',
        botId: 'bot_scout00',
        text: 'Likes short posts',
      }),
    )
  })

  it('says so when the bot is gone', async () => {
    app.session.query.mockResolvedValue(null)
    app.bots = []
    render(<BotScreen botId="bot_scout00" onBack={vi.fn()} onOpenSession={vi.fn()} />)
    expect((await screen.findByRole('alert')).textContent).toContain('no longer on your computer')
  })
})

describe('a card', () => {
  it('asks a decision once, not again in its header', () => {
    const card = parseCard('{"type":"decision","title":"Which?","options":["Red","Blue"]}', true)!
    render(<BotCard card={card} cards={{ platform: null, get: () => undefined, set: vi.fn() }} />)
    expect(screen.getAllByRole('radio')).toHaveLength(2)
  })
})

describe('the bots list', () => {
  it('lists the bots and opens one', () => {
    const onOpen = vi.fn()
    render(<BotsScreen onOpen={onOpen} />)
    fireEvent.click(screen.getByRole('button', { name: /^Scout/ }))
    expect(onOpen).toHaveBeenCalledWith('bot_scout00')
  })

  it('answers a bot in place, on its card', async () => {
    app.session.query.mockResolvedValue({
      items: [
        {
          sessionId: 'chat-scout',
          projectId: 'ari',
          title: 'Scout',
          status: 'waiting-input',
          updatedAt: 1,
          seq: 1,
          pendingApprovals: [],
          pendingInputs: [
            {
              inputId: 'in',
              prompt: 'Post it now?',
              choicesJson: JSON.stringify(['Post', 'Hold']),
            },
          ],
          error: null,
        },
      ],
      nextCursor: null,
    })
    render(<BotsScreen onOpen={vi.fn()} />)
    expect(await screen.findByRole('heading', { name: 'Post it now?' })).toBeTruthy()
    await act(() => new Promise((resolve) => setTimeout(resolve, 480)))
    fireEvent.click(screen.getByRole('button', { name: 'Hold' }))
    await waitFor(() =>
      expect(app.session.send).toHaveBeenCalledWith({
        op: 'input.respond',
        sessionId: 'chat-scout',
        inputId: 'in',
        value: 'Hold',
      }),
    )
  })

  it('makes a bot from the phone and opens it', async () => {
    app.bots = []
    app.session.query.mockResolvedValue({ items: [], nextCursor: null })
    app.session.send.mockResolvedValue({
      ok: true,
      result: { bot: { ...scout, id: 'bot_new000' } },
    })
    const onOpen = vi.fn()
    render(<BotsScreen onOpen={onOpen} />)
    fireEvent.click(screen.getByRole('button', { name: 'Start from scratch' }))
    const make = screen.getByRole<HTMLButtonElement>('button', { name: 'Make bot' })
    // No name and no model yet: the computer would refuse, so the phone does not ask.
    expect(make.disabled).toBe(true)
    fireEvent.change(screen.getByPlaceholderText('Scout'), { target: { value: 'Herald' } })
    expect(make.disabled).toBe(true)
    cleanup()
    app.catalog = {
      defaults: { driverKind: 'claude', modelId: 'sonnet' },
      providers: [],
    } as unknown as RemoteModelCatalog
    render(<BotsScreen onOpen={onOpen} />)
    fireEvent.click(screen.getByRole('button', { name: 'Start from scratch' }))
    fireEvent.change(screen.getByPlaceholderText('Scout'), { target: { value: ' Herald ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Make bot' }))
    await waitFor(() => expect(onOpen).toHaveBeenCalledWith('bot_new000'))
    expect(app.session.send).toHaveBeenCalledWith({
      op: 'bots.create',
      bot: { name: 'Herald', role: '', instructions: '', driverKind: 'claude', modelId: 'sonnet' },
    })
    app.catalog = null
  })
})
