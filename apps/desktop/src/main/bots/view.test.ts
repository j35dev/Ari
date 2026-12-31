// @vitest-environment node
import { expect, it } from 'vitest'
import type { Bot, BotRoutine } from '@ari/contracts/bots'
import type { SessionListEntry } from '@ari/engine/session-store'
import { initialReadModel } from '@ari/engine/projection'
import {
  chatSnapshot,
  deriveBotView,
  launchedRoots,
  plainLine,
  subtreeIds,
  type ChatSnapshot,
} from './view'

const bot: Bot = {
  id: 'bot_abcdef',
  name: 'Scout',
  role: '',
  look: { shape: 'pebble', style: 'dither', colour: 0 },
  instructions: '',
  driverKind: 'claude',
  modelId: 'opus',
  effort: null,
  permissionMode: 'full',
  accountId: null,
  sessionId: 'chat',
  createdAt: 1,
  updatedAt: 1,
}
const idle: ChatSnapshot = { active: false, waiting: null, activity: null, last: null }
const said = (text: string): ChatSnapshot => ({
  ...idle,
  last: { stopReason: 'completed', text, errorMessage: null, at: 50 },
})
const view = (
  chat: ChatSnapshot | null,
  launched: Parameters<typeof deriveBotView>[0]['launched'] = [],
) => deriveBotView({ bot, chat, launched, routines: [], unread: false })
const work = {
  sessionId: 'w',
  projectId: 'proj_1',
  title: 'Fix login',
  working: true,
  needsUser: false,
}

it('says why a chat could not continue without the provider’s raw conversation id', () => {
  const lastTurn = {
    turnId: 'turn_1',
    stopReason: 'error' as const,
    errorMessage:
      'unknown: No conversation found with session ID: 11111111-2222-4333-8444-555555555555',
    settledAt: 9,
  }
  expect(view(chatSnapshot({ ...initialReadModel(), lastTurn })).line).toMatch(
    /^The provider’s saved conversation is missing\./,
  )
})

it('orders status by urgency: needs you, then working, then error, then idle', () => {
  expect(view(null)).toMatchObject({ status: 'idle', line: null, lineAt: null })
  expect(view(said('Done.'))).toMatchObject({ status: 'idle', line: 'Done.', lineAt: 50 })
  expect(
    view({ ...idle, last: { stopReason: 'error', text: null, errorMessage: 'boom', at: 9 } }),
  ).toMatchObject({
    status: 'error',
    line: 'boom',
  })
  expect(view({ ...said('Earlier'), active: true, activity: 'Reading the diff' })).toMatchObject({
    status: 'working',
    line: 'Reading the diff',
  })
  expect(view({ ...idle, active: true })).toMatchObject({ status: 'working', line: 'Working…' })
  expect(view({ ...idle, active: true, waiting: 'Which branch?' })).toMatchObject({
    status: 'needs-you',
    line: 'Which branch?',
  })
  // A failure that is over does not hide work in progress.
  expect(
    view({ ...idle, last: { stopReason: 'error', text: null, errorMessage: 'boom', at: 9 } }, [
      work,
    ]),
  ).toMatchObject({
    status: 'working',
    line: 'Working on "Fix login"',
    working: [{ sessionId: 'w' }],
  })
  expect(view(said('ok'), [work, { ...work, sessionId: 'x' }]).line).toBe('Working on 2 sessions')
  expect(view(said('ok'), [{ ...work, needsUser: true }])).toMatchObject({
    status: 'needs-you',
    line: '"Fix login" is waiting for you',
  })
  expect(view(said('ok'), [{ ...work, working: false }])).toMatchObject({
    status: 'idle',
    working: [],
  })
})

it('reports routines and unread as given', () => {
  const routine = (nextAt: number | null, enabled = true): BotRoutine => ({
    id: 'r001',
    botId: bot.id,
    name: 'R',
    prompt: 'Go',
    schedule: { kind: 'every', everyMs: 3_600_000 },
    enabled,
    quiet: false,
    nextAt,
    consecutiveFailures: 0,
    disabledReason: null,
    createdAt: 0,
  })
  expect(
    deriveBotView({
      bot,
      chat: idle,
      launched: [],
      routines: [routine(90), routine(40), routine(null, false)],
      unread: true,
    }),
  ).toMatchObject({ nextRunAt: 40, routineCount: 3, unread: true })
})

it('finds only top-level project sessions the bot started', () => {
  const row = (patch: Partial<SessionListEntry> & { id: string }): SessionListEntry =>
    ({
      projectId: 'proj_1',
      title: patch.id,
      updatedAt: 0,
      messageCount: 0,
      lastMessagePreview: null,
      ...patch,
    }) as SessionListEntry
  const mine = { kind: 'session' as const, sessionId: 'chat' }
  const rows = [
    row({ id: 'work', createdBy: mine }),
    row({
      id: 'child',
      parentSessionId: 'work',
      createdBy: { kind: 'session', sessionId: 'work' },
    }),
    row({ id: 'grandchild', parentSessionId: 'child' }),
    row({ id: 'archived', createdBy: mine, archived: true }),
    row({ id: 'human', createdBy: { kind: 'human' } }),
    row({ id: 'arias', createdBy: { kind: 'session', sessionId: 'aria' } }),
    row({ id: 'thread', projectId: 'bot_abcdef', createdBy: mine }),
    row({ id: 'inhelm', projectId: 'helm', createdBy: mine }),
  ]
  expect(launchedRoots(rows, new Set(['chat'])).map((entry) => entry.id)).toEqual(['work'])
  expect(subtreeIds(rows, 'work').sort()).toEqual(['child', 'grandchild', 'work'])
})

it('reads a reply as one plain line, counting the cards in it', () => {
  expect(plainLine('## Done\n\n**Three** picks, see [the list](https://a.example).')).toBe(
    'Done Three picks, see the list.',
  )
  const card = '```ari-card\n{"type":"text","text":"x"}\n```'
  expect(plainLine(`Here you go.\n\n${card}\n\n${card}`)).toBe('2 items for you · Here you go.')
  expect(plainLine('```ari-post\n{"text":"x"}\n```')).toBe('1 item for you')
})
