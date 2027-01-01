import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import {
  CHIEF_AGENTS_DEFAULT,
  chiefBrainSchema,
  chiefLookSchema,
  chiefSchema,
  type ChiefPatch,
} from '@ari/contracts/chiefs'
import { ChiefStore } from './chiefs'

let dir: string
let path: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ari-chiefs-'))
  path = join(dir, 'chiefs.json')
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

const input = {
  projectId: 'p1',
  name: ' Morgan ',
  driverKind: 'claude' as const,
  modelId: 'opus',
}

it('keeps a Chief, its settings and its chat across a restart', async () => {
  const store = new ChiefStore({ path, now: () => 1000 })
  const made = await store.create(
    {
      ...input,
      look: { shape: 'ghost', colour: 3 },
      instructions: 'Small pull requests.',
      maxAgents: 5,
    },
    'sess_1',
  )
  expect(made).toMatchObject({ name: 'Morgan', permissionMode: 'full', sessionId: 'sess_1' })
  const again = new ChiefStore({ path, now: () => 2000 })
  expect(await again.list()).toEqual([made])
  expect(await again.forProject('p1')).toEqual(made)
  expect(await again.forSession('sess_1')).toEqual(made)
  expect(await again.forSession('sess_2')).toBeNull()

  const edited = await again.update(made.id, { name: 'Robin', maxAgents: 1 })
  expect(edited).toEqual({ ...made, name: 'Robin', maxAgents: 1, updatedAt: 2000 })
  expect(await new ChiefStore({ path }).get(made.id)).toEqual(edited)

  await again.remove(made.id)
  expect(await new ChiefStore({ path }).list()).toEqual([])
  await expect(again.update(made.id, { name: 'x' })).rejects.toThrow('no longer exists')
})

it('defaults to three agents and picks a look', async () => {
  const chief = await new ChiefStore({ path }).create(input)
  expect(chief).toMatchObject({ maxAgents: CHIEF_AGENTS_DEFAULT })
  expect(chiefLookSchema.safeParse(chief.look).success).toBe(true)
  expect(CHIEF_AGENTS_DEFAULT).toBe(3)
})

it('lets one of two simultaneous creates win in a project, and leaves others free', async () => {
  const store = new ChiefStore({ path })
  const outcomes = await Promise.allSettled([
    store.create(input),
    store.create({ ...input, name: 'Robin' }),
    store.create({ ...input, projectId: 'p2' }),
  ])
  expect(outcomes.map((outcome) => outcome.status)).toEqual(['fulfilled', 'rejected', 'fulfilled'])
  expect((outcomes[1] as PromiseRejectedResult).reason).toMatchObject({
    message: 'This project already has a Chief, Morgan.',
  })
  expect(await store.list()).toHaveLength(2)
})

it('saves Chiefs that Ari 0.6.0 can read, and gives its models for their agents no effect', async () => {
  const sentBy060 = { driverKind: 'codex' as const, modelId: 'gpt', effort: null }
  // The record as 0.6.0 checks it: one without `agents` is no Chief there.
  const recordOf060 = chiefSchema.extend({ agents: chiefBrainSchema.nullable() })
  const saved = async () =>
    (JSON.parse(await readFile(path, 'utf8')) as unknown[]).map((entry) => recordOf060.parse(entry))

  const made = await new ChiefStore({ path }).create({ ...input, agents: sentBy060 })
  expect(made).not.toHaveProperty('agents')
  expect(await saved()).toEqual([{ ...made, agents: null }])

  await writeFile(path, JSON.stringify([{ ...made, agents: sentBy060 }]))
  const store = new ChiefStore({ path, now: () => made.updatedAt })
  expect(await store.list()).toEqual([made])
  const patch: ChiefPatch = { agents: sentBy060 }
  expect(await store.update(made.id, patch)).toEqual(made)
  expect(await saved()).toEqual([{ ...made, agents: null }])
})

it('keeps an entry it cannot read when it saves', async () => {
  const later = { id: 'chief_future1', projectId: 'p9', shape: 'from a newer Ari' }
  await writeFile(path, JSON.stringify([later]))
  const store = new ChiefStore({ path })
  expect(await store.list()).toEqual([])
  const made = await store.create(input)
  expect(JSON.parse(await readFile(path, 'utf8'))).toEqual([{ ...made, agents: null }, later])
})

it('sets a damaged file aside instead of overwriting it', async () => {
  await writeFile(path, '[{"id": "chief_')
  const store = new ChiefStore({ path, now: () => 7 })
  await store.create(input)
  expect((await readdir(dir)).sort()).toEqual(['chiefs.json', 'chiefs.json.7.broken'])
  expect(await readFile(`${path}.7.broken`, 'utf8')).toBe('[{"id": "chief_')
})

it('fails rather than reporting no Chiefs when the file cannot be read', async () => {
  // A folder in the file's place stands in for any read error but "missing".
  const store = new ChiefStore({ path: dir })
  await expect(store.forSession('sess_1')).rejects.toThrow()
  await expect(store.create(input)).rejects.toThrow()
})
