import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { CoworkConnectionView, CoworkSnapshot } from '@ari/contracts/cowork'
import { createLogger } from '@ari/shared/logger'
import { pictureType } from './profile'

const log = createLogger('desktop:cowork-profile')

const SHA256 = /^[a-f0-9]{64}$/

export interface CoworkProfileDeps {
  teams: () => readonly Pick<CoworkConnectionView, 'teamId' | 'status'>[]
  current: (teamId: string) => CoworkSnapshot | null
  rename: (teamId: string, name: string) => Promise<unknown>
  setPicture: (teamId: string, data: Buffer | null) => Promise<void>
  readPicture: (teamId: string, memberId: string) => Promise<Buffer>
  profile: {
    name: () => Promise<string>
    picture: () => Promise<{ sha256: string; data: Buffer } | null>
  }
  /** Where teammates' pictures are kept, by their sha256. */
  dir: string
}

/**
 * Keeps each team's copy of this person's name and picture in step with the
 * profile, and fetches teammates' pictures, checked against the hash the
 * server announced, so a server cannot slip in something else.
 */
export class CoworkProfiles {
  readonly #deps: CoworkProfileDeps
  readonly #chains = new Map<string, Promise<void>>()
  readonly #reading = new Map<string, Promise<{ mimeType: string; dataBase64: string } | null>>()

  constructor(deps: CoworkProfileDeps) {
    this.#deps = deps
  }

  /** Brings every team, or one, up to date; one team at a time each. */
  sync(teamId?: string): Promise<void> {
    const teams = this.#deps
      .teams()
      .filter(
        (team) => team.status === 'online' && (teamId === undefined || team.teamId === teamId),
      )
    return Promise.all(
      teams.map((team) => {
        const next = (this.#chains.get(team.teamId) ?? Promise.resolve())
          .then(() => this.#syncTeam(team.teamId))
          .catch((error: unknown) => {
            log.warn('profile not shared with a team', {
              teamId: team.teamId,
              error: String(error),
            })
          })
        this.#chains.set(team.teamId, next)
        return next
      }),
    ).then(() => undefined)
  }

  async #syncTeam(teamId: string): Promise<void> {
    const snapshot = this.#deps.current(teamId)
    const me = snapshot?.members.find((member) => member.id === snapshot.me)
    if (!me) return
    const name = await this.#deps.profile.name()
    if (name && name !== me.name) await this.#deps.rename(teamId, name)
    const picture = await this.#deps.profile.picture()
    // A server that knows nothing of pictures leaves `picture` out; leave it be.
    if (me.picture === undefined) return
    if ((picture?.sha256 ?? null) !== me.picture)
      await this.#deps.setPicture(teamId, picture?.data ?? null)
  }

  /** A teammate's picture, from the cache or the server; null when it does not check out. */
  picture(
    teamId: string,
    memberId: string,
    sha256: string,
  ): Promise<{ mimeType: string; dataBase64: string } | null> {
    if (!SHA256.test(sha256)) return Promise.resolve(null)
    const key = `${teamId}:${sha256}`
    let pending = this.#reading.get(key)
    if (!pending) {
      pending = this.#picture(teamId, memberId, sha256).finally(() => this.#reading.delete(key))
      this.#reading.set(key, pending)
    }
    return pending
  }

  async #picture(teamId: string, memberId: string, sha256: string) {
    const path = join(this.#deps.dir, sha256)
    let data: Buffer | null = await readFile(path).catch(() => null)
    if (!data) {
      data = await this.#deps.readPicture(teamId, memberId).catch(() => null)
      if (!data) return null
      if (createHash('sha256').update(data).digest('hex') !== sha256) {
        log.warn('team picture did not match its hash', { teamId, memberId })
        return null
      }
      if (!pictureType(data)) return null
      await mkdir(this.#deps.dir, { recursive: true })
      await writeFile(path, data)
    }
    const mimeType = pictureType(data)
    return mimeType ? { mimeType, dataBase64: data.toString('base64') } : null
  }
}
