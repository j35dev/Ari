import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { lstat, mkdir, mkdtemp, readdir, rename, rm, rmdir } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { otherCloneUrl, parseCloneUrl, shareableCloneUrl } from '@ari/contracts/clone-url'
import type { CloneSource, ProjectClone } from '@ari/contracts/remote'
import { RepositoryGit } from '@ari/engine/git'
import { createLogger } from '@ari/shared/logger'
import { checkPath, choosePlace, numbered, type ProjectCreateDeps } from './project-create'
import { normalizeRepositoryRemote, readGitRemotes } from './remote-host-metadata'

const log = createLogger('desktop:project-clone')
const TIMEOUT_MS = 60 * 60_000
const TEMP_PREFIX = '.ari-clone-'
/** Finished clones stay this many deep, so a client that was away still reads its outcome. */
const MAX_KEPT = 200

type CloneError = NonNullable<ProjectClone['error']>
type Progress = Pick<ProjectClone, 'stage' | 'percent'>

export interface ProjectCloneDeps {
  /** Decides where projects go on this computer; no caller ever names a folder. */
  place: () => ProjectCreateDeps
  /** A folder here that already holds this repository, so that one is opened instead of cloned. */
  existing: (repositoryKey: string) => Promise<string | null>
  register: (path: string, name?: string) => Promise<{ id: string; name: string }>
  env?: () => Promise<NodeJS.ProcessEnv>
  timeoutMs?: number
}

interface Job {
  key: string
  url: string
  /** The repository's own name, which the folder is called after. */
  repository: string
  name: string
  host: string
  status: 'running' | 'done' | 'failed' | 'cancelled'
  progress: Progress
  projectId: string | null
  existing: boolean
  error: CloneError | null
  stop: AbortController
  /** How many requests wait for it; it stops only when none is left. */
  waiting: number
  finished: Promise<void>
}
interface Request {
  job: Job
  cancelled: boolean
}

class CloneFailure extends Error {
  constructor(readonly error: CloneError) {
    super(error.code)
  }
}

/**
 * Clones repositories into this computer's projects folder. A clone belongs to
 * this service and not to the connection that asked for it, so a client that
 * drops out asks again with its own id and finds it where it is.
 */
export class ProjectClones {
  readonly #deps: ProjectCloneDeps
  readonly #requests = new Map<string, Request>()
  #disposed = false

  constructor(deps: ProjectCloneDeps) {
    this.#deps = deps
  }

