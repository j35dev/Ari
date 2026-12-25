import { randomUUID } from 'node:crypto'
import { cp, lstat, mkdir, readdir, readFile, realpath, rm } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import {
  FRONTEND_MANIFEST,
  frontendAuthoringGuide,
  frontendManifestSchema,
  frontendStateSchema,
  type CustomFrontend,
  type FrontendLibraryEvent,
  type FrontendState,
  type FrontendUse,
  type FrontendWorkshop,
} from '@ari/contracts/frontends'
import { createLogger } from '@ari/shared/logger'
import { writeAtomic } from './marketplace/files'

const log = createLogger('desktop:frontends')

const BUILD_MAX_BYTES = 400 * 1024 * 1024
const BUILD_MAX_FILES = 10_000
const MAX_FRONTENDS = 24
/** A window switched to while the user watches; a launch shares the disk with everything else. */
const SWITCH_READY_MS = 30_000
const LAUNCH_READY_MS = 60_000
/** Once every script has run, the page mounts at once or not at all. */
const LOADED_READY_MS = 10_000
/** Errors thrown just after the first paint still belong to the report. */
const SETTLE_MS = 1_500
/** Two renderer crashes this close together are the frontend's doing. */
const CRASH_WINDOW_MS = 60_000
const WENT_BACK = 'The user went back to Ari’s own window.'

export interface FrontendWindow {
  /** Loads an index.html, or Ari's own window for null. Must not reject. */
  open(index: string | null): void
  /** Asks the user, outside the page, whether this code may run as Ari's window. */
  confirm(frontend: { name: string; directory: string }): Promise<boolean>
}

export interface FrontendOptions {
  root: string
  ariVersion: string
  repository: string
  refs: string[]
  window: FrontendWindow
  publish: (event: FrontendLibraryEvent) => void
  readyMs?: ReadyTimes
}

interface ReadyTimes {
  switch: number
  launch: number
  loaded: number
  settle: number
}

/** One attempt to bring a page up, settled by `ready` or `failed`. */
interface Attempt {
  settle: (problem: string | null) => void
  loaded?: () => void
  errors: string[]
}

/**
 * Runs builds of the window made by the user's agents. Ari keeps its own copy
 * of each build, so a rebuild in progress never pulls files from under the
 * window, and one that does not start is replaced by whatever ran before it.
 */
export class FrontendLibrary {
  #state: FrontendState = { active: null, frontends: [] }
  #jobs: Promise<unknown> = Promise.resolve()
  #attempt: Attempt | null = null
  #lastCrash = 0
  readonly #ms: ReadyTimes

