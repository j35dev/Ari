import { randomUUID } from 'node:crypto'
import { readdir, realpath, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { DiscoveredProject } from '@ari/contracts/project'
import type { AddedProject, FoundRepositories } from '@ari/contracts/remote'
import { canonicalizeFolder } from '@ari/engine/projects'
import { readGitBranch } from './project-discovery'
import type { RepositoryIdentities } from './remote-host-metadata'

const MAX_FOUND = 50
const MAX_TOKENS = 512
const TOKEN_TTL_MS = 15 * 60_000

export interface FoundRepositoriesDeps {
  /** Folders the coding agents on this computer have worked in. */
  discover: () => Promise<readonly DiscoveredProject[]>
  /** Folders whose own children are looked at: where projects are usually kept. */
  roots: () => Promise<readonly string[]>
  known: () => Promise<readonly { path: string }[]>
  open: (path: string) => Promise<{ id: string; name: string }>
  identities: Pick<RepositoryIdentities, 'read'>
}

const key = (path: string): string => (process.platform === 'win32' ? path.toLowerCase() : path)

/**
 * Repositories on this computer that are not Ari projects yet, for a paired
 * device to add. It gets a name and an opaque token for each, never a folder,
 * and can add only what this computer listed for it a moment ago.
 */
export class FoundRepositoryList {
  readonly #deps: FoundRepositoriesDeps
  readonly #tokens = new Map<string, { deviceId: string; path: string; expiresAt: number }>()

  constructor(deps: FoundRepositoriesDeps) {
    this.#deps = deps
  }

  /** An own copy of this repository that is not a project yet, so it need not be cloned again. */
  async find(repositoryKey: string): Promise<string | null> {
    // Folders are quick to look through; what the agents left behind is not.
    const places = [
      async () => (await Promise.all((await this.#deps.roots()).map(repositoriesIn))).flat(),
      async () =>
        (await this.#deps.discover())
          .filter(({ branch }) => branch != null)
          .map(({ path }) => path),
    ]
    for (const place of places)
      for (const path of await place()) {
        const identity = await this.#deps.identities.read(path)
        if ((identity?.origin ?? identity)?.canonicalKey === repositoryKey && (await hasGit(path)))
          return path
      }
    return null
  }

  async list(deviceId: string): Promise<FoundRepositories> {
    const [discovered, roots, known] = await Promise.all([
      this.#deps.discover(),
      this.#deps.roots(),
      this.#deps.known(),
    ])
    // Paths are compared in their resolved form, as the project list saves them.
    const seen = new Set(
      (await Promise.all(known.map(({ path }) => canonicalizeFolder(path)))).map(key),
    )
    const found: { path: string; name: string; branch: string | null }[] = []
    const add = (path: string, branch: string | null | undefined): void => {
      if (branch == null || seen.has(key(path))) return
      seen.add(key(path))
      found.push({ path, name: basename(path), branch })
    }
    for (const project of discovered) add(project.path, project.branch)
    for (const path of (await Promise.all(roots.map(repositoriesIn))).flat())
      add(path, await readGitBranch(path))
    const now = Date.now()
    for (const [token, { expiresAt }] of this.#tokens)
      if (expiresAt <= now) this.#tokens.delete(token)
    const listed = found.slice(0, MAX_FOUND)
    const repositories = await Promise.all(
      listed.map(async ({ path, name, branch }) => {
        const token = randomUUID()
        this.#tokens.set(token, { deviceId, path, expiresAt: now + TOKEN_TTL_MS })
        const identity = await this.#deps.identities.read(path)
        return {
          token,
          name: name.slice(0, 255),
          branch: branch?.slice(0, 240) ?? null,
          repository: identity?.origin?.displayName ?? identity?.displayName ?? null,
        }
      }),
    )
    while (this.#tokens.size > MAX_TOKENS) this.#tokens.delete(this.#tokens.keys().next().value!)
    return { repositories, truncated: found.length > listed.length }
  }

  /** Null when the token is not this device's, is too old, or its folder moved away. */
  async add(deviceId: string, token: string): Promise<AddedProject | null> {
    const entry = this.#tokens.get(token)
    if (!entry || entry.deviceId !== deviceId || entry.expiresAt <= Date.now()) return null
    const same = await realpath(entry.path).then(
      (path) => key(path) === key(entry.path),
      () => false,
    )
    if (!same || (await readGitBranch(entry.path)) === null) return null
    const project = await this.#deps.open(entry.path)
    return { projectId: project.id, name: project.name }
  }
}

/** macOS asks the user before an app may look into these, and nobody is there to answer. */
const ASKS_FIRST = new Set(
  process.platform === 'darwin'
    ? ['Desktop', 'Documents', 'Downloads', 'Library', 'Movies', 'Music', 'Pictures']
    : [],
)
const hasGit = (path: string): Promise<boolean> =>
  stat(join(path, '.git')).then(
    (info) => info.isDirectory(),
    () => false,
  )

/** The repositories directly in a folder. Linked worktrees belong to another one and are left out. */
async function repositoriesIn(root: string): Promise<string[]> {
  const folder = await realpath(root).catch(() => null)
  if (folder === null) return []
  const entries = await readdir(folder, { withFileTypes: true }).catch(() => [])
  const paths = entries
    .filter(({ name }) => !name.startsWith('.') && !ASKS_FIRST.has(name))
    .filter((entry) => entry.isDirectory())
    .slice(0, 300)
    .map((entry) => join(folder, entry.name))
  const git = await Promise.all(paths.map(hasGit))
  return paths.filter((_, index) => git[index])
}
