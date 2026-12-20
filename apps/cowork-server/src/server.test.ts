import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AddressInfo } from 'node:net'
import { WebSocket } from 'ws'
import {
  COWORK_FILE_NAME_HEADER,
  COWORK_PROTOCOL,
  COWORK_WS_PATH,
  coworkFileName,
  coworkFilesPath,
  coworkMyPicturePath,
  coworkPicturePath,
  type CoworkActivityDay,
  coworkMemberAuth,
  coworkServerFrameSchema,
  type CoworkCredentials,
  type CoworkEvent,
  type CoworkFile,
  type CoworkOp,
  type CoworkServerFrame,
  type CoworkSnapshot,
} from '@ari/contracts/cowork'
import { createCoworkServer, type CoworkServer } from './server'

let server: CoworkServer
let base: string

async function start(options: { signupToken?: string; teamStorage?: number } = {}) {
  server = createCoworkServer({ database: ':memory:', ...options })
  await new Promise<void>((resolve) => server.http.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${String((server.http.address() as AddressInfo).port)}`
}

beforeEach(() => start())
afterEach(() => server.close())

async function post(path: string, body: unknown) {
  const res = await fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return { status: res.status, body: (await res.json()) as Record<string, unknown> }
}

async function createTeam(team = 'Northwind', name = 'Maya'): Promise<CoworkCredentials> {
  const res = await post('/v1/teams', { team, name })
  expect(res.status).toBe(201)
  return res.body as unknown as CoworkCredentials
}

/** A connected member: every frame it received, and a typed request helper. */
class Client {
  readonly frames: CoworkServerFrame[] = []
  readonly ws: WebSocket
  closeCode: number | null = null
  #seq = 0

  constructor(readonly credentials: CoworkCredentials) {
    this.ws = new WebSocket(`${base.replace('http', 'ws')}${COWORK_WS_PATH}`)
    this.ws.on('message', (data: Buffer) => {
      this.frames.push(coworkServerFrameSchema.parse(JSON.parse(data.toString('utf8'))))
    })
    this.ws.on('close', (code) => {
      this.closeCode = code
    })
  }

  static async connect(credentials: CoworkCredentials): Promise<Client> {
    const client = new Client(credentials)
    await new Promise((resolve) => client.ws.once('open', resolve))
    client.ws.send(
      JSON.stringify({
        type: 'hello',
        protocol: COWORK_PROTOCOL,
        teamId: credentials.teamId,
        memberId: credentials.memberId,
        token: credentials.token,
      }),
    )
    await client.until(() => client.snapshot !== null)
    return client
  }

  get snapshot(): CoworkSnapshot | null {
    const frame = this.frames.find((f) => f.type === 'snapshot')
    return frame?.type === 'snapshot' ? frame.snapshot : null
  }

  events(): CoworkEvent[] {
    return this.frames.flatMap((f) => (f.type === 'event' ? [f.event] : []))
  }

  async until(check: () => boolean, ms = 3000): Promise<void> {
    const end = Date.now() + ms
    while (!check()) {
      if (Date.now() > end) throw new Error('timed out')
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
  }

  async request<T = unknown>(body: CoworkOp): Promise<T> {
    const id = `r${String(++this.#seq)}`
    this.ws.send(JSON.stringify({ type: 'request', id, body }))
    let reply: CoworkServerFrame | undefined
    await this.until(() => {
      reply = this.frames.find((f) => f.type === 'reply' && f.id === id)
      return reply !== undefined
    })
    if (reply?.type !== 'reply') throw new Error('no reply')
    if (!reply.ok) throw new Error(reply.error)
    return reply.result as T
  }

  close() {
    this.ws.close()
  }
}

async function invite(client: Client): Promise<string> {
  const { code } = await client.request<{ code: string }>({ op: 'invite.create' })
  return code
}

async function join(code: string, name: string): Promise<CoworkCredentials> {
  const res = await post(`/v1/invites/${code}/join`, { name })
  expect(res.status).toBe(201)
  return res.body as unknown as CoworkCredentials
}

describe('cowork server', () => {
  it('answers health with its protocol and signup mode', async () => {
    const res = await fetch(`${base}/v1/health`)
    expect(await res.json()).toEqual({
      service: 'ari-cowork',
      protocol: COWORK_PROTOCOL,
      signup: 'open',
      signIn: null,
      serverId: expect.stringMatching(/^[A-Za-z0-9_-]{16,64}$/) as unknown,
    })
  })

  it('keeps one server id for the life of its data', async () => {
    const first = ((await (await fetch(`${base}/v1/health`)).json()) as { serverId: string })
      .serverId
    expect(server.store.serverId()).toBe(first)
    await server.close()
    await start()
    const other = ((await (await fetch(`${base}/v1/health`)).json()) as { serverId: string })
      .serverId
    expect(other).not.toBe(first)
  })

  it('creates a team whose owner connects to a snapshot', async () => {
    const owner = await createTeam()
    const client = await Client.connect(owner)
    expect(client.snapshot?.team.name).toBe('Northwind')
    expect(client.snapshot?.me).toBe(owner.memberId)
    expect(client.snapshot?.members).toEqual([
      expect.objectContaining({ id: owner.memberId, name: 'Maya', role: 'owner' }),
    ])
    expect(client.snapshot?.presence.map((p) => p.memberId)).toEqual([owner.memberId])
    client.close()
  })

  it('needs the signup token when the server has one', async () => {
    await server.close()
    await start({ signupToken: 'let-me-in-please' })
    expect((await post('/v1/teams', { team: 'A', name: 'B' })).status).toBe(403)
    expect(
      (await post('/v1/teams', { team: 'A', name: 'B', signupToken: 'let-me-in-please' })).status,
    ).toBe(201)
  })

  it('lets an invited teammate join and see the same work live', async () => {
    const maya = await Client.connect(await createTeam())
    const project = await maya.request<{ id: string; key: string }>({
      op: 'project.create',
      name: 'ari-web',
    })
    expect(project.key).toBe('AW')

    const code = await invite(maya)
    const preview = await fetch(`${base}/v1/invites/${code}`)
    expect(await preview.json()).toEqual(
      expect.objectContaining({ teamName: 'Northwind', invitedBy: 'Maya', members: 1 }),
    )
    const jay = await Client.connect(await join(code, 'Jay'))
    expect(jay.snapshot?.projects.map((p) => p.name)).toEqual(['ari-web'])
    await maya.until(() =>
      maya.events().some((e) => e.kind === 'member' && e.member.name === 'Jay'),
    )

    const { thread } = await jay.request<{ thread: { id: string } }>({
      op: 'thread.create',
      projectId: project.id,
      title: 'Rebuild the plan card',
      text: 'Who wants this?',
    })
    await maya.until(() =>
      maya.events().some((e) => e.kind === 'message' && e.message.text === 'Who wants this?'),
    )
    await maya.request({ op: 'message.send', threadId: thread.id, text: 'Mine' })
    await jay.until(() =>
      jay.events().some((e) => e.kind === 'message' && e.message.text === 'Mine'),
    )

    const page = await jay.request<{ messages: { text: string }[]; more: boolean }>({
      op: 'messages.page',
      threadId: thread.id,
    })
    expect(page.messages.map((m) => m.text)).toEqual(['Who wants this?', 'Mine'])
    expect(page.more).toBe(false)
    maya.close()
    jay.close()
  })

  it('pages older messages without skipping any', async () => {
    const maya = await Client.connect(await createTeam())
    const project = await maya.request<{ id: string }>({ op: 'project.create', name: 'api' })
    const { thread } = await maya.request<{ thread: { id: string } }>({
      op: 'thread.create',
      projectId: project.id,
      title: 'Lots',
    })
    for (let i = 0; i < 5; i++) {
      await maya.request({ op: 'message.send', threadId: thread.id, text: `m${String(i)}` })
    }
    const newest = await maya.request<{ messages: { text: string; at: number }[]; more: boolean }>({
      op: 'messages.page',
      threadId: thread.id,
      limit: 3,
    })
    expect(newest.messages.map((m) => m.text)).toEqual(['m2', 'm3', 'm4'])
    expect(newest.more).toBe(true)
    const older = await maya.request<{ messages: { text: string }[]; more: boolean }>({
      op: 'messages.page',
      threadId: thread.id,
      limit: 3,
      before: newest.messages[0]?.at,
    })
    expect(older.messages.map((m) => m.text)).toEqual(['m0', 'm1'])
    expect(older.more).toBe(false)
    maya.close()
  })

  it('posts an agent message under its owner, with its receipt', async () => {
    const maya = await Client.connect(await createTeam())
    const project = await maya.request<{ id: string }>({ op: 'project.create', name: 'web' })
    const { thread } = await maya.request<{ thread: { id: string } }>({
      op: 'thread.create',
      projectId: project.id,
      title: 'Card',
    })
    const { message } = await maya.request<{ message: { author: unknown; receipt: unknown } }>({
      op: 'message.send',
      threadId: thread.id,
      text: 'Done.',
      agent: { name: 'Claude', model: 'Opus 5.5', machine: 'Maya’s Mac' },
      receipt: { summary: 'Edited 2 files', additions: 84, deletions: 31 },
    })
    expect(message.author).toEqual({
      kind: 'agent',
      memberId: maya.credentials.memberId,
      agent: { name: 'Claude', model: 'Opus 5.5', machine: 'Maya’s Mac' },
    })
    expect(message.receipt).toEqual({ summary: 'Edited 2 files', additions: 84, deletions: 31 })
    maya.close()
  })

  it('voids open invites when an owner removes someone', async () => {
    const maya = await Client.connect(await createTeam())
    const link = await invite(maya)
    const jay = await join(link, 'Jay')
    await maya.request({ op: 'member.remove', memberId: jay.memberId })
    await expect(join(link, 'Jay again')).rejects.toThrow()
    await join(await invite(maya), 'Kim')
    maya.close()
  })

  it('numbers tasks per project and frees a removed member’s tasks', async () => {
    const maya = await Client.connect(await createTeam())
    const jayCreds = await join(await invite(maya), 'Jay')
    const jay = await Client.connect(jayCreds)
    const project = await maya.request<{ id: string }>({
      op: 'project.create',
      name: 'web',
      key: 'WEB',
    })
    const first = await maya.request<{ number: number }>({
      op: 'task.create',
      projectId: project.id,
      title: 'One',
    })
    const second = await maya.request<{ id: string; number: number }>({
      op: 'task.create',
      projectId: project.id,
      title: 'Two',
      assigneeId: jayCreds.memberId,
    })
    expect([first.number, second.number]).toEqual([1, 2])
    await maya.request({ op: 'task.update', taskId: second.id, status: 'in_progress' })

    await maya.request({ op: 'member.remove', memberId: jayCreds.memberId })
    await jay.until(() => jay.closeCode !== null)
    expect(jay.closeCode).toBe(4403)
    await maya.until(() =>
      maya
        .events()
        .some((e) => e.kind === 'task' && e.task.id === second.id && e.task.assigneeId === null),
    )
    // A removed member's credentials no longer work.
    const again = new Client(jayCreds)
    await new Promise((resolve) => again.ws.once('open', resolve))
    again.ws.send(
      JSON.stringify({
        type: 'hello',
        protocol: COWORK_PROTOCOL,
        teamId: jayCreds.teamId,
        memberId: jayCreds.memberId,
        token: jayCreds.token,
      }),
    )
    await again.until(() => again.closeCode !== null)
    expect(again.closeCode).toBe(4403)
    maya.close()
  })

  it('only lets owners remove other people or rename the team', async () => {
    const maya = await Client.connect(await createTeam())
    const jay = await Client.connect(await join(await invite(maya), 'Jay'))
    await expect(
      jay.request({ op: 'member.remove', memberId: maya.credentials.memberId }),
    ).rejects.toThrow('Only a team owner')
    await expect(jay.request({ op: 'team.rename', name: 'Mine' })).rejects.toThrow(
      'Only a team owner',
    )
    await expect(
      maya.request({ op: 'member.remove', memberId: maya.credentials.memberId }),
    ).rejects.toThrow('last owner')
    maya.close()
    jay.close()
  })

  it('lets the last person out, and closes the team behind them', async () => {
    const maya = await Client.connect(await createTeam())
    const link = await invite(maya)
    // Leaving closes the connection, so there is nobody left to answer.
    void maya
      .request({ op: 'member.remove', memberId: maya.credentials.memberId })
      .catch(() => undefined)
    await maya.until(() => maya.closeCode !== null)
    expect(maya.closeCode).toBe(4403)
    await expect(join(link, 'Jay')).rejects.toThrow()
  })

  it('refuses a wrong token and keeps teams apart', async () => {
    const north = await createTeam('North', 'A')
    const south = await Client.connect(await createTeam('South', 'B'))
    const bad = new Client({ ...north, token: 'x'.repeat(43) })
    await new Promise((resolve) => bad.ws.once('open', resolve))
    bad.ws.send(
      JSON.stringify({
        type: 'hello',
        protocol: COWORK_PROTOCOL,
        teamId: north.teamId,
        memberId: north.memberId,
        token: 'x'.repeat(43),
      }),
    )
    await bad.until(() => bad.closeCode !== null)
    expect(bad.closeCode).toBe(4401)

    const north1 = await Client.connect(north)
    const project = await north1.request<{ id: string }>({ op: 'project.create', name: 'secret' })
    await expect(
      south.request({ op: 'thread.create', projectId: project.id, title: 'peek' }),
    ).rejects.toThrow('That project is gone.')
    expect(south.events().some((e) => e.kind === 'project')).toBe(false)
    north1.close()
    south.close()
  })

  it('shares where people are and when they type', async () => {
    const maya = await Client.connect(await createTeam())
    const jay = await Client.connect(await join(await invite(maya), 'Jay'))
    const project = await maya.request<{ id: string }>({ op: 'project.create', name: 'web' })
    const { thread } = await maya.request<{ thread: { id: string } }>({
      op: 'thread.create',
      projectId: project.id,
      title: 'Card',
    })
    // Jay has the team open on a second device too.
    const jayLaptop = await Client.connect(jay.credentials)
    await jay.request({ op: 'presence', threadId: thread.id, typing: true })
    await maya.until(() =>
      maya
        .events()
        .some(
          (e) =>
            e.kind === 'presence' &&
            e.presence.some(
              (p) =>
                p.memberId === jay.credentials.memberId && p.typing && p.threadId === thread.id,
            ),
        ),
    )
    // Sending from the other device still ends the typing line.
    await jayLaptop.request({ op: 'message.send', threadId: thread.id, text: 'done' })
    await maya.until(() => {
      const last = maya
        .events()
        .filter((e) => e.kind === 'presence')
        .at(-1)
      return (
        last?.kind === 'presence' &&
        last.presence.some((p) => p.memberId === jay.credentials.memberId && !p.typing)
      )
    })
    jayLaptop.close()
    jay.close()
    await maya.until(() => {
      const last = maya
        .events()
        .filter((e) => e.kind === 'presence')
        .at(-1)
      return last?.kind === 'presence' && last.presence.length === 1
    })
    maya.close()
  })

  it('serves a join page for invite links opened in a browser', async () => {
    const maya = await Client.connect(await createTeam())
    const code = await invite(maya)
    const page = await fetch(`${base}/join/${code}`)
    expect(page.status).toBe(200)
    expect(await page.text()).toContain('Join Northwind in Ari')
    expect((await fetch(`${base}/join/${'z'.repeat(43)}`)).status).toBe(404)
    maya.close()
  })

  describe('files', () => {
    const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3])

    async function upload(who: CoworkCredentials, name: string, data: Buffer) {
      const res = await fetch(`${base}${coworkFilesPath(who.teamId)}`, {
        method: 'POST',
        headers: {
          authorization: coworkMemberAuth(who.memberId, who.token),
          [COWORK_FILE_NAME_HEADER]: encodeURIComponent(name),
        },
        body: new Uint8Array(data),
      })
      return { status: res.status, body: (await res.json()) as CoworkFile & { error?: string } }
    }
    const download = (who: CoworkCredentials, teamId: string, fileId: string) =>
      fetch(`${base}${coworkFilesPath(teamId)}/${fileId}`, {
        headers: { authorization: coworkMemberAuth(who.memberId, who.token) },
      })

    async function thread(client: Client): Promise<string> {
      const project = await client.request<{ id: string }>({ op: 'project.create', name: 'web' })
      const made = await client.request<{ thread: { id: string } }>({
        op: 'thread.create',
        projectId: project.id,
        title: 'Pricing',
      })
      return made.thread.id
    }

    it('go out with a message, in order, and only to the team', async () => {
      const maya = await Client.connect(await createTeam())
      const jay = await Client.connect(await join(await invite(maya), 'Jay'))
      const threadId = await thread(maya)
      const picture = await upload(maya.credentials, 'mockup.pdf', PNG)
      expect(picture).toMatchObject({
        status: 201,
        // What it is comes from its bytes, not its name.
        body: { name: 'mockup.pdf', size: PNG.length, image: 'image/png' },
      })
      const brief = await upload(maya.credentials, '..\\..\\Plan résumé.md', Buffer.from('# Plan'))
      expect(brief.body).toMatchObject({ name: 'Plan résumé.md', image: null })

      // Nobody else sees an upload before it is sent.
      const { teamId } = maya.credentials
      expect((await download(jay.credentials, teamId, brief.body.id)).status).toBe(400)

      const files = [brief.body.id, picture.body.id]
      await maya.request({ op: 'message.send', threadId, text: '', files })
      await jay.until(() =>
        jay
          .events()
          .some((e) => e.kind === 'message' && e.message.files?.[1]?.name === 'mockup.pdf'),
      )
      const page = await jay.request<{ messages: { files?: CoworkFile[] }[] }>({
        op: 'messages.page',
        threadId,
      })
      expect(page.messages[0]?.files).toEqual([brief.body, picture.body])

      const got = await download(jay.credentials, teamId, picture.body.id)
      expect(Buffer.from(await got.arrayBuffer())).toEqual(PNG)
      expect(got.headers.get('content-type')).toBe('application/octet-stream')
      expect(got.headers.get('x-content-type-options')).toBe('nosniff')

      const other = await createTeam('Elsewhere', 'Eve')
      expect((await download(other, teamId, picture.body.id)).status).toBe(401)
      expect((await download(other, other.teamId, picture.body.id)).status).toBe(400)
      expect((await fetch(`${base}${coworkFilesPath(teamId)}/${picture.body.id}`)).status).toBe(401)
      maya.close()
      jay.close()
    })

    it('can be sent once, by whoever uploaded them', async () => {
      const maya = await Client.connect(await createTeam())
      const jay = await Client.connect(await join(await invite(maya), 'Jay'))
      const threadId = await thread(maya)
      const { body } = await upload(maya.credentials, 'a.txt', Buffer.from('a'))
      const send: CoworkOp = { op: 'message.send', threadId, text: 'Here', files: [body.id] }
      await expect(jay.request(send)).rejects.toThrow('no longer there')
      await maya.request(send)
      await expect(maya.request(send)).rejects.toThrow('no longer there')
      // A refused message leaves nothing behind.
      const page = await maya.request<{ messages: unknown[] }>({ op: 'messages.page', threadId })
      expect(page.messages).toHaveLength(1)
      await expect(maya.request({ op: 'message.send', threadId, text: '' })).rejects.toThrow(
        'Write something',
      )
      maya.close()
      jay.close()
    })

    it('are refused for a removed member, when empty, and past the team’s space', async () => {
      await server.close()
      await start({ teamStorage: 10 })
      const maya = await Client.connect(await createTeam())
      const jay = await join(await invite(maya), 'Jay')
      expect((await upload(jay, 'a.txt', Buffer.alloc(0))).body.error).toContain('empty')
      expect((await upload(jay, 'a.txt', Buffer.alloc(8))).status).toBe(201)
      expect((await upload(jay, 'b.txt', Buffer.alloc(8))).body.error).toContain('all the space')
      await maya.request({ op: 'member.remove', memberId: jay.memberId })
      expect((await upload(jay, 'c.txt', Buffer.alloc(1))).status).toBe(401)
      maya.close()
    })

    it('get names that are safe to write anywhere', () => {
      expect(coworkFileName('/etc/passwd')).toBe('passwd')
      expect(coworkFileName('..')).toBe('file')
      expect(coworkFileName('')).toBe('file')
      expect(coworkFileName('nul.txt')).toBe('_nul.txt')
      expect(coworkFileName('a<b>:c?.png. ')).toBe('a_b__c_.png')
      expect(coworkFileName('invoice\u202efdp.exe')).toBe('invoicefdp.exe')
      const long = coworkFileName(`${'x'.repeat(400)}.pdf`)
      expect(long).toHaveLength(180)
      expect(long.endsWith('.pdf')).toBe(true)
    })
  })

  describe('profiles', () => {
    const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 7, 7, 7])
    const put = (who: CoworkCredentials, data: Buffer | null) =>
      fetch(`${base}${coworkMyPicturePath(who.teamId)}`, {
        method: data ? 'PUT' : 'DELETE',
        headers: { authorization: coworkMemberAuth(who.memberId, who.token) },
        ...(data ? { body: new Uint8Array(data) } : {}),
      })
    const read = (who: CoworkCredentials, teamId: string, memberId: string) =>
      fetch(`${base}${coworkPicturePath(teamId, memberId)}`, {
        headers: { authorization: coworkMemberAuth(who.memberId, who.token) },
      })

    it('share a picture with the team, and only with the team', async () => {
      const owner = await createTeam()
      const maya = await Client.connect(owner)
      const dev = await join(await invite(maya), 'Dev')
      expect((await put(dev, PNG)).status).toBe(200)
      await maya.until(() =>
        maya
          .events()
          .some((e) => e.kind === 'member' && e.member.id === dev.memberId && !!e.member.picture),
      )
      const res = await read(owner, owner.teamId, dev.memberId)
      expect(res.headers.get('content-type')).toBe('application/octet-stream')
      expect(Buffer.from(await res.arrayBuffer())).toEqual(PNG)

      const stranger = await createTeam('Other', 'Sam')
      expect((await read(stranger, owner.teamId, dev.memberId)).status).toBe(401)
      expect((await read(stranger, stranger.teamId, dev.memberId)).status).toBe(404)
      // Not a picture, an animation, or too large.
      expect((await put(dev, Buffer.from('<svg/>'))).status).toBe(400)
      expect((await put(dev, Buffer.from('GIF89a......'))).status).toBe(400)
      expect((await put(dev, Buffer.concat([PNG, Buffer.alloc(70 * 1024)]))).status).toBe(413)

      expect((await put(dev, null)).status).toBe(200)
      await maya.until(() => {
        const last = maya
          .events()
          .filter((e) => e.kind === 'member')
          .at(-1)
        return last?.kind === 'member' && last.member.picture === null
      })
      maya.close()
    })

    it('count what each person did, by their own day', async () => {
      const owner = await createTeam()
      const maya = await Client.connect(owner)
      const project = await maya.request<{ id: string }>({ op: 'project.create', name: 'web' })
      await maya.request({ op: 'thread.create', projectId: project.id, title: 'One', text: 'Hi' })
      const task = await maya.request<{ id: string }>({
        op: 'task.create',
        projectId: project.id,
        title: 'Ship it',
        assigneeId: owner.memberId,
      })
      await maya.request({ op: 'task.update', taskId: task.id, status: 'done' })
      const days = await maya.request<CoworkActivityDay[]>({
        op: 'member.activity',
        memberId: owner.memberId,
        offset: 0,
      })
      expect(days).toEqual([
        { date: new Date().toISOString().slice(0, 10), messages: 1, agent: 0, tasks: 1 },
      ])
      await expect(
        maya.request({ op: 'member.activity', memberId: 'nobody', offset: 0 }),
      ).rejects.toThrow('no longer in the team')
      maya.close()
    })
  })
})
