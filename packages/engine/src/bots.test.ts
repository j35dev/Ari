import { mkdtemp, readFile, rm, stat, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { BOT_MAX, botLookSchema } from '@ari/contracts/bots'
import { BotMemory } from './bot-memory'
import { BotStore, botProjectResolver, mentionKey, randomBotLook } from './bots'
import { ProjectStore } from './projects'

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ari-bots-'))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

const input = {
  name: 'Release Bot',
  role: 'Ships releases',
  instructions: '# Rules\nBe careful.',
  driverKind: 'claude' as const,
  modelId: 'opus',
}

it('creates a bot with a home, full access and a look, and keeps instructions in their own file', async () => {
  const store = new BotStore({ dir, now: () => 1000 })
  const bot = await store.create(input)
  expect(bot.id).toMatch(/^bot_[a-z0-9]{6,40}$/)
  expect(bot.permissionMode).toBe('full')
  expect(bot.sessionId).toBeNull()
  expect(botLookSchema.safeParse(bot.look).success).toBe(true)
  const paths = store.paths(bot.id)
  expect((await stat(paths.home)).isDirectory()).toBe(true)
  expect(await readFile(paths.instructions, 'utf8')).toBe(input.instructions)
  expect(JSON.parse(await readFile(paths.record, 'utf8'))).not.toHaveProperty('instructions')

  // A second store reads the same bot back from disk.
  const again = new BotStore({ dir })
  expect(await again.get(bot.id)).toEqual(bot)
  expect((await again.findByName('@release bot'))?.id).toBe(bot.id)
  expect((await again.findByName('ReleaseBot'))?.id).toBe(bot.id)
  expect(await again.findByName('nobody')).toBeNull()
  expect(mentionKey('@Release  Bot')).toBe('releasebot')
})

it('updates, ignores undefined fields, and deletes the whole folder', async () => {
  let now = 1
  const store = new BotStore({ dir, now: () => now })
  const bot = await store.create({ ...input, permissionMode: 'ask' })
  now = 2
  const next = await store.update(bot.id, { name: 'Shipper', role: undefined, sessionId: 'sess_1' })
  expect(next).toMatchObject({ name: 'Shipper', role: 'Ships releases', sessionId: 'sess_1', updatedAt: 2 })
  expect(next.permissionMode).toBe('ask')
  await expect(store.update('bot_missing00', { name: 'x' })).rejects.toThrow(/no longer exists/)
  expect(await store.delete(bot.id)).toBe(true)
  expect(await store.get(bot.id)).toBeNull()
  await expect(stat(store.paths(bot.id).root)).rejects.toThrow()
  expect(await store.delete(bot.id)).toBe(false)
})

it('skips the teams folder and torn records, and caps the roster', async () => {
  await mkdir(join(dir, 'teams'), { recursive: true })
  await mkdir(join(dir, 'bot_broken0'), { recursive: true })
  await writeFile(join(dir, 'bot_broken0', 'bot.json'), '{ not json')
  const store = new BotStore({ dir })
  expect(await store.list()).toEqual([])
  for (let i = 0; i < BOT_MAX; i++) await store.create({ ...input, name: `Bot ${String(i)}` })
  await expect(store.create(input)).rejects.toThrow(/at most/)
})

it('resolves a bot id to a hidden project that the project store never lists', async () => {
  const store = new BotStore({ dir: join(dir, 'bots') })
  const bot = await store.create(input)
  const resolve = botProjectResolver(join(dir, 'bots'))
  expect(resolve(bot.id)).toEqual({ path: store.paths(bot.id).home, name: 'Release Bot' })
  expect(resolve('bot_unknown0')).toBeNull()
  expect(resolve('../escape')).toBeNull()
  expect(resolve('teams')).toBeNull()

  const projects = new ProjectStore({ dir, hidden: resolve })
  expect(await projects.load()).toEqual([])
  expect(projects.get(bot.id)).toMatchObject({
    id: bot.id,
    name: 'Release Bot',
    path: store.paths(bot.id).home,
    status: 'ok',
    open: false,
  })
  expect(projects.list()).toEqual([])
  expect(projects.listOpen()).toEqual([])
  // A hidden project cannot be edited through the registry.
  expect(await projects.close(bot.id)).toBeNull()
  expect(await projects.remove(bot.id)).toBe(false)
  const saved = JSON.parse(
    await readFile(join(dir, 'projects.json'), 'utf8').catch(() => '{"projects":[]}'),
  ) as { projects: unknown[] }
  expect(saved.projects).toEqual([])
  await store.delete(bot.id)
  expect(projects.get(bot.id)).toBeNull()
})

it('picks looks inside the contract', () => {
  for (const value of [0, 0.25, 0.5, 0.75, 0.999])
    expect(botLookSchema.safeParse(randomBotLook(() => value)).success).toBe(true)
})

it('remembers facts once, bounds them, and forgets by id', async () => {
  const memory = new BotMemory(join(dir, 'memory.json'), () => 5)
  const first = await memory.add('  The user   ships on Fridays. ', 'bot')
  expect(first).toMatchObject({ added: true, fact: { text: 'The user ships on Fridays.', by: 'bot', at: 5 } })
  expect((await memory.add('the user ships on fridays.', 'user')).added).toBe(false)
  expect(await memory.list()).toHaveLength(1)
  await expect(memory.add('   ', 'user')).rejects.toThrow(/needs some text/)
  expect((await memory.add('x'.repeat(500), 'user')).fact.text).toHaveLength(280)
  for (let i = 0; i < 28; i++) await memory.add(`fact ${String(i)}`, 'bot')
  await expect(memory.add('one too many', 'bot')).rejects.toThrow(/Memory is full/)
  expect(await memory.remove(first.fact.id)).toMatchObject({ removed: true })
  expect((await memory.remove('nope')).removed).toBe(false)
  expect(await memory.list()).toHaveLength(29)
  // Concurrent writers do not lose each other's facts.
  const other = new BotMemory(join(dir, 'other.json'))
  await Promise.all([other.add('a', 'bot'), other.add('b', 'user'), other.add('c', 'bot')])
  expect((await other.list()).map((fact) => fact.text).sort()).toEqual(['a', 'b', 'c'])
})
