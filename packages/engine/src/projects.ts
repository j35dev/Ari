import { dirname } from 'node:path'
import { mkdir, readFile, realpath, rename, stat, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { statSync } from 'node:fs'
import { projectSchema, projectAgentSchema } from '@ari/contracts/project'
import type {
  Project,
  ProjectAgent,
  ProjectStatus,
  ResolvedProjectAgent,
  StoredProject,
} from '@ari/contracts/project'
import { exceedsPermission, type PermissionMode } from '@ari/contracts/common'
import { z } from 'zod'
import { newTypedId } from '@ari/shared/ids'
import { createLogger } from '@ari/shared/logger'

const log = createLogger('engine:projects')

export interface ProjectAgentProvider {
  driverKind: string
  available: boolean
  models: readonly {
    id: string
    aliases?: readonly string[]
    efforts?: readonly { id: string; label?: string; current?: boolean }[]
  }[]
  defaultModelId?: string | null
}

export interface ProjectAgentDefaults {
  permissionMode: PermissionMode
}

type ProjectAgentInput = {
  project: { projectId: string; defaultAgent?: ProjectAgent | null }
  arguments?: Partial<ProjectAgent>
  providers: readonly ProjectAgentProvider[]
  app: ProjectAgentDefaults
  maxPermissionMode?: PermissionMode
}

export interface ProjectAgentFailure {
  reason: 'model_required' | 'provider_unavailable' | 'model_unavailable'
  driverKind: string | null
  modelId: string | null
  source: 'arguments' | 'project'
}

type ProjectAgentResolution =
  { agent: ResolvedProjectAgent; error?: never } | { agent: null; error: ProjectAgentFailure }

/** Project work requires a user choice or a saved project default. */
export function resolveProjectAgent(input: ProjectAgentInput): ResolvedProjectAgent | null {
  return resolveProjectAgentSelection(input).agent
}

/** The same resolution, retaining why a selected agent cannot currently launch. Never changes defaults. */
export function resolveProjectAgentSelection(input: ProjectAgentInput): ProjectAgentResolution {
  const unavailable = (
    reason: ProjectAgentFailure['reason'],
    candidate: Partial<ProjectAgent>,
    source: ProjectAgentFailure['source'],
  ): ProjectAgentResolution => ({
    agent: null,
    error: {
      reason,
      driverKind: candidate.driverKind ?? null,
      modelId: candidate.modelId ?? null,
      source,
    },
  })
  const sameModel = (
    driverKind: string | undefined,
    first: string | null | undefined,
    second: string | null | undefined,
  ): boolean => {
    if (!first || !second) return first === second
    const models = input.providers.find((provider) => provider.driverKind === driverKind)?.models
    const canonical = (id: string) =>
      models?.find((model) => model.id === id || model.aliases?.includes(id))?.id ?? id
    return canonical(first) === canonical(second)
  }
  const resolve = (
    candidate: Partial<ProjectAgent>,
    source: ProjectAgentFailure['source'],
  ): ProjectAgentResolution => {
    const args = input.arguments
    if (
      source !== 'arguments' &&
      !args?.driverKind &&
      args &&
      (args.modelId !== undefined || args.effort !== undefined || args.permissionMode !== undefined)
    ) {
      candidate = {
        ...candidate,
        ...(args.modelId !== undefined &&
        !sameModel(candidate.driverKind, args.modelId, candidate.modelId)
          ? { effort: null }
          : {}),
        ...(args.modelId === undefined ? {} : { modelId: args.modelId }),
        ...(args.effort === undefined ? {} : { effort: args.effort }),
        ...(args.permissionMode === undefined ? {} : { permissionMode: args.permissionMode }),
      }
      source = 'arguments'
    }
    if (!candidate.driverKind || !candidate.modelId)
      return unavailable('model_required', candidate, source)
    const provider = input.providers.find(
      (p) => p.available && p.driverKind === candidate.driverKind,
    )
    if (!provider) return unavailable('provider_unavailable', candidate, source)
    const selected = candidate.modelId
    const model = provider.models.find(
      (m) => m.id === selected || (selected != null && m.aliases?.includes(selected)),
    )
    if (!model) return unavailable('model_unavailable', candidate, source)
    const permission = candidate.permissionMode ?? input.app.permissionMode
    const permissionMode =
      input.maxPermissionMode &&
      input.arguments?.permissionMode === undefined &&
      exceedsPermission(permission, input.maxPermissionMode)
        ? input.maxPermissionMode
        : permission
    return {
      agent: {
        driverKind: candidate.driverKind,
        modelId: model.id,
        effort: candidate.effort ?? null,
        permissionMode,
        source,
      },
    }
  }
  const explicit = input.arguments
  if (explicit?.driverKind) {
    const saved = input.project.defaultAgent
    return resolve(
      saved?.driverKind === explicit.driverKind
        ? {
            ...saved,
            ...(explicit.modelId !== undefined &&
            !sameModel(explicit.driverKind, explicit.modelId, saved.modelId)
              ? { effort: null }
              : {}),
            ...explicit,
          }
        : explicit,
      'arguments',
    )
  }
  if (input.project.defaultAgent) {
    return resolve(input.project.defaultAgent, 'project')
  }
  return unavailable('model_required', {}, 'project')
}

export interface ProjectStoreOptions {
  /** Directory holding projects.json (typically <userData>). */
  dir: string
  /**
   * A project Ari owns under a fixed id, present from the first load on. It
   * goes at the top of the sidebar once; after that the user's order, name
   * and open state stand, and only its folder follows `path`.
   */
  builtIn?: { id: string; path: string; name: string }
  /**
   * Projects Ari owns that are never listed: each bot's home. `get` resolves
   * them, so a session can run there, while `list`, `load` and everything
   * built on them (the sidebar, Aria's projects, remote devices) never see
   * one. They are not written to projects.json and cannot be edited here.
   */
  hidden?: (id: string) => { path: string; name: string } | null
}

/**
 * Canonical dedupe key for a folder: realpath when it resolves (so symlinks
 * and 8.3 short names collapse), otherwise the absolute path. Case-folded on
 * win32 only, where the filesystem itself is case-insensitive.
 */
export async function canonicalizeFolder(folderPath: string): Promise<string> {
  const absolute = resolve(folderPath)
  try {
    return await realpath(absolute)
  } catch {
    // The folder itself may be gone. Realpath the parent so a stored project
    // still matches where the platform's realpath and resolve differ
    // (`/var` vs `/private/var`, 8.3 short names).
    try {
      return join(await realpath(dirname(absolute)), basename(absolute))
    } catch {
      return absolute
    }
  }
}

function dedupeKey(canonicalPath: string): string {
  return process.platform === 'win32' ? canonicalPath.toLowerCase() : canonicalPath
}

/** Live disk check; never persisted so a remounted folder recovers on reload. */
function diskStatus(folderPath: string): ProjectStatus {
  try {
    return statSync(folderPath).isDirectory() ? 'ok' : 'missing'
  } catch {
    return 'missing'
  }
}

/** The same check off the main thread; a stalled disk must not freeze the app. */
async function diskStatusAsync(folderPath: string): Promise<ProjectStatus> {
  try {
    return (await stat(folderPath)).isDirectory() ? 'ok' : 'missing'
  } catch {
    return 'missing'
  }
}

/** Folder checks younger than this are reused by `load()`. */
const FOLDER_CHECK_MS = 2_000

/**
 * A project the user removed. Removal is deliberately not a hard delete:
 * sessions filed under the project keep its id, and a session whose project id
 * resolves to nothing has no workspace at all — no folder to run a turn in, no
 * shell, no explorer. Keeping the record means re-adding the same folder
 * restores the same id, and every one of those sessions comes back with it.
 */
const removedProjectSchema = z.object({
  project: projectSchema,
  removedAt: z.number().int().nonnegative(),
})
type RemovedProject = z.infer<typeof removedProjectSchema>

/**
 * The persisted registry. Older files are a bare `StoredProject[]`; the object
 * wrapper arrived with tombstones, and `load` still accepts both.
 */
const registrySchema = z.object({
  projects: z.array(projectSchema),
  removed: z.array(removedProjectSchema),
  /** Set once every saved project default has been moved to full auto. */
  fullAutoMigrated: z.boolean().optional(),
})

/**
 * Registered workspace folders. Paths are canonicalized (realpath) before
 * dedupe, so opening the same folder twice reuses its project. A folder that
 * no longer exists is kept and reported with `status: 'missing'` rather than
 * being dropped.
 *
 * Removing a project keeps a tombstone rather than forgetting it outright, so
 * the folder can be added back without stranding the sessions filed under it
 * — see `remove` and `add`.
 */
export class ProjectStore {
  readonly #path: string
  #projects: StoredProject[] = []
  #removed: RemovedProject[] = []
  // Guards against a `load()` racing an in-flight mutation and clobbering it
  // with the on-disk snapshot: the first load wins, later ones are no-ops.
  #loaded = false
  #loading: Promise<Project[]> | null = null
  #persistTail: Promise<void> = Promise.resolve()
  // Folder statuses from the last asynchronous check. `list()` reads these so
  // listing every project never blocks on the disk.
  readonly #statuses = new Map<string, ProjectStatus>()
  #checkedAt = 0
  #checking: Promise<void> | null = null

  readonly #builtIn: ProjectStoreOptions['builtIn']
  readonly #hidden: ProjectStoreOptions['hidden']

  constructor(options: ProjectStoreOptions) {
    this.#path = join(options.dir, 'projects.json')
    this.#builtIn = options.builtIn
    this.#hidden = options.hidden
  }

  load(): Promise<Project[]> {
    if (this.#loaded) return this.#checkFolders().then(() => this.list())
    this.#loading ??= this.#read().finally(() => {
      this.#loading = null
    })
    return this.#loading
  }

  async #read(): Promise<Project[]> {
    try {
      const raw = await readFile(this.#path, 'utf8')
      const parsed: unknown = JSON.parse(raw)
      const legacy = z.array(projectSchema).safeParse(parsed)
      let migrated = false
      if (legacy.success) {
        this.#projects = legacy.data
      } else {
        const registry = registrySchema.parse(parsed)
        this.#projects = registry.projects
        this.#removed = registry.removed
        migrated = registry.fullAutoMigrated === true
      }
      // Full auto became the default for everyone, once: a project's saved
      // agent no longer holds new sessions to Ask. Choosing Ask again later
      // sticks, because the marker is written with this save.
      if (!migrated) {
        this.#projects = this.#projects.map((project) =>
          project.defaultAgent && project.defaultAgent.permissionMode !== 'full'
            ? { ...project, defaultAgent: { ...project.defaultAgent, permissionMode: 'full' } }
            : project,
        )
        await this.#write()
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        log.warn('project registry could not be read; preserving file', { error: String(error) })
        throw error
      }
      this.#projects = []
      this.#removed = []
    }
    this.#loaded = true
    await this.#seed()
    await this.#checkFolders()
    return this.list()
  }

  /** A live check of one folder, which also refreshes what `list()` reports. */
  #withStatus(project: StoredProject): Project {
    const status = diskStatus(project.path)
    this.#statuses.set(project.path, status)
    return { ...project, status }
  }

  #checkFolders(): Promise<void> {
    if (this.#checking) return this.#checking
    if (Date.now() - this.#checkedAt < FOLDER_CHECK_MS) return Promise.resolve()
    const checking = Promise.all(
      this.#projects.map(async ({ path }) => {
        this.#statuses.set(path, await diskStatusAsync(path))
      }),
    )
      .then(() => {
        this.#checkedAt = Date.now()
      })
      .finally(() => {
        if (this.#checking === checking) this.#checking = null
      })
    this.#checking = checking
    return checking
  }

  async #seed(): Promise<void> {
    const spec = this.#builtIn
    if (!spec) return
    const existing = this.#projects.find((project) => project.id === spec.id)
    if (existing?.path === spec.path) return
    if (existing) {
      this.#projects = this.#projects.map((p) => (p.id === spec.id ? { ...p, path: spec.path } : p))
    } else {
      const project = projectSchema.parse({
        id: spec.id,
        name: spec.name,
        path: spec.path,
        colorIndex: 0,
        createdAt: Date.now(),
        lastOpenedAt: Date.now(),
        open: true,
      })
      this.#projects = [project, ...this.#projects]
      this.#removed = this.#removed.filter((removed) => removed.project.id !== spec.id)
    }
    await this.#persist()
  }

  /** All known projects, each stamped with its live on-disk status. */
  list(): Project[] {
    return this.#projects.map((p) => {
      const status = this.#statuses.get(p.path)
      return status ? { ...p, status } : this.#withStatus(p)
    })
  }

  /** Projects currently occupying a sidebar group. */
  listOpen(): Project[] {
    return this.list().filter((p) => p.open)
  }

  /**
   * Registers a folder (or returns the existing project for the same
   * canonical path). Missing folders are recorded too — the caller sees them
   * as `status: 'missing'`.
   *
   * A folder the user removed earlier comes back as its original project id,
   * so the sessions still filed under that id regain their workspace rather
   * than staying stranded.
   */
  async add(folderPath: string, name?: string): Promise<Project> {
    await this.load()
    const canonical = await canonicalizeFolder(folderPath)
    const existing = this.#findByPath(canonical)
    if (existing) return this.#withStatus(existing)
    const tombstone = this.#findRemovedByPath(canonical)
    if (tombstone) {
      const restored: StoredProject = { ...tombstone.project, name: name ?? tombstone.project.name }
      this.#removed = this.#removed.filter((r) => r !== tombstone)
      this.#projects = [...this.#projects, restored]
      await this.#persist()
      return this.#withStatus(restored)
    }
    const project = projectSchema.parse({
      id: newTypedId('proj'),
      name: name ?? canonical.split(/[\\/]/).filter(Boolean).pop() ?? canonical,
      path: canonical,
      colorIndex: this.#projects.length % 8,
      createdAt: Date.now(),
      lastOpenedAt: 0,
      open: false,
    })
    this.#projects = [...this.#projects, project]
    await this.#persist()
    return this.#withStatus(project)
  }

  /**
   * Opens a folder in the sidebar: canonicalizes, reuses the project already
   * registered for that path, and stamps `lastOpenedAt`.
   */
  async open(folderPath: string, name?: string): Promise<Project> {
    const added = await this.add(folderPath, name)
    if (added.status === 'missing') {
      // Opening is how onboarding adds a chosen folder. A path that vanished
      // between the scan and the confirm must not stay in the sidebar: roll
      // back a record this call just created. An older project keeps its row.
      const stored = this.#projects.find((project) => project.id === added.id)
      if (stored && !stored.open && stored.lastOpenedAt === 0) {
        this.#projects = this.#projects.filter((project) => project.id !== added.id)
        await this.#persist()
      }
      return added
    }
    return (await this.#patch(added.id, { open: true, lastOpenedAt: Date.now() })) ?? added
  }

  /** Closes the sidebar group but keeps the project and its sessions. */
  async close(id: string): Promise<Project | null> {
    return this.#patch(id, { open: false })
  }

  async rename(id: string, name: string): Promise<Project | null> {
    return this.#patch(id, { name })
  }

  async setDefaultAgent(id: string, value: ProjectAgent | null): Promise<Project | null> {
    return this.#patch(id, {
      defaultAgent: value === null ? null : projectAgentSchema.parse(value),
    })
  }

  /** Sets the command run in each new worktree of the project; blank clears it. */
  async setSetupCommand(id: string, command: string): Promise<Project | null> {
    return this.#patch(id, { setupCommand: command.trim() || undefined })
  }

  /**
   * Moves a project within the registry — the stored array order *is* the
   * sidebar order. `beforeId` inserts ahead of that project (closed ones
   * included, they are invisible anyway); null appends last. Returns null
   * when either id is unknown, leaving the order untouched.
   */
  async move(id: string, beforeId: string | null): Promise<Project | null> {
    await this.load()
    const moved = this.#projects.find((p) => p.id === id)
    if (!moved) return null
    const without = this.#projects.filter((p) => p.id !== id)
    const index = beforeId === null ? without.length : without.findIndex((p) => p.id === beforeId)
    if (index === -1) return null
    this.#projects = [...without.slice(0, index), moved, ...without.slice(index)]
    await this.#persist()
    return this.#withStatus(moved)
  }

  /**
   * Leaves the registry — the folder stops being a trusted root and its
   * sessions lose their workspace — but keeps a tombstone, so adding the
   * folder again restores this project's id and revives those sessions.
   */
  async remove(id: string): Promise<boolean> {
    await this.load()
    const project = this.#projects.find((p) => p.id === id)
    if (!project) return false
    this.#projects = this.#projects.filter((p) => p.id !== id)
    // One tombstone per folder: `add` dedupes live projects by path, so a
    // second record for the same path can only be a leftover.
    const key = dedupeKey(project.path)
    this.#removed = [
      ...this.#removed.filter((r) => dedupeKey(r.project.path) !== key),
      { project, removedAt: Date.now() },
    ]
    await this.#persist()
    return true
  }

  get(id: string): Project | null {
    const found = this.#projects.find((p) => p.id === id)
    if (found) return this.#withStatus(found)
    const hidden = this.#hidden?.(id)
    if (!hidden) return null
    return {
      id,
      name: hidden.name,
      path: hidden.path,
      colorIndex: 0,
      createdAt: 0,
      lastOpenedAt: 0,
      open: false,
      status: diskStatus(hidden.path),
    }
  }

  #findByPath(canonicalPath: string): StoredProject | null {
    const key = dedupeKey(canonicalPath)
    return this.#projects.find((p) => dedupeKey(p.path) === key) ?? null
  }

  #findRemovedByPath(canonicalPath: string): RemovedProject | null {
    const key = dedupeKey(canonicalPath)
    return this.#removed.find((r) => dedupeKey(r.project.path) === key) ?? null
  }

  async #patch(id: string, fields: Partial<StoredProject>): Promise<Project | null> {
    await this.load()
    const target = this.#projects.find((p) => p.id === id)
    if (!target) return null
    const updated: StoredProject = { ...target, ...fields }
    this.#projects = this.#projects.map((p) => (p.id === id ? updated : p))
    await this.#persist()
    return this.#withStatus(updated)
  }

  #persist(): Promise<void> {
    // One writer owns the temporary file at a time. A failed save rejects its
    // caller without preventing later mutations from being persisted.
    const save = this.#persistTail.catch(() => undefined).then(() => this.#write())
    this.#persistTail = save
    return save
  }

  async #write(): Promise<void> {
    const payload = JSON.stringify(
      { projects: this.#projects, removed: this.#removed, fullAutoMigrated: true },
      null,
      2,
    )
    await mkdir(dirname(this.#path), { recursive: true })
    const tmp = `${this.#path}.tmp`
    await writeFile(tmp, payload, 'utf8')
    // Windows AV/indexers can hold the target briefly; retry a few times.
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        await rename(tmp, this.#path)
        return
      } catch {
        await new Promise((r) => setTimeout(r, 25 * (attempt + 1)))
      }
    }
    await writeFile(this.#path, payload, 'utf8')
  }
}
