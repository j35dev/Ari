import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CoworkMember, CoworkSnapshot } from '@ari/contracts/cowork'
import { CoworkProfiles, type CoworkProfileDeps } from './cowork-profile'

const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 9, 9, 9])
const sha = (data: Buffer) => createHash('sha256').update(data).digest('hex')

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ari-cowork-profile-'))
})
afterEach(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }))

function setup(me: Partial<CoworkMember>, profile: { name: string; picture: Buffer | null }) {
  const member: CoworkMember = {
    id: 'jay',
    name: 'J',
    role: 'member',
    color: 0,
    joinedAt: 1,
    picture: null,
    ...me,
  }
  const snapshot = { me: 'jay', members: [member] } as unknown as CoworkSnapshot
  const deps = {
    teams: () => [
      { teamId: 'team-1', status: 'online' as const },
      { teamId: 'team-2', status: 'offline' as const },
    ],
    current: (teamId: string) => (teamId === 'team-1' ? snapshot : null),
    rename: vi.fn(() => Promise.resolve()),
    setPicture: vi.fn(() => Promise.resolve()),
    readPicture: vi.fn(() => Promise.resolve(PNG)),
    profile: {
      name: () => Promise.resolve(profile.name),
      picture: () =>
        Promise.resolve(
          profile.picture ? { sha256: sha(profile.picture), data: profile.picture } : null,
        ),
    },
    dir,
  } satisfies CoworkProfileDeps
  return { deps, profiles: new CoworkProfiles(deps) }
}

describe('CoworkProfiles', () => {
  it('sends the name and picture to online teams where they differ', async () => {
    const { deps, profiles } = setup({}, { name: 'Jay', picture: PNG })
    await profiles.sync()
    expect(deps.rename).toHaveBeenCalledExactlyOnceWith('team-1', 'Jay')
    expect(deps.setPicture).toHaveBeenCalledExactlyOnceWith('team-1', PNG)
  })

  it('leaves a team alone when it already matches, or knows nothing of pictures', async () => {
    const same = setup({ name: 'Jay', picture: sha(PNG) }, { name: 'Jay', picture: PNG })
    await same.profiles.sync()
    expect(same.deps.rename).not.toHaveBeenCalled()
    expect(same.deps.setPicture).not.toHaveBeenCalled()

    const old = setup({ name: 'Jay', picture: undefined }, { name: 'Jay', picture: PNG })
    await old.profiles.sync()
    expect(old.deps.setPicture).not.toHaveBeenCalled()
  })

  it('removes the picture from teams once it is cleared, and keeps a name it has not got', async () => {
    const { deps, profiles } = setup(
      { name: 'Jay', picture: sha(PNG) },
      { name: '', picture: null },
    )
    await profiles.sync()
    expect(deps.rename).not.toHaveBeenCalled()
    expect(deps.setPicture).toHaveBeenCalledExactlyOnceWith('team-1', null)
  })

  it('shows a teammate’s picture only when it matches the announced hash, then from the cache', async () => {
    const { deps, profiles } = setup({}, { name: '', picture: null })
    expect(await profiles.picture('team-1', 'maya', 'f'.repeat(64))).toBeNull()
    const good = await profiles.picture('team-1', 'maya', sha(PNG))
    expect(good).toEqual({ mimeType: 'image/png', dataBase64: PNG.toString('base64') })
    await profiles.picture('team-1', 'maya', sha(PNG))
    expect(deps.readPicture).toHaveBeenCalledTimes(2)
    expect(await profiles.picture('team-1', 'maya', '../../etc')).toBeNull()
  })
})
