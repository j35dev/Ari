import { mkdir, mkdtemp, rm, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { DriverKind } from '@ari/contracts/common'
import type { MessagePart } from '@ari/contracts/message'
import {
  MAX_REMOTE_SHARED_FILE_BYTES,
  REMOTE_SHARED_FILE_PIECE_BYTES,
  remoteQuerySchema,
  remoteSharedFileSchema,
  type RemoteSharedFile,
} from '@ari/contracts/remote'
import { SessionStore } from '@ari/engine/session-store'
import type { RemoteCaller } from '@ari/remote-gateway/host'
import { PairingService } from '@ari/remote-gateway/pairing'
import { createRemoteHost, type RemoteHostDeps } from './remote-host'

const PHONE: RemoteCaller = { deviceId: 'dev_phone', projectIds: ['proj_1'] }
const STRANGER: RemoteCaller = { deviceId: 'dev_other', projectIds: ['proj_2'] }

let root: string
let workspace: string
let store: SessionStore

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'ari-shared-file-'))
  workspace = join(root, 'work')
  await mkdir(workspace)
  store = new SessionStore({ storage: 'jsonl', rootDir: join(root, 'journal') })
  for (const id of ['sess_a', 'sess_b', 'sess_there'])
    await store.append(id, {
      type: 'session.created',
      session: {
        id,
        projectId: 'proj_1',
        title: id,
        driverKind: 'claude',
        modelId: null,
        permissionMode: 'ask',
        status: 'idle',
        ...(id === 'sess_there' ? { machine: { id: 'machine', name: 'sandbox' } } : {}),
        createdAt: 1,
        updatedAt: 1,
      },
    })
})
afterEach(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }))

async function reply(text: string, sessionId = 'sess_a'): Promise<void> {
  await store.append(sessionId, {
    type: 'assistant.parts.appended',
    messageId: `m${Math.random()}`,
    parts: [{ type: 'text', text }],
  })
}
const share = (...paths: string[]): Promise<void> =>
  reply(`Here:\n\n\`\`\`ari-file\n${paths.join('\n')}\n\`\`\`\n`)

async function read(
  path: string,
  {
    offset,
    sessionId = 'sess_a',
    caller = PHONE,
  }: {
    offset?: number
    sessionId?: string
    caller?: RemoteCaller
  } = {},
): Promise<RemoteSharedFile | null> {
  const host = createRemoteHost({
    engine: { workspace: async () => workspace } as unknown as RemoteHostDeps['engine'],
    store,
    driverKinds: ['claude'] as DriverKind[],
    defaultPermissionMode: () => 'ask',
    defaultDriverKind: () => 'claude',
    hasProject: async () => true,
    listProjects: async () => [{ id: 'proj_1', name: 'Ari' }],
    listModels: async () => [],
    pairing: new PairingService(),
    mintSessionId: () => 'sess_new',
  })
  const { op, ...params } = remoteQuerySchema.parse({
    op: 'sharedFile.read',
    sessionId,
    path,
    ...(offset === undefined ? {} : { offset }),
  })
  const result = await host.query(caller, op, params)
  return result === null ? null : remoteSharedFileSchema.parse(result)
}

