import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AddressInfo } from 'node:net'
import { createCoworkServer, type CoworkServer, type CoworkServerOptions } from './server'
import { CoworkStore } from './store'

const AGENT = { name: 'Claude', model: 'Opus 5.5', machine: 'studio' }

function team() {
  const store = new CoworkStore(':memory:')
  const { team, member: maya } = store.createTeam('Northwind', 'Maya')
  const { code } = store.createInvite(team.id, maya.id)
  const jay = store.join(code, 'Jay').member
  const project = store.createProject(team.id, maya.id, { name: 'web', key: 'WEB' })
  const { thread } = store.createThread(team.id, maya.id, { projectId: project.id, title: 'Card' })
  const ask = (by: string, owner: string, kind: 'agent' | 'lead' = 'agent') =>
    store.sendMessage(
      team.id,
      thread.id,
      { kind: 'member', memberId: by },
      'please fix the toggle',
      { ask: [{ ownerId: owner, kind }] },
    ).runs[0]!
  return { store, id: team.id, maya, jay, project, thread, ask }
}

describe('agent runs', () => {
  it('runs from asked to done, and only on its owner’s say', () => {
    const { store, id, maya, jay, thread, ask } = team()
    const run = ask(jay.id, maya.id)
    expect(run).toMatchObject({ status: 'asked', ownerId: maya.id, askedBy: jay.id })

    expect(() => store.claimRun(id, jay.id, run.id, AGENT)).toThrow('belongs to someone else')
    expect(() => store.updateRun(id, maya.id, run.id, { status: 'running' })).toThrow('Claim')
    const answer = () =>
      store.sendMessage(
        id,
        thread.id,
        { kind: 'agent', memberId: maya.id, agent: AGENT },
        'Fixed.',
        { runId: run.id },
      )
    // An answer cannot skip the owner's approval.
    expect(answer).toThrow('not in progress')

    expect(store.claimRun(id, maya.id, run.id, AGENT).run).toMatchObject({
      status: 'running',
      agent: AGENT,
    })
    // A second machine of the same owner loses the race.
    expect(() => store.claimRun(id, maya.id, run.id, AGENT)).toThrow('Another of your machines')
    store.updateRun(id, maya.id, run.id, { activity: 'Running tests' })

    const { message, runs } = answer()
    expect(message.runId).toBe(run.id)
    expect(runs).toEqual([expect.objectContaining({ status: 'done', activity: null })])
    expect(answer).toThrow('not in progress')
    expect(() => store.updateRun(id, maya.id, run.id, { status: 'failed' })).toThrow('finished')
  })

  it('lets the asker or the owner stop a run, and nobody else', () => {
    const { store, id, maya, jay, ask } = team()
    const { code } = store.createInvite(id, maya.id)
    const dev = store.join(code, 'Dev').member
    const run = ask(jay.id, maya.id)
    expect(() => store.stopRun(id, dev.id, run.id)).toThrow('Only the person who asked')
    expect(store.stopRun(id, jay.id, run.id)).toMatchObject({
      status: 'stopped',
      note: 'Stopped by Jay',
    })
  })

  it('keeps Aria on the asker’s own machine', () => {
    const { maya, jay, ask } = team()
    expect(() => ask(jay.id, maya.id, 'lead')).toThrow('on their own machine')
    expect(ask(jay.id, jay.id, 'lead').kind).toBe('lead')
  })

  it('carries a task from to do through review as its agent works', () => {
    const { store, id, maya, jay, project } = team()
    const task = store.createTask(id, maya.id, {
      projectId: project.id,
      title: 'Fix the toggle',
      notes: 'Keyboard too.',
    })
    const started = store.startTask(id, maya.id, task.id, jay.id)
    expect(started.task).toMatchObject({ assigneeId: jay.id, agent: true, status: 'todo' })
    expect(started.message.text).toContain('WEB-1: Fix the toggle')
    expect(started.message.text).toContain('Keyboard too.')
    expect(() => store.startTask(id, maya.id, task.id, jay.id)).toThrow('already on this task')

    const run = started.runs[0]!
    expect(store.claimRun(id, jay.id, run.id, AGENT).task?.status).toBe('in_progress')
    const done = store.sendMessage(
      id,
      run.threadId,
      { kind: 'agent', memberId: jay.id, agent: AGENT },
      'Done.',
      { runId: run.id },
    )
    expect(done.tasks[0]?.status).toBe('review')
  })

  it('leaves a task where a person put it', () => {
    const { store, id, maya, project } = team()
    const task = store.createTask(id, maya.id, { projectId: project.id, title: 'Copy' })
    const run = store.startTask(id, maya.id, task.id, maya.id).runs[0]!
    store.updateTask(id, task.id, { status: 'done' })
    expect(store.claimRun(id, maya.id, run.id, AGENT).task).toBeNull()
    expect(store.task(id, task.id).status).toBe('done')
  })

  it('puts a plan on the board once, dropping people who left', () => {
    const { store, id, maya, jay, thread, ask } = team()
    const run = ask(maya.id, maya.id, 'lead')
    store.claimRun(id, maya.id, run.id, { name: 'Aria' })
    const { message } = store.sendMessage(
      id,
      thread.id,
      { kind: 'agent', memberId: maya.id, agent: { name: 'Aria' } },
      'Two parts.',
      {
        runId: run.id,
        plan: [
          { title: 'Build it', assigneeId: maya.id, agent: true },
          { title: 'Write it up', assigneeId: jay.id, agent: true },
        ],
      },
    )
    store.removeMember(id, maya.id, jay.id)
    const { tasks } = store.addPlan(id, maya.id, message.id)
    expect(tasks).toEqual([
      expect.objectContaining({ title: 'Build it', assigneeId: maya.id, agent: true, number: 1 }),
      expect.objectContaining({ title: 'Write it up', assigneeId: null, agent: false, number: 2 }),
    ])
    // They stay with the discussion they came from.
    expect(tasks.map((task) => task.threadId)).toEqual([thread.id, thread.id])
    expect(() => store.addPlan(id, maya.id, message.id)).toThrow('already on the board')
  })

  it('lets an owner hand the team over', () => {
    const { store, id, maya, jay } = team()
    expect(() => store.setRole(id, jay.id, jay.id, 'owner')).toThrow('Only a team owner')
    expect(() => store.setRole(id, maya.id, maya.id, 'member')).toThrow('at least one owner')
    store.setRole(id, maya.id, jay.id, 'owner')
    store.removeMember(id, maya.id, maya.id)
    expect(store.members(id).map((member) => member.name)).toEqual(['Jay'])
  })
})

