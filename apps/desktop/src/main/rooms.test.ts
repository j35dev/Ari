// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { ROOMS_PATH } from '@ari/contracts/rooms'
import { createRemoteGateway } from '@ari/remote-gateway/gateway'
import { afterEach, expect, test } from 'vitest'
import { RoomsService } from './rooms'

const cleanup: (() => void | Promise<void>)[] = []
const git = (path: string, ...args: string[]) =>
  execFileSync('git', args, {
    cwd: path,
    encoding: 'utf8',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()

afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close()
})

test('four desktops share immutable drafts, messages and accepted Git revisions', async () => {
  const parent = await realpath(tmpdir())
  const root = await mkdtemp(join(parent, 'ari-rooms-test-'))
  cleanup.push(async () => {
    const target = await realpath(root)
    if (!/^ari-rooms-test-[a-z0-9]+$/i.test(relative(parent, target)))
      throw new Error('Unexpected test fixture path')
    await rm(target, { recursive: true, force: true })
  })
  const source = join(root, 'source')
  await mkdir(source)
  git(source, 'init')
  await writeFile(join(source, 'old-history.txt'), 'An older revision\n')
  git(source, 'add', 'old-history.txt')
  git(source, '-c', 'user.name=Test', '-c', 'user.email=test@ari.local', 'commit', '-m', 'older')
  const older = git(source, 'rev-parse', 'HEAD')
  git(source, 'rm', 'old-history.txt')
  await writeFile(join(source, 'README.md'), 'Base\n')
  git(source, 'add', 'README.md')
  git(source, '-c', 'user.name=Test', '-c', 'user.email=test@ari.local', 'commit', '-m', 'base')
  const base = git(source, 'rev-parse', 'HEAD')
  await writeFile(join(source, 'local-only.txt'), 'Untracked host file\n')
  let origin: string | null = null
  const workspaces = new Map<string, string>()
  function desktop(name: string, path: string) {
    const paths = new Map([['project', path]])
    const rooms = new RoomsService({
      dir: join(root, `state-${name}`),
      allowLoopback: true,
      project: async (id) => ({ path: paths.get(id)!, name: 'Project' }),
      registerProject: async (folder) => {
        paths.set('downloaded', folder)
        return 'downloaded'
      },
      origin: async () => origin,
      activity: async () => 'working',
      protect: (value) => Buffer.from(value).toString('base64'),
      unprotect: (value) => Buffer.from(value, 'base64').toString(),
      createAgent: async ({ base: revision, projectId }) => {
        const id = randomUUID()
        const workspace = join(root, `agent-${id}`)
        git(paths.get(projectId)!, 'worktree', 'add', '--detach', workspace, revision)
        workspaces.set(id, workspace)
        return id
      },
      startAgent: async () => undefined,
      workspace: async (sessionId) => ({ path: workspaces.get(sessionId)!, idle: true }),
    })
    cleanup.push(() => rooms.dispose())
    return rooms
  }

  const host = desktop('host', source)
  const gateway = await createRemoteGateway({
    port: 0,
    allowedOrigins: [],
    roomEndpoint: { path: ROOMS_PATH, handle: (req, res) => host.host.handle(req, res) },
    host: {
      capabilities: () => [],
      listSessions: async () => [],
      listProjects: async () => [],
      getSession: async () => undefined,
      replay: async () => undefined,
      execute: async () => ({ ok: false, code: 'unsupported', message: 'No desktop operations' }),
      query: async () => undefined,
      subscribe: () => () => undefined,
    },
  })
  cleanup.push(() => gateway.close())
  origin = gateway.origin
  const established = await host.create('project', 'Release room', 'Host')
  const id = established.link.id
  const denied = await fetch(`${origin}${ROOMS_PATH}`, {
    method: 'POST',
    headers: {
      origin: 'https://foreign.example',
      'content-type': 'application/json',
      'x-ari-room': id,
    },
    body: JSON.stringify({ op: 'snapshot' }),
  })
  expect(denied.status).toBe(403)
  const guests = await Promise.all(
    ['Fran', 'Phil', 'Sam'].map(async (name) => {
      const downloaded = name === 'Sam'
      const path = downloaded ? join(root, `state-${name}`, 'projects', id) : join(root, name)
      if (!downloaded) git(root, 'clone', '--no-hardlinks', source, path)
      const service = desktop(name, path)
      const invitation = (await host.invite(id)).invite
      const view = await service.join(downloaded ? undefined : 'project', invitation, name)
      return { name, path, service, view, invitation }
    }),
  )
  const [first, second, third] = guests as [
    (typeof guests)[number],
    (typeof guests)[number],
    (typeof guests)[number],
  ]
  expect((await host.view(id)).room?.members).toHaveLength(4)
  expect(git(third.path, 'rev-parse', 'HEAD')).toBe(base)
  expect(() => git(third.path, 'cat-file', '-e', older)).toThrow()
  await expect(readFile(join(third.path, 'local-only.txt'))).rejects.toMatchObject({
    code: 'ENOENT',
  })
  const bystander = desktop('bystander', third.path)
  await expect(bystander.join('project', first.invitation, 'Uninvited')).rejects.toThrow(
    'already been used',
  )

  const task = async (title: string) =>
    (
      await host.command(id, {
        op: 'task.create',
        requestId: randomUUID(),
        title,
        brief: 'Make the project better.',
      })
    ).room!.tasks.at(-1)!
  const api = await task('API')
  const ui = await task('UI')
  const claim = { op: 'task.claim' as const, taskId: api.id, requestId: randomUUID() }
  const otherClaim = { ...claim, requestId: randomUUID() }
  const race = await Promise.allSettled([
    first.service.command(id, claim),
    third.service.command(id, otherClaim),
  ])
  expect(race.filter((row) => row.status === 'fulfilled')).toHaveLength(1)
  const owner = race[0]?.status === 'fulfilled' ? first : third
  await owner.service.command(id, owner === first ? claim : otherClaim)
  await host.command(id, {
    op: 'task.assign',
    requestId: randomUUID(),
    taskId: ui.id,
    memberId: second.view.link.memberId,
  })
  await second.service.command(id, {
    op: 'task.edit',
    requestId: randomUUID(),
    taskId: ui.id,
    title: 'UI changes',
    brief: 'Use the new API',
  })

  const firstAgent = await owner.service.start(id, api.id, 'claude', null)
  await owner.service.view(id)
  expect((await host.view(id)).room?.tasks.find((entry) => entry.id === api.id)?.activity).toBe(
    'working',
  )
  const firstWorkspace = workspaces.get(firstAgent.sessionId)!
  await writeFile(join(firstWorkspace, 'api.ts'), 'export const api = 1\n')
  const asset = Buffer.from([0, 1, 2, 255, 34])
  await writeFile(join(firstWorkspace, 'asset.bin'), asset)
  const firstPreview = await owner.service.prepare(id, api.id, 'Add API')
  expect(firstPreview.files).toContain('api.ts')
  const draft = (await owner.service.publish(id, firstPreview.previewId)).room!.drafts.at(-1)!
  const alternate = owner === first ? third : first
  const alternateTask = await task('Alternate API')
  await alternate.service.command(id, {
    op: 'task.claim',
    requestId: randomUUID(),
    taskId: alternateTask.id,
  })
  const alternateAgent = await alternate.service.start(id, alternateTask.id, 'codex', null)
  await writeFile(
    join(workspaces.get(alternateAgent.sessionId)!, 'api.ts'),
    'export const api = 42\n',
  )
  const alternatePreview = await alternate.service.prepare(id, alternateTask.id, 'Alternate API')
  const conflicting = (
    await alternate.service.publish(id, alternatePreview.previewId)
  ).room!.drafts.at(-1)!
  await writeFile(join(firstWorkspace, 'api.ts'), 'export const api = 99\n')
  const note = {
    op: 'message' as const,
    requestId: randomUUID(),
    text: 'Build on the API',
    toTaskId: ui.id,
    draftId: draft.id,
  }
  await owner.service.agentControl(firstAgent.sessionId, note)
  await owner.service.agentControl(firstAgent.sessionId, note)

  const secondAgent = await second.service.start(id, ui.id, 'opencode', null, draft.id)
  const secondWorkspace = workspaces.get(secondAgent.sessionId)!
  expect(git(secondWorkspace, 'rev-parse', 'HEAD')).toBe(draft.commit)
  expect((await readFile(join(secondWorkspace, 'api.ts'), 'utf8')).trim()).toBe(
    'export const api = 1',
  )
  expect(await readFile(join(secondWorkspace, 'asset.bin'))).toEqual(asset)
  expect(await second.service.agentControl(secondAgent.sessionId, { op: 'inbox' })).toMatchObject({
    messages: [
      {
        text: note.text,
        memberId: owner.view.link.memberId,
        agentTaskId: api.id,
        draftId: draft.id,
      },
    ],
  })
  await second.service.agentControl(secondAgent.sessionId, {
    op: 'message',
    requestId: randomUUID(),
    text: 'UI is ready',
    toTaskId: api.id,
  })
  const inbox = await owner.service.agentControl(firstAgent.sessionId, { op: 'inbox' })
  expect(inbox).toMatchObject({
    messages: [{ text: note.text }, { text: 'UI is ready', agentTaskId: ui.id }],
  })
  await writeFile(join(secondWorkspace, 'ui.ts'), 'export const ui = 2\n')
  const updated = (
    await second.service.publish(id, (await second.service.prepare(id, ui.id, 'Add UI')).previewId)
  ).room!.drafts.at(-1)!
  const review = await host.review(id, updated.id)
  expect(review.includes).toEqual([draft.id])
  expect(review.diff).toContain('ui.ts')
  const merged = (
    await host.command(id, {
      op: 'draft.accept',
      requestId: randomUUID(),
      draftId: updated.id,
      expectedHead: review.head,
    })
  ).room!
  expect(merged.head).not.toBe(base)
  expect(merged.tasks.map((entry) => entry.status)).toEqual(['accepted', 'accepted', 'review'])
  const conflictReview = await host.review(id, conflicting.id)
  expect(conflictReview).toMatchObject({ head: merged.head, conflicts: true })
  expect(conflictReview.diff).toContain('export const api = 42')
  await expect(
    host.command(id, {
      op: 'draft.accept',
      requestId: randomUUID(),
      draftId: conflicting.id,
      expectedHead: merged.head,
    }),
  ).rejects.toThrow('conflicts')
  await host.command(id, {
    op: 'draft.requestChanges',
    requestId: randomUUID(),
    draftId: conflicting.id,
    text: 'Use the accepted API contract',
  })
  expect(
    (await alternate.service.view(id)).room?.drafts.find((entry) => entry.id === conflicting.id)
      ?.state,
  ).toBe('changes_requested')
  expect(
    await alternate.service.agentControl(alternateAgent.sessionId, { op: 'inbox' }),
  ).toMatchObject({
    messages: expect.arrayContaining([
      expect.objectContaining({ kind: 'changes_requested', text: 'Use the accepted API contract' }),
    ]),
  })
  const alternatePath = workspaces.get(alternateAgent.sessionId)!
  await rm(join(alternatePath, 'api.ts'))
  await writeFile(join(alternatePath, 'helper.ts'), 'export const helper = 1\n')
  const corrected = await alternate.service.prepare(id, alternateTask.id, 'Corrected API')
  const revisions = (await alternate.service.publish(id, corrected.previewId)).room!.drafts
  expect(revisions.find((entry) => entry.id === conflicting.id)?.state).toBe('superseded')
  const replacement = revisions.at(-1)!
  await alternate.service.command(id, {
    op: 'draft.withdraw',
    requestId: randomUUID(),
    draftId: replacement.id,
  })
  expect(
    (await host.view(id)).room?.drafts.find((entry) => entry.id === replacement.id)?.state,
  ).toBe('withdrawn')
  await expect(
    host.command(id, {
      op: 'draft.accept',
      requestId: randomUUID(),
      draftId: draft.id,
      expectedHead: base,
    }),
  ).rejects.toThrow('changed')
  for (const guest of guests) {
    const synced = await guest.service.view(id)
    expect(synced).toMatchObject({ localHead: merged.head, error: null })
    expect(git(guest.path, 'rev-parse', 'HEAD')).toBe(base)
    expect(git(guest.path, 'show', `refs/ari-room/rooms/${id}:ui.ts`)).toBe('export const ui = 2')
  }
  const checkout = await third.service.checkout(id)
  expect(git(checkout.path, 'rev-parse', 'HEAD')).toBe(merged.head)
  await writeFile(join(checkout.path, 'notes.txt'), 'Keep local edits')
  expect((await third.service.checkout(id)).path).toBe(checkout.path)
  expect(await readFile(join(checkout.path, 'notes.txt'), 'utf8')).toBe('Keep local edits')
  expect(await readFile(join(firstWorkspace, 'api.ts'), 'utf8')).toBe('export const api = 99\n')
  await expect(owner.service.advance(id, api.id)).rejects.toThrow('local changes')
  const restarted = desktop('Phil', second.path)
  expect(await restarted.view(id)).toMatchObject({ localHead: merged.head, error: null })

  await host.command(id, {
    op: 'member.revoke',
    requestId: randomUUID(),
    memberId: third.view.link.memberId,
  })
  expect(await third.service.view(id)).toMatchObject({
    room: null,
    error: 'Your access to this room has ended.',
  })
  await expect(
    third.service.command(id, { op: 'message', requestId: randomUUID(), text: 'Still here' }),
  ).rejects.toThrow('access')
  await host.close(id)
  expect(await second.service.view(id)).toMatchObject({
    room: null,
    error: 'The host closed this room.',
  })
  await expect(second.service.leave(id)).resolves.toEqual({ left: true })
}, 90_000)