describe('opening a shared file on a phone', () => {
  it('sends a file a reply shared', async () => {
    await writeFile(join(workspace, 'notes.md'), '# Plan')
    await share('notes.md')
    const result = await read('notes.md')
    expect(result).toMatchObject({
      file: { name: 'notes.md', mimeType: 'text/markdown', size: 6, offset: 0, nextOffset: null },
      error: null,
    })
    expect(Buffer.from(result!.file!.dataBase64, 'base64').toString()).toBe('# Plan')
  })

  it('sends no file of this PC for a path that an agent on another machine shared', async () => {
    const own = join(workspace, 'notes.md')
    await writeFile(own, '# Plan')
    await reply(`\`\`\`ari-file\n${own}\n\`\`\``, 'sess_there')
    expect(await read(own, { sessionId: 'sess_there' })).toEqual({
      file: null,
      error: 'This file is on sandbox.',
    })
  })

  it('sends a file whose share block was streamed in pieces', async () => {
    await writeFile(join(workspace, 'notes.md'), '# Plan')
    const stream = async (...parts: MessagePart[]): Promise<void> => {
      for (const part of parts)
        await store.append('sess_a', {
          type: 'assistant.parts.appended',
          messageId: 'm_live',
          parts: [part],
        })
    }
    const text = (value: string): MessagePart => ({ type: 'text', text: value })
    await stream(text('Here:\n\n``'), text('`ari-file\nno'), text('tes.md\n'))
    // Still being written: the block has not closed, so nothing is shared yet.
    expect(await read('notes.md')).toMatchObject({ file: null })
    await stream(text('```\n\nDone.'))
    expect(await read('notes.md')).toMatchObject({ file: { name: 'notes.md' }, error: null })
    expect(await read('no')).toMatchObject({ file: null })
  })

  it('never joins text across what stands between', async () => {
    await writeFile(join(workspace, 'secret.txt'), 'private')
    await store.append('sess_a', {
      type: 'assistant.parts.appended',
      messageId: 'm_apart',
      parts: [
        { type: 'text', text: '```ari-file\n' },
        { type: 'thinking', text: 'Hm.' },
        { type: 'text', text: 'secret.txt\n```' },
      ],
    })
    expect(await read('secret.txt')).toMatchObject({ file: null })
  })

  it('sends a file outside the workspace when the reply gave its full path', async () => {
    const path = join(root, 'shot.png')
    await writeFile(path, 'png')
    await reply(`\`\`\`ari-file\n${JSON.stringify({ path, title: 'Shot' })}\n\`\`\``)
    expect(await read(path)).toMatchObject({ file: { mimeType: 'image/png' } })
  })

  it('sends a large file in pieces that join back together', async () => {
    const bytes = Buffer.alloc(REMOTE_SHARED_FILE_PIECE_BYTES * 2 + 5, 'abcdefg')
    await writeFile(join(workspace, 'big.pdf'), bytes)
    await share('big.pdf')
    let text = ''
    let pieces = 0
    for (let offset: number | null = 0; offset !== null; pieces++) {
      const file: NonNullable<RemoteSharedFile['file']> = (await read('big.pdf', { offset }))!.file!
      text += file.dataBase64
      offset = file.nextOffset
    }
    expect(pieces).toBe(3)
    expect(Buffer.from(text, 'base64').equals(bytes)).toBe(true)
  })

  it('sends an empty file as one empty piece', async () => {
    await writeFile(join(workspace, 'empty.txt'), '')
    await share('empty.txt')
    expect(await read('empty.txt')).toMatchObject({ file: { size: 0, nextOffset: null } })
  })

  it('refuses any path the chat did not share', async () => {
    await writeFile(join(workspace, 'secret.txt'), 'private')
    await share('notes.md')
    await reply('Look at secret.txt, or `ari-file` of secret.txt')
    await store.append('sess_a', {
      type: 'user.message.added',
      message: {
        id: 'u1',
        sessionId: 'sess_a',
        turnId: null,
        role: 'user',
        parts: [{ type: 'text', text: '```ari-file\nsecret.txt\n```' }],
        createdAt: 1,
      },
    })
    for (const path of ['secret.txt', './notes.md', join(workspace, 'secret.txt')])
      expect(await read(path)).toMatchObject({
        file: null,
        error: expect.stringContaining('not shared'),
      })
  })

  it('refuses a file shared in another chat, and a device that cannot open the chat', async () => {
    await writeFile(join(workspace, 'notes.md'), 'x')
    await share('notes.md')
    expect(await read('notes.md', { sessionId: 'sess_b' })).toMatchObject({ file: null })
    expect(await read('notes.md', { caller: STRANGER })).toBeNull()
  })

  it('says why a folder, a missing, a secret or a huge file does not open', async () => {
    await mkdir(join(workspace, 'folder'))
    await writeFile(join(workspace, '.env'), 'KEY=1')
    await writeFile(join(workspace, 'huge.mp4'), '')
    await truncate(join(workspace, 'huge.mp4'), MAX_REMOTE_SHARED_FILE_BYTES + 1)
    await share('folder', 'gone.md', '.env', 'huge.mp4')
    const errors = []
    for (const path of ['folder', 'gone.md', '.env', 'huge.mp4'])
      errors.push((await read(path))?.error)
    expect(errors).toEqual([
      expect.stringContaining('folder'),
      expect.stringContaining('no longer'),
      expect.stringContaining('passwords'),
      expect.stringContaining('too large'),
    ])
  })
})
