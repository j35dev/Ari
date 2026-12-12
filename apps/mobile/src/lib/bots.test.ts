import { describe, expect, it } from 'vitest'
import type { RemoteBot } from '@ari/contracts/remote'
import { answerField, botOfSession, botsLine, botStatusText, sortBots } from './bots'

function bot(name: string, fields: Partial<RemoteBot> = {}): RemoteBot {
  return {
    id: `bot_${name.toLowerCase()}00`,
    name,
    role: '',
    look: { shape: 'round', style: 'flat', colour: 0 },
    driverKind: 'claude',
    modelId: null,
    effort: null,
    permissionMode: 'full',
    sessionId: `chat-${name}`,
    status: 'idle',
    line: null,
    lineAt: null,
    unread: false,
    nextRunAt: null,
    routineCount: 0,
    working: 0,
    ...fields,
  }
}

describe('bots on the phone', () => {
  it('reads a command answer through the gateway envelope', () => {
    expect(answerField({ ok: true, result: { bot: { id: 'b' } } }, 'bot')).toEqual({ id: 'b' })
    expect(answerField({ cards: [] }, 'cards')).toEqual([])
    expect(answerField({ ok: true }, 'bot')).toBeNull()
    expect(answerField(null, 'bot')).toBeNull()
  })
  it('puts who needs the user first, then who works, then news, then the latest', () => {
    const order = sortBots([
      bot('Old', { lineAt: 1 }),
      bot('New', { lineAt: 5 }),
      bot('News', { unread: true }),
      bot('Busy', { status: 'working' }),
      bot('Stuck', { status: 'needs-you' }),
    ]).map((entry) => entry.name)
    expect(order).toEqual(['Stuck', 'Busy', 'News', 'New', 'Old'])
  })
  it('sums the bots up in one line for home', () => {
    expect(botsLine([])).toBe('Make a bot that works for you')
    expect(botsLine([bot('Scout'), bot('Writer', { status: 'needs-you' })])).toBe(
      'Writer needs you',
    )
    expect(botsLine([bot('A', { status: 'working' }), bot('B', { status: 'working' })])).toBe(
      '2 bots working',
    )
    expect(botsLine([bot('Scout', { unread: true })])).toBe('Scout has something for you')
    expect(botsLine([bot('A'), bot('B')])).toBe('2 bots')
  })
  it('finds the bot whose chat a session is, and says what it is doing', () => {
    const scout = bot('Scout')
    expect(botOfSession([scout], 'chat-Scout')).toBe(scout)
    expect(botOfSession([scout], 'other')).toBeNull()
    expect(botStatusText(bot('A', { working: 2 }))).toBe('2 sessions working')
    expect(botStatusText(bot('A', { status: 'error' }))).toBe('stopped with an error')
  })
})