describe('GitHub sign-in', () => {
  let server: CoworkServer | null = null
  let base = ''
  afterEach(async () => {
    await server?.close()
    server = null
  })

  async function start(options: Partial<CoworkServerOptions>) {
    server = createCoworkServer({ database: ':memory:', ...options })
    await new Promise<void>((resolve) => server!.http.listen(0, '127.0.0.1', resolve))
    base = `http://127.0.0.1:${String((server.http.address() as AddressInfo).port)}`
  }
  async function call(method: string, path: string, body?: unknown, session?: string) {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(session ? { authorization: `Bearer ${session}` } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    })
    return { status: res.status, body: (await res.json()) as Record<string, unknown> }
  }

  it('signs in, then opens the same team on a second machine', async () => {
    let clock = 1_000_000
    let approved = false
    const github = vi.fn((url: string) => {
      const body = url.endsWith('/device/code')
        ? {
            device_code: 'device',
            user_code: 'ABCD-1234',
            verification_uri: 'https://github.com/login/device',
            expires_in: 900,
            interval: 5,
          }
        : url.endsWith('/access_token')
          ? approved
            ? { access_token: 'gho_x' }
            : { error: 'authorization_pending' }
          : { id: 42, login: 'maya' }
      return Promise.resolve(new Response(JSON.stringify(body)))
    })
    await start({
      githubClientId: 'client',
      now: () => clock,
      fetch: github as unknown as typeof fetch,
    })
    expect((await call('GET', '/v1/health')).body.signIn).toBe('github')
    expect((await call('POST', '/v1/teams', { team: 'North', name: 'Maya' })).status).toBe(401)

    const signIn = async () => {
      const flow = String((await call('POST', '/v1/auth/github')).body.flow)
      const poll = () => call('POST', `/v1/auth/github/${flow}`)
      clock += 6000
      return poll
    }
    const poll = await signIn()
    expect((await poll()).body).toEqual({ status: 'pending' })
    approved = true
    // Polling faster than GitHub allows answers here without another call.
    const calls = github.mock.calls.length
    expect((await poll()).body).toEqual({ status: 'pending' })
    expect(github.mock.calls.length).toBe(calls)
    clock += 6000
    const first = (await poll()).body
    expect(first).toMatchObject({ status: 'signed-in', login: 'maya' })

    const created = await call(
      'POST',
      '/v1/teams',
      { team: 'North', name: 'Maya' },
      String(first.session),
    )
    expect(created.status).toBe(201)

    const second = String((await (await signIn())()).body.session)
    const mine = await call('GET', '/v1/me/teams', undefined, second)
    expect(mine.body.teams).toEqual([
      { teamId: created.body.teamId, teamName: 'North', members: 1 },
    ])
    const opened = await call(
      'POST',
      `/v1/me/teams/${String(created.body.teamId)}`,
      undefined,
      second,
    )
    // Same person, their own token for this machine.
    expect(opened.body.memberId).toBe(created.body.memberId)
    expect(opened.body.token).not.toBe(created.body.token)
    expect(server!.store.members(String(created.body.teamId))).toHaveLength(1)
  })

  it('slows down an address that asks too often', async () => {
    await start({})
    let last = 0
    for (let i = 0; i < 61; i++) last = (await call('GET', `/v1/invites/${'x'.repeat(43)}`)).status
    expect(last).toBe(429)
    expect((await call('GET', '/v1/health')).status).toBe(200)
  })
})
