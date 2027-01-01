// @vitest-environment node
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { MachineMemory } from './machine-memory'
import { useTempDirs } from './testing/temp-dirs'

const tempDir = useTempDirs()
const LIST = { op: 'session.list' } as const
const page = (sessionId: string) =>
  ({ op: 'session.desktop.snapshot', sessionId, limit: 40 }) as const
const details = (sessionId: string) => ({ op: 'session.desktop.get', sessionId }) as const
const saved = (...messages: string[]) => ({ seq: 9, from: 2, messages, controls: [] })
const LATER = Date.now() + 60_000

/** A memory, what a fresh start reads from its folder, and that folder. */
function setup() {
  const dir = join(tempDir('ari-memory-'), 'memory')
  const memory = new MachineMemory(dir)
  const files = (): string[] =>
    existsSync(dir)
      ? readdirSync(dir, { recursive: true, withFileTypes: true })
          .filter((entry) => entry.isFile())
          .map((entry) => join(entry.parentPath, entry.name))
      : []
  /** Resolves once everything noted so far is on disk. */
  const written = () => memory.keepOnly(['box', 'other'])
  return { dir, memory, files, written, restarted: () => new MachineMemory(dir) }
}

it('answers after a restart as the computer last did, and only for the same host', async () => {
  const { memory, restarted, written } = setup()
  memory.note('box', 'host-1', LIST, [{ id: 'old' }], 1)
  memory.note('box', 'host-1', LIST, [{ id: 'new' }], 2)
  expect(await memory.recall('box', 'host-1', LIST)).toEqual([{ id: 'new' }])
  await written()
  expect(await restarted().recall('box', 'host-1', LIST)).toEqual([{ id: 'new' }])
  expect(await restarted().recall('box', 'host-2', LIST)).toBeNull()
  expect(await restarted().recall('other', 'host-1', LIST)).toBeNull()
})

it('keeps lists and chats, and nothing else that was read', async () => {
  const { files, memory, written } = setup()
  memory.note('box', 'host', { op: 'files.read', sessionId: 's', path: 'a.txt' }, { a: 1 }, 1)
  memory.note('box', 'host', { op: 'terminal.read', terminalId: 't' } as never, { data: 'x' }, 1)
  memory.note('box', 'host', { ...page('s'), limit: 0 }, saved(), 1)
  memory.note('box', 'host', { ...page('s'), before: 2 }, saved('"older"'), 1)
  await written()
  expect(files()).toEqual([])
  memory.note('box', 'host', page('s'), saved('"newest"'), 1)
  await written()
  expect(files()).toHaveLength(1)
})

it('writes the newest answer also when something has the old one open', async () => {
  const { files, memory, restarted, written } = setup()
  memory.note('box', 'host', LIST, [{ id: 'old' }], 1)
  await written()
  // Windows refuses to replace a file while it is read.
  const reader = await open(files()[0]!)
  memory.note('box', 'host', LIST, [{ id: 'new' }], 2)
  setTimeout(() => void reader.close(), 60)
  await written()
  expect(await restarted().recall('box', 'host', LIST)).toEqual([{ id: 'new' }])
})

it('ignores a damaged file and writes it again', async () => {
  const { files, memory, restarted, written } = setup()
  memory.note('box', 'host', LIST, [{ id: 's' }], 1)
  await written()
  writeFileSync(files()[0]!, readFileSync(files()[0]!, 'utf8').slice(0, 20))
  const after = restarted()
  expect(await after.recall('box', 'host', LIST)).toBeNull()
  after.note('box', 'host', LIST, [{ id: 's' }], 2)
  await after.keepOnly(['box'])
  expect(await restarted().recall('box', 'host', LIST)).toEqual([{ id: 's' }])
})

it('keeps the newest 200 sessions in the order of the computer', async () => {
  const { memory } = setup()
  const rows = Array.from({ length: 230 }, (_, index) => ({ id: `s${index}`, updatedAt: index }))
  memory.note('box', 'host', LIST, rows, 1)
  expect(await memory.recall('box', 'host', LIST)).toEqual(rows.slice(30))
})

it('keeps the end of a long chat and says how much is before it', async () => {
  const { memory } = setup()
  const message = (name: string) => JSON.stringify(name.padEnd(400_000, '.'))
  const controls = Array.from({ length: 3 }, (_, index) => ({
    json: `${index}`.padEnd(300_000),
    anchor: null,
  }))
  memory.note('box', 'host', page('s'), { ...saved(...'abcd'.split('').map(message)), controls }, 1)
  expect(await memory.recall('box', 'host', page('s'))).toEqual({
    seq: 9,
    from: 4,
    messages: [message('c'), message('d')],
    controls: [controls[2]],
  })
})

it('drops a chat that was deleted there, but not one newer than the list', async () => {
  const { files, memory, written } = setup()
  for (const id of ['kept', 'deleted']) {
    memory.note('box', 'host', page(id), saved('"text"'), 1)
    memory.note('box', 'host', details(id), { session: { id } }, 1)
  }
  await written()
  memory.note('box', 'host', LIST, [{ id: 'kept' }], 1)
  await written()
  expect(files()).toHaveLength(5)
  memory.note('box', 'host', LIST, [{ id: 'kept' }], LATER)
  await written()
  expect(files()).toHaveLength(3)
  expect(await memory.recall('box', 'host', page('deleted'))).toBeNull()
  expect(await memory.recall('box', 'host', details('kept'))).toEqual({ session: { id: 'kept' } })
})

it('keeps the 50 chats that were read last', async () => {
  const { files, memory, written } = setup()
  for (let index = 0; index < 53; index++) {
    memory.note('box', 'host', page(`s${index}`), saved('"text"'), 1)
    await written()
    // Files written within one tick of the clock have no order.
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  expect(files()).toHaveLength(50)
  expect(await memory.recall('box', 'host', page('s2'))).toBeNull()
  expect(await memory.recall('box', 'host', page('s3'))).not.toBeNull()
})

it('leaves nothing of a computer that is forgotten, also not what was being written', async () => {
  const { files, memory, written } = setup()
  memory.note('other', 'host', LIST, [], 1)
  memory.note('box', 'host', LIST, [], 1)
  memory.note('box', 'host', page('s'), saved('"text"'), 1)
  await memory.forget('box')
  await written()
  expect(files()).toHaveLength(1)
  expect(await memory.recall('box', 'host', LIST)).toBeNull()
  // A computer that was removed while Ari could not clean up.
  await memory.keepOnly(['box'])
  expect(files()).toEqual([])
})
