import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import {
  PROFILE_ACTIVITY_DAYS,
  PROFILE_NAME_MAX,
  PROFILE_PICTURE_MAX,
  profilePictureTypeSchema,
  type ProfileActivityDay,
  type ProfilePictureType,
  type ProfileView,
} from '@ari/contracts/profile'

const storedSchema = z.object({
  version: z.literal(1),
  name: z.string().max(PROFILE_NAME_MAX),
  picture: z.object({ sha256: z.string(), type: profilePictureTypeSchema }).nullable(),
})
type Stored = z.infer<typeof storedSchema>

/** What the picture's first bytes say it is; anything else is refused. */
export function pictureType(bytes: Uint8Array): ProfilePictureType | null {
  const head = Buffer.from(bytes.subarray(0, 12)).toString('latin1')
  if (head.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png'
  if (head.startsWith('\xff\xd8\xff')) return 'image/jpeg'
  if (head.startsWith('RIFF') && head.slice(8) === 'WEBP') return 'image/webp'
  return null
}

async function writeAtomic(path: string, data: string | Uint8Array): Promise<void> {
  const tmp = `${path}.${randomUUID()}.tmp`
  await writeFile(tmp, data)
  await rename(tmp, path)
}

/** The person's own name and picture, in `<userData>/profile`. */
export class ProfileStore {
  readonly #dir: string
  readonly #teams: () => number
  readonly #changed: (view: ProfileView) => void
  #stored: Promise<Stored> | null = null

  constructor(options: {
    dir: string
    /** How many teams the profile is shown in. */
    teams: () => number
    changed: (view: ProfileView) => void
  }) {
    this.#dir = options.dir
    this.#teams = options.teams
    this.#changed = options.changed
  }

  get #file(): string {
    return join(this.#dir, 'profile.json')
  }

  #load(): Promise<Stored> {
    this.#stored ??= readFile(this.#file, 'utf8')
      .then((text) => storedSchema.parse(JSON.parse(text)))
      .catch((): Stored => ({ version: 1, name: '', picture: null }))
    return this.#stored
  }

  async #save(next: Stored): Promise<ProfileView> {
    await mkdir(this.#dir, { recursive: true })
    await writeAtomic(this.#file, JSON.stringify(next, null, 2))
    this.#stored = Promise.resolve(next)
    const view = await this.get()
    this.#changed(view)
    return view
  }

  async name(): Promise<string> {
    return (await this.#load()).name
  }

  /** The picture's bytes, for sending to teams. */
  async picture(): Promise<{ sha256: string; type: ProfilePictureType; data: Buffer } | null> {
    const { picture } = await this.#load()
    if (!picture) return null
    try {
      const data = await readFile(join(this.#dir, picture.sha256))
      return { ...picture, data }
    } catch {
      return null
    }
  }

  async get(): Promise<ProfileView> {
    const stored = await this.#load()
    const picture = await this.picture()
    return {
      name: stored.name,
      picture: picture
        ? {
            sha256: picture.sha256,
            dataUrl: `data:${picture.type};base64,${picture.data.toString('base64')}`,
          }
        : null,
      teams: this.#teams(),
    }
  }

  async setName(name: string): Promise<ProfileView> {
    const clean = name.trim().slice(0, PROFILE_NAME_MAX)
    return this.#save({ ...(await this.#load()), name: clean })
  }

  async setPicture(data: Buffer): Promise<ProfileView> {
    const type = pictureType(data)
    if (!type) throw new Error('A picture has to be a PNG, JPEG or WebP image.')
    if (data.length > PROFILE_PICTURE_MAX) throw new Error('That picture is too large.')
    const sha256 = createHash('sha256').update(data).digest('hex')
    const before = await this.#load()
    await mkdir(this.#dir, { recursive: true })
    await writeAtomic(join(this.#dir, sha256), data)
    const view = await this.#save({ ...before, picture: { sha256, type } })
    if (before.picture && before.picture.sha256 !== sha256)
      await rm(join(this.#dir, before.picture.sha256), { force: true })
    return view
  }

  async clearPicture(): Promise<ProfileView> {
    const before = await this.#load()
    const view = await this.#save({ ...before, picture: null })
    if (before.picture) await rm(join(this.#dir, before.picture.sha256), { force: true })
    return view
  }
}

/** YYYY-MM-DD in local time. */
export function localDate(at: number): string {
  const d = new Date(at)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${String(d.getFullYear())}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

const activitySchema = z.object({
  version: z.literal(1),
  /** Set once the past has been filled in from session start dates. */
  backfilled: z.boolean(),
  days: z.record(
    z.string(),
    z.object({
      prompts: z.number().int().nonnegative(),
      sessions: z.number().int().nonnegative(),
      team: z.number().int().nonnegative(),
    }),
  ),
})
type Activity = z.infer<typeof activitySchema>
export type ActivityKind = 'prompts' | 'sessions' | 'team'

/**
 * Counts, by day, what the person did in Ari: only numbers, never what was
 * said. The session history is not a good record of the past (it is
 * compacted), so counting starts now and the past is filled in once from the
 * days sessions were started.
 */
export class ActivityLog {
  readonly #path: string
  readonly #sessionsStarted: () => Promise<readonly number[]>
  readonly #now: () => number
  #data: Promise<Activity> | null = null
  #writing: Promise<void> = Promise.resolve()
  #timer: ReturnType<typeof setTimeout> | null = null

  constructor(options: {
    path: string
    /** When each session was started, for filling in the past. */
    sessionsStarted: () => Promise<readonly number[]>
    now?: () => number
  }) {
    this.#path = options.path
    this.#sessionsStarted = options.sessionsStarted
    this.#now = options.now ?? Date.now
  }

  #load(): Promise<Activity> {
    this.#data ??= (async () => {
      let data: Activity
      try {
        data = activitySchema.parse(JSON.parse(await readFile(this.#path, 'utf8')))
      } catch {
        data = { version: 1, backfilled: false, days: {} }
      }
      if (!data.backfilled) {
        const started = await this.#sessionsStarted().catch(() => [])
        for (const at of started) this.#day(data, localDate(at)).sessions++
        data.backfilled = true
        this.#schedule(data)
      }
      return data
    })()
    return this.#data
  }

  #day(data: Activity, date: string) {
    data.days[date] ??= { prompts: 0, sessions: 0, team: 0 }
    return data.days[date]
  }

  /** Writes a little later, so a burst of work is one write. */
  #schedule(data: Activity): void {
    if (this.#timer) return
    this.#timer = setTimeout(() => {
      this.#timer = null
      void this.#write(data)
    }, 2000)
    this.#timer.unref?.()
  }

  #write(data: Activity): Promise<void> {
    const cutoff = localDate(this.#now() - PROFILE_ACTIVITY_DAYS * 24 * 60 * 60 * 1000)
    for (const date of Object.keys(data.days)) if (date < cutoff) delete data.days[date]
    this.#writing = this.#writing
      .then(async () => {
        await mkdir(join(this.#path, '..'), { recursive: true })
        await writeAtomic(this.#path, JSON.stringify(data))
      })
      .catch(() => undefined)
    return this.#writing
  }

  async bump(kind: ActivityKind): Promise<void> {
    const data = await this.#load()
    this.#day(data, localDate(this.#now()))[kind]++
    this.#schedule(data)
  }

  async days(): Promise<ProfileActivityDay[]> {
    const data = await this.#load()
    const cutoff = localDate(this.#now() - PROFILE_ACTIVITY_DAYS * 24 * 60 * 60 * 1000)
    return Object.entries(data.days)
      .filter(([date]) => date >= cutoff)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, counts]) => ({ date, ...counts }))
  }

  /** Writes anything pending, for shutdown and tests. */
  async flush(): Promise<void> {
    if (this.#timer) {
      clearTimeout(this.#timer)
      this.#timer = null
    }
    if (this.#data) await this.#write(await this.#data)
    await this.#writing
  }
}