  constructor(private readonly options: FrontendOptions) {
    this.#ms = options.readyMs ?? {
      switch: SWITCH_READY_MS,
      launch: LAUNCH_READY_MS,
      loaded: LOADED_READY_MS,
      settle: SETTLE_MS,
    }
  }

  get #file() {
    return join(this.options.root, 'frontends.json')
  }
  get #builds() {
    return join(this.options.root, 'builds')
  }
  get #sources() {
    return join(this.options.root, 'sources')
  }
  #index(frontend: CustomFrontend) {
    return join(this.#builds, frontend.build, 'index.html')
  }
  #find(id: string | null) {
    return this.#state.frontends.find((entry) => entry.id === id)
  }
  get active(): CustomFrontend | null {
    return this.#find(this.#state.active) ?? null
  }

  list(): FrontendLibraryEvent {
    return { ...this.#state, ariVersion: this.options.ariVersion }
  }
  guide(): { guide: string; workshop: FrontendWorkshop } & FrontendLibraryEvent {
    return {
      guide: frontendAuthoringGuide,
      workshop: {
        ariVersion: this.options.ariVersion,
        repository: this.options.repository,
        refs: this.options.refs,
        sources: this.#sources,
        tools: join(this.options.root, 'tools'),
      },
      ...this.list(),
    }
  }
  sourceFolder(id: string): string {
    return join(this.#sources, id)
  }

  /** Reads the library. Returns the page the window should open with, or null for Ari's own. */
  async load(): Promise<string | null> {
    const raw = await readFile(this.#file, 'utf8').catch(() => null)
    if (raw === null) return null
    try {
      const parsed = frontendStateSchema.parse(JSON.parse(raw))
      // Build names become paths; one that points elsewhere is not ours.
      const frontends = parsed.frontends.filter((entry) => /^[\w-]+$/.test(entry.build))
      this.#state = {
        frontends,
        active: frontends.some((entry) => entry.id === parsed.active) ? parsed.active : null,
      }
    } catch (error) {
      log.warn('the frontend library could not be read; using the built-in window', {
        error: String(error),
      })
      return null
    }
    const active = this.active
    if (!active) return null
    if (await isFile(this.#index(active))) return this.#index(active)
    await this.#fallBack(active, 'Its files are missing.')
    return null
  }

  /** Watches the page `load` returned come up. Call it right after opening the window. */
  watchLaunch(): void {
    const active = this.active
    if (!active) return
    void this.#queue(async () => {
      const { problem } = await this.#await(this.#ms.launch)
      if (problem === null) return this.#clearProblem(active.id)
      // Their choice, not a fault; `restore` is next in the queue.
      if (problem === WENT_BACK) return
      this.options.window.open(null)
      await this.#fallBack(active, problem)
    })
  }

  /** Installs a build, or picks one already here, and shows it. */
  use(input: FrontendUse): Promise<{ id: string; warnings: string[] }> {
    return this.#queue(async () => {
      const known = this.#find(input.id)
      if (!input.directory && !known)
        throw new Error(`There is no frontend called ${input.id}. Build it first.`)
      if (!known && this.#state.frontends.length >= MAX_FRONTENDS)
        throw new Error(`Ari keeps at most ${MAX_FRONTENDS} frontends. Remove one first.`)

      let next = known as CustomFrontend
      if (input.directory) {
        const build = await this.#copyBuild(input.id, input.directory)
        next = {
          id: input.id,
          name: input.name ?? known?.name ?? input.id,
          build: build.name,
          ariVersion: build.ariVersion,
          updatedAt: Date.now(),
          problem: null,
        }
        const allowed =
          known !== undefined ||
          (await this.options.window
            .confirm({ name: next.name, directory: input.directory })
            .catch(() => false))
        if (!allowed) {
          await this.#discard(next.build)
          throw new Error('The user did not allow this frontend. Nothing changed.')
        }
      }

      const before = this.active
      const { problem, errors } = await this.#show(next)
      if (problem !== null) {
        this.options.window.open(before ? this.#index(before) : null)
        if (next.build !== known?.build) await this.#discard(next.build)
        throw new Error(
          [
            `The new window did not start, so Ari went back to the previous one. ${problem}`,
            ...errors,
          ].join('\n'),
        )
      }
      await this.#save({
        active: next.id,
        frontends: known
          ? this.#state.frontends.map((entry) =>
              entry.id === next.id ? { ...next, problem: null } : entry,
            )
          : [...this.#state.frontends, next],
      })
      if (known && known.build !== next.build) await this.#discard(known.build)
      return { id: next.id, warnings: errors }
    })
  }

  /** Back to Ari's own window. Works whatever state the current page is in. */
  restore(): Promise<FrontendLibraryEvent> {
    // An attempt still waiting would hold the queue, and the user wants out now.
    this.#attempt?.settle(WENT_BACK)
    return this.#queue(async () => {
      if (this.#state.active === null) return this.list()
      this.options.window.open(null)
      return this.#save({ ...this.#state, active: null })
    })
  }

  remove(id: string): Promise<FrontendLibraryEvent> {
    return this.#queue(async () => {
      const entry = this.#find(id)
      if (this.#state.active === id) this.options.window.open(null)
      const event = await this.#save({
        active: this.#state.active === id ? null : this.#state.active,
        frontends: this.#state.frontends.filter((frontend) => frontend.id !== id),
      })
      if (entry) await this.#discard(entry.build)
      await rm(this.sourceFolder(id), { recursive: true, force: true, maxRetries: 3 }).catch(
        (error: unknown) =>
          log.warn('a frontend source folder is still in use', { id, error: String(error) }),
      )
      return event
    })
  }

  /** The page reported that it mounted, or that it crashed while it was coming up. */
  ready(problem?: string): void {
    this.#attempt?.settle(problem ? `It crashed: ${problem}` : null)
  }
  /** The page's scripts have all run. */
  loaded(): void {
    this.#attempt?.loaded?.()
  }
  /** An error the page logged; kept while it is coming up. */
  logged(message: string): void {
    const errors = this.#attempt?.errors
    // An agent reads these: embedded files and repeats say nothing and cost a lot.
    const line = message.replace(/(data:[\w/+.-]+;base64,)[\w+/=.]+/g, '$1…').slice(0, 600)
    if (errors && errors.length < 12 && !errors.includes(line)) errors.push(line)
  }
  /** The page could not load. True when this library deals with it. */
  failed(problem: string): boolean {
    if (this.#attempt) {
      this.#attempt.settle(problem)
      return true
    }
    return this.#rescue(problem)
  }
  /** The page's process died. False leaves the usual reload to the caller. */
  crashed(reason: string): boolean {
    if (this.#attempt) return this.failed(`Its process ended (${reason}).`)
    if (!this.active) return false
    const again = Date.now() - this.#lastCrash < CRASH_WINDOW_MS
    this.#lastCrash = Date.now()
    return again ? this.#rescue(`It crashed twice in a minute (${reason}).`) : false
  }

  #rescue(problem: string): boolean {
    const active = this.active
    if (!active) return false
    this.options.window.open(null)
    void this.#queue(() => this.#fallBack(active, problem))
    return true
  }

  async #show(frontend: CustomFrontend) {
    const waiting = this.#await(this.#ms.switch)
    this.options.window.open(this.#index(frontend))
    return waiting
  }

  /** Waits for the page being opened, then a moment more for errors it throws at once. */
  async #await(timeoutMs: number): Promise<{ problem: string | null; errors: string[] }> {
    const errors: string[] = []
    const settled = await new Promise<string | null>((resolve) => {
      const giveUp = () => resolve('It did not finish starting.')
      let timer = setTimeout(giveUp, timeoutMs)
      this.#attempt = {
        errors,
        loaded: () => {
          clearTimeout(timer)
          timer = setTimeout(giveUp, this.#ms.loaded)
        },
        settle: (problem) => {
          clearTimeout(timer)
          resolve(problem)
        },
      }
    })
    if (settled !== null) {
      this.#attempt = null
      return { problem: settled, errors }
    }
    const late = await new Promise<string | null>((resolve) => {
      const timer = setTimeout(() => resolve(null), this.#ms.settle)
      this.#attempt = {
        errors,
        settle: (problem) => {
          // A second ready is the same page mounting again, not a verdict.
          if (problem === null) return
          clearTimeout(timer)
          resolve(problem)
        },
      }
    })
    this.#attempt = null
    return { problem: late, errors }
  }

  async #copyBuild(id: string, directory: string) {
    if (!isAbsolute(directory)) throw new Error('Give the full path of the build folder.')
    const source = await realpath(directory).catch(() => null)
    if (!source || !(await isFile(join(source, 'index.html'))))
      throw new Error(`There is no index.html in ${directory}. Build the frontend first.`)
    await checkBuild(source)
    const manifest = await readFile(join(source, FRONTEND_MANIFEST), 'utf8')
      .then((raw) => frontendManifestSchema.parse(JSON.parse(raw)))
      .catch(() => null)
    const name = `${id}-${randomUUID().slice(0, 8)}`
    await mkdir(this.#builds, { recursive: true })
    try {
      await cp(source, join(this.#builds, name), { recursive: true })
    } catch (error) {
      await this.#discard(name)
      throw error
    }
    return { name, ariVersion: manifest?.ariVersion ?? null }
  }

  async #discard(build: string): Promise<void> {
    await rm(join(this.#builds, build), { recursive: true, force: true, maxRetries: 3 }).catch(
      (error: unknown) => log.warn('an old frontend build stayed behind', { error: String(error) }),
    )
  }

  async #fallBack(frontend: CustomFrontend, problem: string): Promise<void> {
    log.warn('a custom frontend was taken out of the window', { id: frontend.id, problem })
    await this.#save({
      active: null,
      frontends: this.#state.frontends.map((entry) =>
        entry.id === frontend.id ? { ...entry, problem } : entry,
      ),
    })
  }
  async #clearProblem(id: string): Promise<void> {
    if (!this.#find(id)?.problem) return
    await this.#save({
      ...this.#state,
      frontends: this.#state.frontends.map((entry) =>
        entry.id === id ? { ...entry, problem: null } : entry,
      ),
    })
  }

  async #save(state: FrontendState): Promise<FrontendLibraryEvent> {
    // The window has already changed; a failed write must not claim it did not.
    this.#state = state
    this.options.publish(this.list())
    try {
      await writeAtomic(this.#file, JSON.stringify(state, null, 2))
    } catch (error) {
      log.warn('the frontend choice could not be saved', { error: String(error) })
    }
    return this.list()
  }

  #queue<T>(job: () => Promise<T>): Promise<T> {
    const next = this.#jobs.then(job)
    this.#jobs = next.catch(() => undefined)
    return next
  }

  /** Removes builds no entry points at, left by a crash between copy and save. */
  async sweep(): Promise<void> {
    await this.#queue(async () => {
      const used = new Set(this.#state.frontends.map((entry) => entry.build))
      const names = await readdir(this.#builds).catch(() => [])
      for (const name of names) if (!used.has(name)) await this.#discard(name)
    })
  }
}

async function isFile(path: string): Promise<boolean> {
  return lstat(path).then(
    (info) => info.isFile(),
    () => false,
  )
}

/** A build is plain files of a sane size; a link in it could reach anywhere on the disk. */
async function checkBuild(root: string): Promise<void> {
  let bytes = 0
  let files = 0
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) continue
    if (!entry.isFile()) throw new Error(`${entry.name} is a link. A build must hold plain files.`)
    files++
    bytes += (await lstat(join(entry.parentPath, entry.name))).size
    if (files > BUILD_MAX_FILES || bytes > BUILD_MAX_BYTES)
      throw new Error('This folder is too large to be a build of the Ari window.')
  }
}
