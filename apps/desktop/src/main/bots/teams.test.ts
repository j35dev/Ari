// @vitest-environment node
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BotTeamTranscript } from '@ari/contracts/agent-control'
import type { AttachmentRef } from '@ari/contracts/attachments'
import { botsRpcParams, TEAM_MAX_HOPS, type Bot, type Team } from '@ari/contracts/bots'
import type { JournalEvent } from '@ari/contracts/events'
import type { MessageOrigin } from '@ari/contracts/message'
import type { Session } from '@ari/contracts/session'
import type { BotTurnResult } from './service'
import { isPass, TeamService, teamPrompt, type TeamBots, type TeamNotice } from './teams'

type Reply = string | Partial<BotTurnResult> | Error

function bot(id: string, name: string, role: string): Bot {
  return {
    id,
    name,
    role,
    look: { shape: 'pebble', style: 'flat', colour: 0 },
    instructions: '',
    driverKind: 'claude',
    modelId: null,
    effort: null,
    permissionMode: 'full',
    accountId: null,
    sessionId: `sess_chat_${name.toLowerCase()}`,
    createdAt: 1,
    updatedAt: 1,
  }
}

const aria: Session = {
  id: 'sess_aria',
  projectId: 'helm',
  title: 'Aria',
  driverKind: 'claude',
  modelId: null,
  permissionMode: 'allow-edits',
  status: 'idle',
  createdAt: 1,
  updatedAt: 1,
}

/** The seam teams run on: bots whose turns are answered by a script, or held open by the test. */
class FakeBots implements TeamBots {
  readonly bots = new Map<string, Bot>()
  /** Thread session id to the bot that owns it. */
  readonly sessions = new Map<string, string>()
  readonly destroyed: string[] = []
  readonly turns: {
    name: string
    sessionId: string
    prompt: string
    attachments: AttachmentRef[]
    origin: MessageOrigin | undefined
  }[] = []
  /** Per bot name: what it says each time it is asked. Unscripted turns stay open. */
  script: Record<string, (prompt: string, nth: number) => Reply> = {}
  readonly #open = new Map<string, (result: BotTurnResult) => void>()
  #made = 0

  add(...list: Bot[]): void {
    for (const entry of list) this.bots.set(entry.id, entry)
  }

  getBot = async (id: string): Promise<Bot | null> => this.bots.get(id) ?? null
  listBots = async (): Promise<Bot[]> => [...this.bots.values()]

  aria: Session = aria
  controlCaller = async () => ({ aria: this.aria, own: null })

  createThreadSession = async (botId: string): Promise<string> => {
    const id = `sess_thread_${String(++this.#made)}`
    this.sessions.set(id, botId)
    return id
  }

  runThreadTurn = async (
    sessionId: string,
    prompt: string,
    options?: { attachments?: AttachmentRef[]; origin?: MessageOrigin },
  ): Promise<BotTurnResult> => {
    const owner = this.bots.get(this.sessions.get(sessionId) ?? '')
    if (!owner) throw new Error('That is not a bot session.')
    this.turns.push({
      name: owner.name,
      sessionId,
      prompt,
      attachments: options?.attachments ?? [],
      origin: options?.origin,
    })
    const nth = this.turns.filter((turn) => turn.name === owner.name).length
    const reply = this.script[owner.name]?.(prompt, nth)
    if (reply === undefined)
      return new Promise<BotTurnResult>((resolve) => this.#open.set(sessionId, resolve))
    if (reply instanceof Error) throw reply
    return this.#result(sessionId, reply)
  }

  #result(sessionId: string, reply: string | Partial<BotTurnResult>): BotTurnResult {
    return {
      sessionId,
      turnId: 'turn',
      stopReason: 'completed',
      text: '',
      errorMessage: null,
      ...(typeof reply === 'string' ? { text: reply } : reply),
    }
  }

  /** The bots whose turns the test is holding open. */
  get answering(): string[] {
    return [...this.#open.keys()].map(
      (id) => this.bots.get(this.sessions.get(id) ?? '')?.name ?? '?',
    )
  }