  /** `owner` is the device asking, so no device can read or stop another's clone. */
  start(
    owner: string,
    input: { cloneId: string; url: string; name?: string },
  ): { ok: true; clone: ProjectClone } | { ok: false; reason: string } {
    const id = JSON.stringify([owner, input.cloneId])
    const known = this.#requests.get(id)
    if (known) return { ok: true, clone: view(input.cloneId, known) }
    const parsed = parseCloneUrl(input.url)
    if (!parsed.ok) return parsed
    const key = normalizeRepositoryRemote(parsed.url)
    if (key === null) return { ok: false, reason: 'This is not the address of a repository.' }
    if (this.#disposed) return { ok: false, reason: 'Ari is closing on this machine.' }
    // Two chats waiting for one repository share its clone.
    let job = [...this.#requests.values()].find(
      ({ job }) => job.key === key && job.status === 'running' && !job.stop.signal.aborted,
    )?.job
    if (job) job.waiting++
    else {
      job = {
        key,
        url: parsed.url,
        repository: parsed.name,
        name: input.name ?? parsed.name,
        host: parsed.host,
        status: 'running',
        progress: { stage: 'connecting', percent: null },
        projectId: null,
        existing: false,
        error: null,
        stop: new AbortController(),
        waiting: 1,
        finished: Promise.resolve(),
      }
      job.finished = this.#run(job)
    }
    const request = { job, cancelled: false }
    this.#requests.set(id, request)
    for (const [old, { job: done }] of this.#requests) {
      if (this.#requests.size <= MAX_KEPT) break
      if (done.status !== 'running') this.#requests.delete(old)
    }
    return { ok: true, clone: view(input.cloneId, request) }
  }

  get(owner: string, cloneId: string): ProjectClone | null {
    const request = this.#requests.get(JSON.stringify([owner, cloneId]))
    return request ? view(cloneId, request) : null
  }

  /** False when there was nothing left to stop. */
  cancel(owner: string, cloneId: string): boolean {
    const request = this.#requests.get(JSON.stringify([owner, cloneId]))
    if (!request || request.cancelled) return request?.cancelled === true
    // Once the folder is in place the project is there, and taking it back would lose it.
    if (request.job.status !== 'running' || request.job.progress.stage === 'adding') return false
    request.cancelled = true
    if (--request.job.waiting === 0) request.job.stop.abort()
    return true
  }

  /** Stops every clone and waits until their folders are gone. */
  async dispose(): Promise<void> {
    this.#disposed = true
    const running = [...this.#requests.values()].map(({ job }) => job)
    for (const job of running) job.stop.abort()
    await Promise.all(running.map((job) => job.finished))
  }

  async #run(job: Job): Promise<void> {
    let temp: string | null = null
    try {
      const existing = await this.#deps.existing(job.key)
      job.stop.signal.throwIfAborted()
      if (existing !== null) {
        job.progress = { stage: 'adding', percent: null }
        job.existing = true
        finish(job, await this.#deps.register(existing))
        return
      }
      const place = this.#deps.place()
      const { parent, slug } = await choosePlace(place, { name: job.repository })
      await mkdir(parent, { recursive: true })
      await sweep(parent)
      // Beside where it will end up, so moving it there is one step.
      temp = await mkdtemp(join(parent, TEMP_PREFIX))
      const folder = await this.#clone(job, temp)
      job.stop.signal.throwIfAborted()
      job.progress = { stage: 'adding', percent: null }
      const path = await moveIntoPlace(place, folder, parent, slug)
      try {
        finish(job, await this.#deps.register(path, job.name))
      } catch (error) {
        // Made a moment ago by this clone; a clone that failed leaves nothing behind.
        await remove(path)
        throw error
      }
    } catch (error) {
      if (job.stop.signal.aborted) job.status = 'cancelled'
      else {
        job.error = error instanceof CloneFailure ? error.error : systemFailure(error)
        job.status = 'failed'
        log.warn('clone failed', { code: job.error.code })
      }
    } finally {
      if (temp) await remove(temp)
    }
  }

  async #clone(job: Job, temp: string): Promise<string> {
    const env = await cloneEnvironment((await this.#deps.env?.()) ?? process.env, temp)
    const attempt = async (url: string, folder: string): Promise<string> => {
      job.progress = { stage: 'connecting', percent: null }
      const ended = await runClone(url, temp, folder, {
        env,
        signal: job.stop.signal,
        timeoutMs: this.#deps.timeoutMs ?? TIMEOUT_MS,
        onProgress: (progress) => {
          job.progress = progress
        },
      })
      job.stop.signal.throwIfAborted()
      if (ended !== null) throw new CloneFailure(explain(ended, job.host))
      return join(temp, folder)
    }
    try {
      return await attempt(job.url, 'repository')
    } catch (error) {
      const other = otherCloneUrl(job.url)
      if (
        other === null ||
        !(error instanceof CloneFailure) ||
        !['no-access', 'host-key'].includes(error.error.code)
      )
        throw error
      // The machine may be signed in for the other protocol, or for none and the repository is public.
      return await attempt(other, 'repository-2').catch((second: unknown) => {
        throw job.stop.signal.aborted ? second : error
      })
    }
  }
}

function finish(job: Job, project: { id: string; name: string }): void {
  job.projectId = project.id
  job.name = project.name.slice(0, 120)
  job.status = 'done'
}

function view(cloneId: string, { job, cancelled }: Request): ProjectClone {
  return {
    cloneId,
    name: job.name,
    status: cancelled ? 'cancelled' : job.status,
    ...job.progress,
    projectId: cancelled ? null : job.projectId,
    existing: job.existing,
    error: cancelled ? null : job.error,
  }
}

/** On Windows a program git started can hold a file for a moment after it ended. */
async function remove(path: string): Promise<void> {
  await rm(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(
    (error: unknown) =>
      log.warn('clone folder could not be removed', {
        code: (error as NodeJS.ErrnoException).code ?? 'unknown',
      }),
  )
}

/** What a crash left behind. Older than any clone may take, so never one still running. */
async function sweep(parent: string): Promise<void> {
  const names = await readdir(parent).catch(() => [])
  for (const name of names) {
    if (!name.startsWith(TEMP_PREFIX)) continue
    const info = await lstat(join(parent, name)).catch(() => null)
    if (info?.isDirectory() && Date.now() - info.mtimeMs > 2 * TIMEOUT_MS)
      await remove(join(parent, name))
  }
}

const exists = (path: string): Promise<boolean> =>
  lstat(path).then(
    () => true,
    () => false,
  )

/** Moves a finished clone to the first free folder name, never onto one that is there. */
async function moveIntoPlace(
  place: ProjectCreateDeps,
  from: string,
  parent: string,
  slug: string,
): Promise<string> {
  for (let suffix = 1; ; suffix++) {
    const folder = await checkPath(place, join(parent, numbered(slug, suffix)))
    if (process.platform !== 'win32') {
      // Making the folder claims the name; the move then replaces that empty folder.
      try {
        await mkdir(folder)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue
        throw error
      }
      try {
        await rename(from, folder)
        return folder
      } catch (error) {
        await rmdir(folder).catch(() => undefined)
        throw error
      }
    }
    // Windows refuses to move onto a folder, and for a moment while a scanner reads the new files.
    for (let attempt = 0; !(await exists(folder)); attempt++) {
      try {
        await rename(from, folder)
        return folder
      } catch (error) {
        if (attempt >= 15) throw error
        await pause(200)
      }
    }
  }
}

/** The machine's own sign-ins, and nothing that could stop to ask for one. */
async function cloneEnvironment(base: NodeJS.ProcessEnv, cwd: string): Promise<NodeJS.ProcessEnv> {
  const configured =
    base['GIT_SSH_COMMAND'] ??
    (await new RepositoryGit(cwd)
      .run(['config', '--get', 'core.sshCommand'], { allowExitOne: true, timeoutMs: 5000 })
      .then((read) => (read.ok && read.value.trim() ? read.value.trim() : undefined))) ??
    (base['GIT_SSH'] === undefined ? 'ssh' : undefined)
  const ssh =
    configured !== undefined && /(?:^|[\\/"'])ssh(?:\.exe)?["']?(?:\s|$)/i.test(configured)
      ? `${configured} -o BatchMode=yes -o ConnectTimeout=20 -o ServerAliveInterval=15`
      : configured
  const env: NodeJS.ProcessEnv = {
    ...base,
    LC_ALL: 'C',
    // Overrides the user's own settings: no address, redirect or rewrite reaches a local file or program.
    GIT_ALLOW_PROTOCOL: 'http:https:ssh',
    GIT_TERMINAL_PROMPT: '0',
    GIT_ASKPASS: '',
    SSH_ASKPASS: '',
    SSH_ASKPASS_REQUIRE: 'never',
    GCM_INTERACTIVE: 'never',
    ...(ssh === undefined ? {} : { GIT_SSH_COMMAND: ssh }),
  }
  // Each of these would send the clone into another repository.
  for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY'])
    delete env[name]
  return env
}

const STAGES: readonly (readonly [RegExp, ProjectClone['stage']])[] = [
  [/^remote: (?:Enumerating|Counting|Compressing) objects/, 'connecting'],
  [/^Receiving objects/, 'downloading'],
  [/^Resolving deltas/, 'unpacking'],
  [/^(?:Updating|Checking out) files/, 'unpacking'],
  [/^Filtering content/, 'downloading'],
]

/** One of git's progress lines, or null for anything else it says. */
export function parseCloneProgress(line: string): Progress | null {
  const stage = STAGES.find(([pattern]) => pattern.test(line))?.[1]
  if (stage === undefined) return null
  const percent = /:\s+(\d{1,3})%/.exec(line)?.[1]
  return {
    stage,
    percent:
      stage === 'connecting' || percent === undefined ? null : Math.min(100, Number(percent)),
  }
}

interface Ended {
  missing: boolean
  timedOut: boolean
  said: string
}

/** Resolves to null when the clone is complete, and to how it ended otherwise. */
function runClone(
  url: string,
  cwd: string,
  folder: string,
  options: {
    env: NodeJS.ProcessEnv
    signal: AbortSignal
    timeoutMs: number
    onProgress: (progress: Progress) => void
  },
): Promise<Ended | null> {
  return new Promise((resolve) => {
    const child = spawn(
      'git',
      [
        ...[
          '-c',
          'core.longpaths=true',
          '-c',
          'core.askPass=',
          '-c',
          'credential.interactive=false',
        ],
        // A connection that has gone quiet ends, instead of waiting for the hour to run out.
        ...['-c', 'http.lowSpeedLimit=1', '-c', 'http.lowSpeedTime=120'],
        ...['clone', '--progress', '--', url, folder],
      ],
      {
        cwd,
        env: options.env,
        shell: false,
        windowsHide: true,
        // Its own process group, so what git starts is stopped with it.
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'ignore', 'pipe'],
      },
    )
    let timedOut = false
    let said = ''
    let rest = ''
    const stop = (): void => killTree(child)
    const timer = setTimeout(() => {
      timedOut = true
      stop()
    }, options.timeoutMs)
    const end = (result: Ended | null): void => {
      clearTimeout(timer)
      options.signal.removeEventListener('abort', stop)
      resolve(result)
    }
    child.stderr.on('data', (chunk: Buffer) => {
      const lines = (rest + chunk.toString('utf8')).split(/[\r\n]+/)
      rest = (lines.pop() ?? '').slice(-4096)
      for (const line of lines) {
        const progress = parseCloneProgress(line)
        if (progress) options.onProgress(progress)
        else said = `${said}\n${line}`.slice(-4096)
      }
    })
    child.once('error', (error: NodeJS.ErrnoException) =>
      end({ missing: error.code === 'ENOENT', timedOut, said }),
    )
    child.once('close', (code) =>
      end(code === 0 && !timedOut ? null : { missing: false, timedOut, said: `${said}\n${rest}` }),
    )
    if (options.signal.aborted) stop()
    else options.signal.addEventListener('abort', stop, { once: true })
  })
}

function killTree(child: ChildProcess): void {
  if (child.pid === undefined || child.exitCode !== null) return
  if (process.platform === 'win32')
    execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () =>
      child.kill(),
    )
  else
    try {
      process.kill(-child.pid, 'SIGTERM')
    } catch {
      child.kill()
    }
}

/** Git's own words stay here: they can hold addresses, user names and folders. */
export function explain({ missing, timedOut, said }: Ended, host: string): CloneError {
  if (missing)
    return {
      code: 'no-git',
      message: 'Git is not installed on this machine. Install it there, then try again.',
    }
  if (timedOut)
    return { code: 'unreachable', message: 'The clone took longer than an hour and was stopped.' }
  if (/Host key verification failed|REMOTE HOST IDENTIFICATION HAS CHANGED/i.test(said))
    return {
      code: 'host-key',
      message: `This machine does not know the SSH key of ${host} yet. Connect to it once in a terminal there to check and accept it.`,
    }
  if (/No space left on device|Disk quota exceeded|not enough space/i.test(said))
    return { code: 'disk', message: 'There is not enough free space on this machine.' }
  if (/Could not resolve host/i.test(said))
    return {
      code: 'unreachable',
      message: `This machine could not find ${host}. Check the address and the machine’s network.`,
    }
  if (
    /Connection (?:refused|timed out|reset|closed)|Failed to connect|Network is unreachable|Operation too slow|SSL|certificate/i.test(
      said,
    )
  )
    return {
      code: 'unreachable',
      message: `This machine could not reach ${host}. Check its network, then try again.`,
    }
  if (
    /Authentication failed|could not read (?:Username|Password)|Permission denied|terminal prompts disabled|user interactivity has been disabled|unable to get password|Access denied|Invalid username|not found|does not exist|Could not read from remote repository|returned error: 40[134]\b/i.test(
      said,
    )
  )
    return {
      code: 'no-access',
      // Git hosts answer the same for a missing and a private one, so the text says both.
      message: `This repository does not exist, or this machine may not read it. Check the address, and if it is private, sign in to Git there${
        host === 'github.com'
          ? ', for example with “gh auth login”'
          : host === 'gitlab.com'
            ? ', for example with “glab auth login”'
            : ' or give it an SSH key'
      }.`,
    }
  if (/early EOF|unexpected disconnect|RPC failed/i.test(said))
    return {
      code: 'unreachable',
      message: `The connection to ${host} broke off before everything was downloaded. Try again.`,
    }
  return { code: 'failed', message: 'Git could not clone this repository on this machine.' }
}

function systemFailure(error: unknown): CloneError {
  const code = (error as NodeJS.ErrnoException).code
  if (code === 'ENOSPC' || code === 'EDQUOT')
    return { code: 'disk', message: 'There is not enough free space on this machine.' }
  if (['EACCES', 'EPERM', 'EROFS'].includes(code ?? ''))
    return { code: 'failed', message: 'Ari may not save in the projects folder on this machine.' }
  return { code: 'failed', message: 'The repository could not be added on this machine.' }
}

/** Where another machine could clone this folder from, and whether it would miss something. */
export async function readCloneSource(path: string): Promise<CloneSource> {
  // The one the sidebar groups the project by, so both checkouts end up in one group.
  const remotes = (await readGitRemotes(path)) ?? []
  const usable = remotes
    .flatMap(({ name, url }) => {
      const shared = shareableCloneUrl(url)
      return shared === null ? [] : [{ name, url: shared }]
    })
    .sort((a, b) => a.name.localeCompare(b.name, 'en'))
  const url = (
    usable.find(({ name }) => name === 'origin') ??
    usable.find(({ name }) => name === 'upstream') ??
    usable[0]
  )?.url
  if (url === undefined) return { url: null, unpushed: false }
  const git = new RepositoryGit(path)
  const options = { timeoutMs: 10_000, maxBytes: 4 * 1024 * 1024 }
  const [changes, commits] = await Promise.all([
    git.run(['status', '--porcelain'], options),
    git.run(['rev-list', '--max-count=1', 'HEAD', '--not', '--remotes'], options),
  ])
  return {
    url,
    unpushed: (changes.ok && changes.value !== '') || (commits.ok && commits.value !== ''),
  }
}
