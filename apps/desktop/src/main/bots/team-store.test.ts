// @vitest-environment node
import { appendFile, mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { TeamMessage } from '@ari/contracts/bots'
import { mentionSpans, parseMentions, teamLine, TeamStore } from './team-store'

let dir: string
let now = 1_000
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ari-team-store-'))
  now = 1_000
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

const open = (): TeamStore => new TeamStore({ dir, now: () => now })
const input = { name: 'launch', botIds: ['bot_scout01', 'bot_forge01'], leadBotId: null }

describe('TeamStore', () => {
  it('keeps a team in its own folder and reads it back in a new process', async () => {
    const team = await open().create(input)
    expect(team.id).toMatch(/^team_[a-z0-9]{6,40}$/)
    expect(JSON.parse(await readFile(join(dir, team.id, 'team.json'), 'utf8'))).toEqual(team)
    expect(await open().list()).toEqual([team])
    expect(await open().get(team.id)).toEqual(team)
  })

  it('updates the record and refuses one the contract would not accept', async () => {
    const store = open()
    const team = await store.create(input)
    now = 2_000
    const next = await store.update(team.id, { name: 'release', leadBotId: 'bot_forge01' })
    expect(next).toMatchObject({ name: 'release', leadBotId: 'bot_forge01', updatedAt: 2_000 })
    await expect(store.update(team.id, { botIds: ['bot_scout01'] })).rejects.toThrow()
    expect((await open().get(team.id))?.botIds).toEqual(input.botIds)
  })

  it('appends messages to a jsonl file, returns the newest on a limit and skips a torn line', async () => {
    const store = open()
    const team = await store.create(input)
    for (const text of ['one', 'two', 'three']) {
      now += 10
      await store.append(team.id, { from: { kind: 'user' }, text })
    }
    const file = join(dir, team.id, 'messages.jsonl')
    expect((await readFile(file, 'utf8')).trim().split('\n')).toHaveLength(3)
    // A crash mid-append leaves half a line behind.
    await appendFile(file, '{"id":"torn', 'utf8')
    const fresh = open()
    expect((await fresh.messages(team.id)).map((message) => message.text)).toEqual([
      'one',
      'two',
      'three',
    ])
    expect((await fresh.messages(team.id, 2)).map((message) => message.text)).toEqual([
      'two',
      'three',
    ])
  })

  it('never stamps a message earlier than the one before it', async () => {
    const store = open()
    const team = await store.create(input)
    now = 5_000
    await store.append(team.id, { from: { kind: 'user' }, text: 'first' })
    now = 4_000
    const second = await store.append(team.id, { from: { kind: 'system' }, text: 'second' })
    expect(second.at).toBe(5_000)
  })

  it('remembers the seen marker and the members’ threads', async () => {
    const store = open()
    const team = await store.create(input)
    await store.patchState(team.id, (state) => ({
      ...state,
      seenAt: 42,
      threads: { bot_scout01: 'sess_a' },
    }))
    expect(await open().state(team.id)).toEqual({
      seenAt: 42,
      threads: { bot_scout01: 'sess_a' },
      cursors: {},
    })
  })

  it('deletes the folder with everything in it', async () => {
    const store = open()
    const team = await store.create(input)
    await store.append(team.id, { from: { kind: 'user' }, text: 'hello' })
    expect(await store.delete(team.id)).toBe(true)
    await expect(stat(join(dir, team.id))).rejects.toThrow()
    expect(await store.list()).toEqual([])
    await expect(store.append(team.id, { from: { kind: 'user' }, text: 'late' })).rejects.toThrow(
      'no longer exists',
    )
  })
})

const bots = [
  { id: 'bot_scout01', name: 'Scout' },
  { id: 'bot_forge01', name: 'Forge' },
  { id: 'bot_scout02', name: 'Scout 2' },
  { id: 'bot_release', name: 'Release hand' },
]

describe('mentions', () => {
  it('finds @Name whatever its case, each bot once, in reading order', () => {
    expect(parseMentions('@forge and @SCOUT, then @Forge again', bots)).toEqual([
      'bot_forge01',
      'bot_scout01',
    ])
  })

  it('reads a name with a space, with or without it', () => {
    expect(parseMentions('@Release hand ship it', bots)).toEqual(['bot_release'])
    expect(parseMentions('@releasehand, ship it', bots)).toEqual(['bot_release'])
  })

  it('gives the text to the longest name that fits', () => {
    expect(parseMentions('@Scout 2 take this', bots)).toEqual(['bot_scout02'])
    expect(parseMentions('@Scout take this', bots)).toEqual(['bot_scout01'])
  })

  it('ignores addresses, longer words and names without the @', () => {
    expect(parseMentions('mail me@scout.dev, ask @Scouting or Forge', bots)).toEqual([])
    expect(parseMentions('@Nobody', bots)).toEqual([])
  })

  it('reports where each mention sits', () => {
    expect(mentionSpans('hi @Scout.', bots)).toEqual([{ start: 3, end: 9, botId: 'bot_scout01' }])
  })
})

describe('teamLine', () => {
  const message = (from: TeamMessage['from'], text: string): TeamMessage => ({
    id: 'abcd',
    teamId: 'team_launch1',
    at: 1,
    from,
    text,
    mentions: [],
  })
  const nameOf = (id: string): string | undefined => bots.find((bot) => bot.id === id)?.name

  it('prefixes a bot’s message with its name and flattens it to one line', () => {
    expect(
      teamLine(message({ kind: 'bot', botId: 'bot_forge01' }, 'corrected\n to 38%'), nameOf),
    ).toBe('Forge: corrected to 38%')
  })

  it('leaves the user’s and system lines as they are, and is null with no message', () => {
    expect(teamLine(message({ kind: 'user' }, 'What is open?'), nameOf)).toBe('What is open?')
    expect(teamLine(message({ kind: 'system' }, 'Forge asked Scout'), nameOf)).toBe(
      'Forge asked Scout',
    )
    expect(teamLine(undefined, nameOf)).toBeNull()
  })
})
