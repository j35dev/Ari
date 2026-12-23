import { mkdir, mkdtemp, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { isChatProjectId, LOOSE_PROJECT_ID } from '@ari/contracts/loose'
import { ProjectStore } from '@ari/engine/projects'
import { ChatFolders, chatRoots, withChatFolder } from './chat-folders'

let dir: string
let roots: string[]
let chats: ChatFolders

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'ari-chats-')))
  roots = chatRoots({
    documents: join(dir, 'OneDrive', 'Documents'),
    home: dir,
    userData: join(dir, 'data'),
  })
  chats = new ChatFolders(() => roots)
})
afterEach(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }))

const exists = (path: string) =>
  stat(path).then(
    () => true,
    () => false,
  )

describe('chat folders', () => {
  it('makes one dated folder per chat in Documents and finds it again by id alone', async () => {
    const chat = await chats.create(new Date(2026, 11, 23))
    expect(chat.projectId).toMatch(/^chat_2026-12-23-[a-z0-9]{4}$/)
    expect(isChatProjectId(chat.projectId)).toBe(true)
    expect(chat.path).toBe(
      join(dir, 'OneDrive', 'Documents', 'Ari', 'Chats', chat.projectId.slice(5)),
    )

    const afterRestart = new ProjectStore({
      dir: join(dir, 'data'),
      hidden: (id) => new ChatFolders(() => roots).resolve(id),
    })
    expect(await afterRestart.load()).toEqual([])
    expect(afterRestart.get(chat.projectId)).toMatchObject({ path: chat.path, status: 'ok' })
  })

  it('keeps finding a chat after Documents moves', async () => {
    const chat = await chats.create()
    roots = chatRoots({ documents: join(dir, 'Documents'), home: dir, userData: join(dir, 'data') })
    expect(chats.resolve(chat.projectId)?.path).toBe(chat.path)
  })

  it('uses the next place when Documents cannot be written', async () => {
    await writeFile(join(dir, 'OneDrive'), 'not a folder')
    const chat = await chats.create()
    expect(chat.path.startsWith(join(dir, 'Documents', 'Ari', 'Chats'))).toBe(true)
  })

  it('never resolves an id that names something else', () => {
    for (const id of ['chat_..', 'chat_a/b', LOOSE_PROJECT_ID, 'proj_1'])
      expect(chats.resolve(id)).toBeNull()
  })

  it('makes a tidied-away folder again, and removes only an empty one', async () => {
    const chat = await chats.create()
    await rm(chat.path, { recursive: true })
    expect(await chats.ensure(chat.projectId)).toBe(chat.path)
    await writeFile(join(chat.path, 'notes.txt'), 'keep')
    await chats.removeEmpty(chat.projectId)
    expect(await exists(chat.path)).toBe(true)
    await rm(join(chat.path, 'notes.txt'))
    await chats.removeEmpty(chat.projectId)
    expect(await exists(chat.path)).toBe(false)
  })

  it('leaves no folder behind when the chat could not be created', async () => {
    let made = ''
    await expect(
      withChatFolder(chats, LOOSE_PROJECT_ID, async (projectId) => {
        made = chats.resolve(projectId)!.path
        throw new Error('refused')
      }),
    ).rejects.toThrow('refused')
    expect(made).not.toBe('')
    expect(await exists(made)).toBe(false)
  })

  it('passes a real project straight through', async () => {
    await mkdir(join(dir, 'x'))
    expect(await withChatFolder(chats, 'proj_1', async (id) => id)).toBe('proj_1')
    expect(chats.existingRoots()).toEqual([])
  })
})
