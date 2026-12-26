import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ActivityLog, ProfileStore, localDate } from './profile'

const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3])
const WEBP = Buffer.from('RIFF\0\0\0\0WEBPVP8 ', 'latin1')

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ari-profile-'))
})
afterEach(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }))

describe('ProfileStore', () => {
  it('starts empty, then keeps a name and one picture', async () => {
    const changed = vi.fn()
    const store = new ProfileStore({ dir, teams: () => 2, changed })
    expect(await store.get()).toEqual({ name: '', picture: null, teams: 2 })

    await store.setName('  Jay  ')
    await store.setPicture(PNG)
    const view = await store.setPicture(WEBP)
    expect(view.name).toBe('Jay')
    expect(view.picture?.dataUrl).toMatch(/^data:image\/webp;base64,/)
    // The old picture is gone; only the new one and the profile remain.
    expect((await readdir(dir)).sort()).toEqual([view.picture?.sha256, 'profile.json'].sort())
    expect(changed).toHaveBeenCalledTimes(3)

    const again = new ProfileStore({ dir, teams: () => 0, changed: () => undefined })
    expect((await again.get()).picture?.sha256).toBe(view.picture?.sha256)
    await again.clearPicture()
    expect(await readdir(dir)).toEqual(['profile.json'])
  })

  it('refuses what is not a still picture, or too large', async () => {
    const store = new ProfileStore({ dir, teams: () => 0, changed: () => undefined })
    await expect(store.setPicture(Buffer.from('<svg/>'))).rejects.toThrow('PNG, JPEG or WebP')
    await expect(store.setPicture(Buffer.from('GIF89a......'))).rejects.toThrow('PNG, JPEG or WebP')
    await expect(store.setPicture(Buffer.concat([PNG, Buffer.alloc(70_000)]))).rejects.toThrow(
      'too large',
    )
  })
})

describe('ActivityLog', () => {
  const day = (n: number) => new Date(2026, 11, n, 12).getTime()

  it('fills in the past once from session starts, then counts as it goes', async () => {
    const path = join(dir, 'activity.json')
    let now = day(19)
    const sessionsStarted = vi.fn(() => Promise.resolve([day(17), day(17), day(18)]))
    const log = new ActivityLog({ path, sessionsStarted, now: () => now })
    await log.bump('prompts')
    await log.bump('prompts')
    await log.bump('team')
    expect(await log.days()).toEqual([
      { date: '2026-12-17', prompts: 0, sessions: 2, team: 0 },
      { date: '2026-12-18', prompts: 0, sessions: 1, team: 0 },
      { date: '2026-12-19', prompts: 2, sessions: 0, team: 1 },
    ])
    await log.flush()

    now = day(20)
    const later = new ActivityLog({ path, sessionsStarted, now: () => now })
    await later.bump('sessions')
    expect(sessionsStarted).toHaveBeenCalledTimes(1)
    expect((await later.days()).at(-1)).toEqual({
      date: '2026-12-20',
      prompts: 0,
      sessions: 1,
      team: 0,
    })
    await later.flush()
    // Only counts are kept, never what was said.
    expect(Object.keys(JSON.parse(await readFile(path, 'utf8')) as object)).toEqual([
      'version',
      'backfilled',
      'days',
    ])
  })

  it('forgets days older than a year', async () => {
    const path = join(dir, 'activity.json')
    const old = day(1) - 400 * 24 * 60 * 60 * 1000
    const log = new ActivityLog({
      path,
      sessionsStarted: () => Promise.resolve([old]),
      now: () => day(19),
    })
    expect(await log.days()).toEqual([])
    expect(localDate(day(19))).toBe('2026-12-19')
  })
})