  /** Ends a held turn with what the bot says. */
  say(name: string, reply: string | Partial<BotTurnResult>): void {
    for (const [sessionId, resolve] of this.#open)
      if (this.bots.get(this.sessions.get(sessionId) ?? '')?.name === name) {
        this.#open.delete(sessionId)
        resolve(this.#result(sessionId, reply))
        return
      }
    throw new Error(`${name} is not answering`)
  }

  stopTurn = async (sessionId: string): Promise<void> => {
    const resolve = this.#open.get(sessionId)
    this.#open.delete(sessionId)
    resolve?.(this.#result(sessionId, { stopReason: 'interrupted' }))
  }

  destroyThreadSession = async (sessionId: string): Promise<void> => {
    if (!this.sessions.has(sessionId)) throw new Error('That is not a bot thread.')
    await this.stopTurn(sessionId)
    this.sessions.delete(sessionId)
    this.destroyed.push(sessionId)
  }
}

const forge = bot('bot_forge01', 'Forge', 'Runs releases')
const scout = bot('bot_scout01', 'Scout', 'Fixes checks')
const quill = bot('bot_quill01', 'Quill', 'Writes notes')

let dir: string
let fake: FakeBots
let teams: TeamService
let notices: { team: Team; notice: TeamNotice }[]
let now: number
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ari-teams-'))
  fake = new FakeBots()
  fake.add(forge, scout, quill)
  notices = []
  now = 1_000
  teams = new TeamService({
    dir,
    bots: fake,
    notify: (team, notice) => notices.push({ team, notice }),
    now: () => ++now,
  })
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

async function launch(leadBotId: string | null = null): Promise<string> {
  const view = await teams.create({
    name: 'launch',
    botIds: [forge.id, scout.id, quill.id],
    leadBotId,
  })
  return view.team.id
}

/** The thread as short lines: `You: …`, `Forge: …`, `* …` for system notes. */
async function lines(teamId: string): Promise<string[]> {
  return (await teams.thread(teamId)).messages.map((message) =>
    message.from.kind === 'user'
      ? `You: ${message.text}`
      : message.from.kind === 'bot'
        ? `${fake.bots.get(message.from.botId)?.name ?? '?'}: ${message.text}`
        : `* ${message.text}`,
  )
}

/** Waits for the background round to get somewhere; it does real file writes on the way. */
function until(check: () => void | Promise<void>): Promise<void> {
  return vi.waitFor(check, { timeout: 5_000, interval: 5 })
}
const answering = (...names: string[]): Promise<void> =>
  until(() => expect(fake.answering.sort()).toEqual(names.sort()))

it('makes a team only from two to six bots that exist, with a lead among them', async () => {
  await expect(teams.create({ name: 'solo', botIds: [forge.id, forge.id] })).rejects.toThrow(
    'at least two',
  )
  await expect(teams.create({ name: 'ghost', botIds: [forge.id, 'bot_nobody1'] })).rejects.toThrow(
    'no longer exists',
  )
  await expect(
    teams.create({ name: 'led', botIds: [forge.id, scout.id], leadBotId: quill.id }),
  ).rejects.toThrow('lead must be a member')
  const view = await teams.create({ name: 'pair', botIds: [forge.id, scout.id] })
  expect(view).toMatchObject({ line: null, lineAt: null, unread: false, workingBotIds: [] })
  expect(view.team).toMatchObject({ name: 'pair', leadBotId: null })
})

const image = (id: string): AttachmentRef => ({
  id,
  name: id + '.png',
  mimeType: 'image/png',
  size: 8,
})

it('persists files and delivers an attachment-only message to the lead', async () => {
  const teamId = await launch(forge.id)
  const attachments = [image('screen')]
  const documents = [{ name: '@Scout plan.pdf', path: 'D:\\Work\\@Scout plan.pdf' }]
  const schema = botsRpcParams['bots.teams.send']
  expect(schema.safeParse({ teamId, text: '' }).success).toBe(false)
  const input = schema.parse({ teamId, text: '', attachments, documents })
  fake.script.Forge = () => 'Checked the files.'

  await teams.send(input.teamId, input.text, input)
  await teams.whenIdle(teamId)

  expect(fake.turns.map(({ name }) => name)).toEqual(['Forge'])
  expect(fake.turns[0]).toMatchObject({ attachments })
  expect(fake.turns[0]?.prompt).toContain('"D:\\Work\\@Scout plan.pdf"')
  expect(fake.turns[0]?.prompt).toContain('[Image: screen.png]')
  const reopened = new TeamService({ dir, bots: fake })
  expect((await reopened.thread(teamId)).messages[0]).toMatchObject({
    text: '',
    mentions: [],
    attachments,
    documents,
  })
})

it('delivers queued images across turns when they exceed the per-turn limit', async () => {
  const teamId = await launch(forge.id)
  await teams.send(teamId, 'Start')
  await answering('Forge')
  const first = ['a', 'b', 'c'].map(image)
  const second = ['d', 'e'].map(image)
  await teams.send(teamId, 'First group', { attachments: first })
  await teams.send(teamId, 'Second group', { attachments: second })
  fake.script.Forge = () => '[pass]'
  fake.say('Forge', '[pass]')
  await teams.whenIdle(teamId)

  expect(fake.turns.map(({ attachments }) => attachments)).toEqual([[], first, second])
  expect(fake.turns[1]?.prompt).toContain('First group')
  expect(fake.turns[1]?.prompt).not.toContain('Second group')
  expect(fake.turns[2]?.prompt).toContain('Second group')
})

it('returns the thread at once and lets the first member answer a message that names nobody', async () => {
  const teamId = await launch()
  const thread = await teams.send(teamId, 'What is still open?')
  expect(thread.messages.map((message) => message.text)).toEqual(['What is still open?'])
  expect(thread.workingBotIds).toEqual([forge.id])
  await answering('Forge')
  fake.say('Forge', 'Two things are open.')
  await teams.whenIdle(teamId)
  expect(await lines(teamId)).toEqual(['You: What is still open?', 'Forge: Two things are open.'])
  expect((await teams.thread(teamId)).workingBotIds).toEqual([])
})

it('tells the answering bot the team, its members, what was said and the rules', async () => {
  const teamId = await launch(scout.id)
  fake.script = { Scout: () => 'On it.' }
  await teams.send(teamId, 'Ship it')
  await teams.whenIdle(teamId)
  expect(fake.turns.map((turn) => turn.name)).toEqual(['Scout'])
  const prompt = fake.turns[0]!.prompt
  expect(prompt).toContain('[Team chat: launch]')
  expect(prompt).toContain('- Forge: Runs releases')
  expect(prompt).toContain('- Scout (you): Fixes checks')
  expect(prompt).toContain('Lead: Scout')
  expect(prompt).toContain('User: Ship it')
  expect(prompt).toContain('@mention them by name')
  expect(prompt).toContain('reply with exactly [pass]')
})

it('runs the bots a message names side by side', async () => {
  const teamId = await launch()
  await teams.send(teamId, '@scout fix the check, @Quill fix the notes')
  await answering('Quill', 'Scout')
  expect((await teams.thread(teamId)).workingBotIds.sort()).toEqual([quill.id, scout.id].sort())
  expect((await teams.list())[0]?.workingBotIds).toHaveLength(2)
  fake.say('Quill', 'Notes fixed.')
  await until(async () => expect((await teams.thread(teamId)).workingBotIds).toEqual([scout.id]))
  fake.say('Scout', 'Check fixed.')
  await teams.whenIdle(teamId)
  expect(await lines(teamId)).toEqual([
    'You: @scout fix the check, @Quill fix the notes',
    'Quill: Notes fixed.',
    'Scout: Check fixed.',
  ])
  expect((await teams.thread(teamId)).messages[0]?.mentions).toEqual([scout.id, quill.id])
})

it('posts nothing for a bot that passes or says nothing', async () => {
  const teamId = await launch()
  fake.script = { Scout: () => ' [pass] ', Quill: () => '' }
  await teams.send(teamId, '@Scout @Quill anything?')
  await teams.whenIdle(teamId)
  expect(await lines(teamId)).toEqual(['You: @Scout @Quill anything?'])
  expect(notices).toEqual([])
  expect(isPass('[PASS].')).toBe(true)
  expect(isPass('I will [pass] on that')).toBe(false)
})

it('hands work to the bots a reply names, and shows them what they missed', async () => {
  const teamId = await launch()
  fake.script = {
    Forge: () => '@Scout can you take the fix?',
    Scout: () => 'Fixed and pushed.',
  }
  await teams.send(teamId, 'What is open?')
  await teams.whenIdle(teamId)
  expect(await lines(teamId)).toEqual([
    'You: What is open?',
    'Forge: @Scout can you take the fix?',
    '* Forge asked Scout',
    'Scout: Fixed and pushed.',
  ])
  const thread = await teams.thread(teamId)
  expect(thread.messages[1]?.mentions).toEqual([scout.id])
  expect(thread.messages[2]?.from).toEqual({ kind: 'system', botId: forge.id })
  const scoutPrompt = fake.turns.find((turn) => turn.name === 'Scout')!.prompt
  expect(scoutPrompt).toContain('User: What is open?')
  expect(scoutPrompt).toContain('Forge: @Scout can you take the fix?')
})

it('never lets a bot set itself off', async () => {
  const teamId = await launch()
  fake.script = { Forge: () => 'Note to self: @Forge check this later.' }
  await teams.send(teamId, 'Go')
  await teams.whenIdle(teamId)
  expect(fake.turns).toHaveLength(1)
  expect((await teams.thread(teamId)).messages[1]?.mentions).toEqual([])
})

it('stops handing on at the hop limit and says the team is waiting for the user', async () => {
  const teamId = await launch()
  fake.script = { Forge: () => '@Scout your turn', Scout: () => '@Forge your turn' }
  await teams.send(teamId, 'Go')
  await teams.whenIdle(teamId)
  const thread = await lines(teamId)
  expect(thread.filter((line) => line.includes(' asked '))).toHaveLength(TEAM_MAX_HOPS)
  // The first answer plus one per handoff, and the last reply's mention goes nowhere.
  expect(fake.turns).toHaveLength(TEAM_MAX_HOPS + 1)
  expect(thread.filter((line) => line.includes('waiting for you'))).toHaveLength(1)
  expect(thread.at(-1)).toMatch(/^\* .*waiting for you/)

  // The user's next message gets a fresh budget.
  fake.script = { Forge: () => '@Scout once more', Scout: () => 'Done.' }
  await teams.send(teamId, 'Carry on')
  await teams.whenIdle(teamId)
  expect((await lines(teamId)).slice(-3)).toEqual([
    'Forge: @Scout once more',
    '* Forge asked Scout',
    'Scout: Done.',
  ])
})

it('does not start a bot twice: one follow-up waits behind the turn it is in', async () => {
  const teamId = await launch()
  await teams.send(teamId, '@Scout first')
  await answering('Scout')
  await teams.send(teamId, '@Scout second')
  await teams.send(teamId, '@Scout third')
  expect(fake.turns).toHaveLength(1)
  fake.say('Scout', 'Saw the first.')
  // One more turn, carrying both messages it missed.
  await until(() => expect(fake.turns).toHaveLength(2))
  await answering('Scout')
  expect(fake.turns[1]!.prompt).toContain('User: @Scout second')
  expect(fake.turns[1]!.prompt).toContain('User: @Scout third')
  expect(fake.turns[1]!.prompt).not.toContain('User: @Scout first')
  expect(fake.turns[1]!.sessionId).toBe(fake.turns[0]!.sessionId)
  fake.say('Scout', 'Saw the rest.')
  await teams.whenIdle(teamId)
  expect(fake.turns).toHaveLength(2)
})

it('keeps one thread session per member and shows only what is new since its last turn', async () => {
  const teamId = await launch()
  fake.script = { Forge: () => 'Noted.' }
  await teams.send(teamId, 'First')
  await teams.whenIdle(teamId)
  await teams.send(teamId, 'Second')
  await teams.whenIdle(teamId)
  expect(fake.sessions.size).toBe(1)
  expect(fake.turns[1]!.sessionId).toBe(fake.turns[0]!.sessionId)
  expect(fake.turns[1]!.prompt).toContain('User: Second')
  expect(fake.turns[1]!.prompt).not.toContain('User: First')
  // Its own reply is already in its thread.
  expect(fake.turns[1]!.prompt).not.toContain('Forge: Noted.')
})

it('stops every answering bot, says so, and hands nothing on', async () => {
  const teamId = await launch()
  await teams.send(teamId, '@Scout @Quill go')
  await answering('Quill', 'Scout')
  const stopped = await teams.stop(teamId)
  await teams.whenIdle(teamId)
  expect(stopped.team.id).toBe(teamId)
  expect((await lines(teamId)).slice(1).sort()).toEqual(['* Quill stopped', '* Scout stopped'])
  expect((await teams.thread(teamId)).workingBotIds).toEqual([])
  expect(notices).toEqual([])
})

it('drops a queued follow-up when the team is stopped', async () => {
  const teamId = await launch()
  await teams.send(teamId, '@Scout first')
  await answering('Scout')
  await teams.send(teamId, '@Scout second')
  await teams.stop(teamId)
  await teams.whenIdle(teamId)
  expect(fake.turns).toHaveLength(1)
})

it('reports a failed turn in one line and carries on with the others', async () => {
  const teamId = await launch()
  fake.script = {
    Scout: () => ({ stopReason: 'error', errorMessage: 'Rate limit\nreached.' }),
    Quill: () => new Error('The bot could not start this turn.'),
    Forge: () => 'Still here.',
  }
  await teams.send(teamId, '@Scout @Quill @Forge go')
  await teams.whenIdle(teamId)
  expect((await lines(teamId)).slice(1).sort()).toEqual([
    '* Quill failed: The bot could not start this turn.',
    '* Scout failed: Rate limit reached.',
    'Forge: Still here.',
  ])
})

it('says who is waiting when a thread turn stops for the user', async () => {
  const teamId = await launch()
  await teams.send(teamId, 'Go')
  await answering('Forge')
  const sessionId = fake.turns[0]!.sessionId
  const asked = { type: 'approval.requested' } as unknown as JournalEvent
  await teams.observe(sessionId, asked)
  await teams.observe(sessionId, asked)
  await teams.observe('sess_other', { type: 'input.requested' } as unknown as JournalEvent)
  expect((await lines(teamId)).slice(1)).toEqual([
    '* Forge needs your approval before it can go on.',
  ])
  expect((await teams.thread(teamId)).waitingThreads).toEqual([{ botId: forge.id, sessionId }])
  expect(teams.teamIdForSession(sessionId)).toBe(teamId)
  fake.say('Forge', 'Thanks.')
  await teams.whenIdle(teamId)
  expect((await teams.thread(teamId)).waitingThreads).toEqual([])
  expect(teams.teamIdForSession(sessionId)).toBe(teamId)
})

it('notifies once when a round ends with something a bot said', async () => {
  const teamId = await launch()
  fake.script = { Forge: () => '@Scout take it', Scout: () => 'Fixed\nand pushed.' }
  await teams.send(teamId, 'Go')
  await teams.whenIdle(teamId)
  await until(() =>
    expect(notices.map((entry) => entry.notice)).toEqual([
      { title: 'launch', body: 'Scout: Fixed and pushed.' },
    ]),
  )
})

it('shows the last message as the roster line and clears unread once seen', async () => {
  const teamId = await launch()
  fake.script = { Forge: () => 'Corrected\nto 38%.' }
  await teams.send(teamId, 'Check the numbers')
  expect((await teams.list())[0]).toMatchObject({ line: 'Check the numbers', unread: false })
  await teams.whenIdle(teamId)
  const view = (await teams.list())[0]!
  expect(view).toMatchObject({ line: 'Forge: Corrected to 38%.', unread: true })
  expect(view.lineAt).toBe((await teams.thread(teamId)).messages.at(-1)?.at)
  expect(await teams.seen(teamId)).toEqual({ seen: true })
  expect((await teams.list())[0]?.unread).toBe(false)
})

it('caps what the thread returns', async () => {
  const teamId = await launch()
  fake.script = { Forge: () => '[pass]' }
  for (const text of ['one', 'two', 'three']) {
    await teams.send(teamId, text)
    await teams.whenIdle(teamId)
  }
  expect((await teams.thread(teamId, 2)).messages.map((message) => message.text)).toEqual([
    'two',
    'three',
  ])
})

it('renames, changes the lead, and swaps members, removing the thread of one who left', async () => {
  const teamId = await launch(scout.id)
  fake.script = { Scout: () => 'Here.' }
  await teams.send(teamId, 'Hello')
  await teams.whenIdle(teamId)
  const [thread] = [...fake.sessions.keys()]

  const renamed = await teams.update(teamId, { name: 'release' })
  expect(renamed.team).toMatchObject({ name: 'release', leadBotId: scout.id })
  expect((await teams.update(teamId, { leadBotId: forge.id })).team.leadBotId).toBe(forge.id)
  await expect(teams.update(teamId, { botIds: [forge.id] })).rejects.toThrow('at least two')
  await expect(teams.update(teamId, { leadBotId: 'bot_nobody1' })).rejects.toThrow('lead must be')

  const ledger = bot('bot_ledger1', 'Ledger', 'Counts')
  fake.add(ledger)
  await teams.update(teamId, { leadBotId: scout.id })
  const next = await teams.update(teamId, { botIds: [forge.id, quill.id, ledger.id] })
  // The lead left, so the first member answers from now on.
  expect(next.team).toMatchObject({ botIds: [forge.id, quill.id, ledger.id], leadBotId: null })
  expect(fake.destroyed).toEqual([thread])
  expect((await lines(teamId)).slice(-2)).toEqual([
    '* Scout left the team',
    '* Ledger joined the team',
  ])
  expect((await teams.store.state(teamId)).threads).toEqual({})
})

it('stops a member that is removed mid-turn without calling it a failure', async () => {
  const teamId = await launch()
  await teams.send(teamId, '@Scout go')
  await answering('Scout')
  await teams.update(teamId, { botIds: [forge.id, quill.id] })
  await teams.whenIdle(teamId)
  expect((await lines(teamId)).slice(1)).toEqual(['* Scout left the team'])
})

it('deletes a team with its members’ threads and its folder', async () => {
  const teamId = await launch()
  fake.script = { Scout: () => 'Here.', Quill: () => 'Here too.' }
  await teams.send(teamId, '@Scout @Quill hello')
  await teams.whenIdle(teamId)
  expect(fake.sessions.size).toBe(2)
  expect(await teams.delete(teamId)).toEqual({ deleted: true })
  expect(fake.sessions.size).toBe(0)
  await expect(stat(join(dir, teamId))).rejects.toThrow()
  expect(await teams.list()).toEqual([])
  await expect(teams.thread(teamId)).rejects.toThrow('no longer exists')
  await expect(teams.delete(teamId)).rejects.toThrow('no longer exists')
})

it('drops a member whose bot was deleted elsewhere, and a team left with one', async () => {
  const teamId = await launch(quill.id)
  fake.bots.delete(quill.id)
  const [view] = await teams.list()
  expect(view?.team).toMatchObject({ botIds: [forge.id, scout.id], leadBotId: null })
  fake.bots.delete(scout.id)
  expect(await teams.list()).toEqual([])
  await expect(teams.thread(teamId)).rejects.toThrow('no longer exists')
  await expect(stat(join(dir, teamId))).rejects.toThrow()
})

it('writes a prompt that names the sender of every line', () => {
  const team: Team = {
    id: 'team_launch1',
    name: 'launch',
    botIds: [forge.id, scout.id],
    leadBotId: null,
    createdAt: 1,
    updatedAt: 1,
  }
  const base = { id: 'abcd', teamId: team.id, at: 1, mentions: [] }
  const prompt = teamPrompt({
    team,
    members: [forge, scout],
    bot: scout,
    unseen: [
      { ...base, from: { kind: 'user' }, text: 'Go' },
      { ...base, from: { kind: 'bot', botId: forge.id }, text: '@Scout take it' },
      { ...base, from: { kind: 'system', botId: forge.id }, text: 'Forge asked Scout' },
    ],
  })
  expect(prompt).toContain('User: Go\nForge: @Scout take it\nNote: Forge asked Scout')
  expect(prompt).toContain('(for example @Forge)')
  expect(prompt).not.toContain('Lead:')
})

it('keeps what Aria asked for reporting to Aria, whoever else asks meanwhile', async () => {
  const teamId = await launch()
  const asks = (): unknown[] => fake.turns.map(({ name, origin }) => [name, origin])
  const toAria = { kind: 'session', sessionId: aria.id }
  await teams.send(teamId, '@Scout first')
  await answering('Scout')
  fake.aria = { ...aria, permissionMode: 'full' }
  await teams.send(teamId, '@Scout from Aria', {}, fake.aria)
  await teams.send(teamId, '@Scout one more')
  fake.script = { Scout: (_, nth) => (nth === 2 ? '@Quill take it' : '[pass]'), Quill: () => 'Ok.' }
  fake.say('Scout', 'Done.')
  await teams.whenIdle(teamId)
  expect(asks()).toEqual([
    ['Scout', undefined],
    ['Scout', toAria],
    ['Quill', toAria],
  ])
  expect((await teams.thread(teamId)).messages[1]?.from).toEqual({ kind: 'user', via: 'aria' })
  await teams.send(teamId, '@Quill and you?')
  await teams.whenIdle(teamId)
  expect(asks().at(-1)).toEqual(['Quill', undefined])
})

it('does not hand Aria’s work to a member raised above it while the team was answering', async () => {
  for (const member of [forge, scout, quill]) fake.add({ ...member, permissionMode: 'allow-edits' })
  const teamId = await launch()
  await teams.agentControl(aria.id, 'bot.team.ask', { teamId, text: 'Go', idempotencyKey: 'a' })
  await answering('Forge')
  fake.add({ ...scout, permissionMode: 'full' })
  fake.say('Forge', '@Scout take it')
  await teams.whenIdle(teamId)
  expect(fake.turns.map(({ name }) => name)).toEqual(['Forge'])
  expect((await lines(teamId)).at(-1)).toContain('Scout did not answer: it has higher permissions')
})

it('stops handing Aria’s work on once the user lowers what Aria may do', async () => {
  for (const member of [forge, scout, quill]) fake.add({ ...member, permissionMode: 'allow-edits' })
  const teamId = await launch()
  await teams.agentControl(aria.id, 'bot.team.ask', { teamId, text: 'Go', idempotencyKey: 'a' })
  await answering('Forge')
  fake.aria = { ...aria, permissionMode: 'ask' }
  fake.say('Forge', '@Scout take it')
  await teams.whenIdle(teamId)
  expect(fake.turns.map(({ name }) => name)).toEqual(['Forge'])
})

it('shows the CLI the newest messages that fit', async () => {
  const teamId = await launch()
  fake.script = { Forge: () => '[pass]' }
  for (const text of ['one', 'two', 'three']) {
    await teams.send(teamId, text)
    await teams.whenIdle(teamId)
  }
  const show = async (tailMessages: number, maxChars: number): Promise<unknown> => {
    const shown = (await teams.agentControl(aria.id, 'bot.team.show', {
      teamId,
      tailMessages,
      maxChars,
    })) as BotTeamTranscript
    return [shown.messages.map(({ text }) => text), shown.truncated]
  }
  expect(await show(20, 1_000)).toEqual([['one', 'two', 'three'], false])
  expect(await show(2, 1_000)).toEqual([['two', 'three'], true])
  expect(await show(20, 7)).toEqual([['tw', 'three'], true])
})
