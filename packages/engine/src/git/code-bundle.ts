import { spawn } from 'node:child_process'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdtemp, open, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { ControlFailure } from '@ari/contracts/agent-control'
import { RepositoryGit } from './repository-git'

/**
 * Code on its way to or from another machine, as one Git bundle with one commit
 * and what the other side lacks of it. What comes in is not trusted: it is
 * checked before any ref names it, and nothing it holds is checked out or run.
 */

const oid = /^[a-f0-9]{40,64}$/
const MAX_HEADER_BYTES = 256 * 1024
/** What a small bundle may grow into once unpacked. */
const MAX_UNPACKED_BYTES = 1024 * 1024 * 1024
/** The largest single object Git may unpack in memory. */
const MAX_OBJECT = '256m'
/** Files and folders in one commit, and how deep folders go. */
const MAX_PATHS = 2_000_000
const MAX_DEPTH = 500
const TIMEOUT_MS = 5 * 60_000
/** Commits near the tip are listed one by one, and ever fewer of the older ones. */
const NEAREST_COMMITS = 400
const OLDER_COMMITS = 200
const REF_TIPS = 300
/** More would not fit on a Windows command line, and the nearest ones already say it all. */
const MAX_EXCLUDED = 200

const refused = (message: string): ControlFailure => new ControlFailure('code_refused', message)

async function read(
  cwd: string,
  args: string[],
  input?: string,
  encoding: 'utf8' | 'latin1' = 'utf8',
): Promise<string> {
  const result = await new RepositoryGit(cwd).run(args, {
    maxBytes: 64 * 1024 * 1024,
    timeoutMs: TIMEOUT_MS,
    encoding,
    // Asking what is here must not make a partial clone download it.
    env: { GIT_NO_LAZY_FETCH: '1' },
    ...(input === undefined ? {} : { input }),
  })
  if (!result.ok) throw new ControlFailure('code_transfer_failed', result.error.message)
  return result.value
}
const lines = (text: string): string[] => text.split('\n').filter((line) => line !== '')

/** Commits the other side may already have: some of this one's history, and every branch tip. */
export async function offeredCommits(cwd: string, commit: string): Promise<string[]> {
  const [history, tips] = await Promise.all([
    read(cwd, ['rev-list', '--topo-order', commit, '--']),
    read(cwd, [
      'for-each-ref',
      '--sort=-committerdate',
      `--count=${REF_TIPS}`,
      '--format=%(objectname)',
      'refs/remotes',
      'refs/heads',
    ]),
  ])
  const all = lines(history)
  const offered = all.slice(0, NEAREST_COMMITS)
  for (let at = NEAREST_COMMITS, step = 1, n = 0; at < all.length && n < OLDER_COMMITS; n++) {
    offered.push(all[at]!)
    step = Math.ceil(step * 1.1)
    at += step
  }
  const root = all.at(-1)
  return [...new Set([...offered, ...lines(tips), ...(root === undefined ? [] : [root])])]
}

/** Which of these commits this repository has. */
export async function knownCommits(cwd: string, commits: readonly string[]): Promise<string[]> {
  const asked = commits.filter((commit) => oid.test(commit))
  if (asked.length === 0) return []
  const found = await read(
    cwd,
    ['cat-file', '--batch-check=%(objectname) %(objecttype)'],
    `${asked.join('\n')}\n`,
  )
  return lines(found).flatMap((line) => (line.endsWith(' commit') ? [line.split(' ')[0]!] : []))
}

/**
 * Writes what `ref` names, without the history of `known`, and gives up as soon
 * as it grows past `limit`.
 */
export async function writeCodeBundle(
  cwd: string,
  input: {
    file: string
    ref: string
    known: readonly string[]
    limit: number
    signal?: AbortSignal
  },
): Promise<number> {
  const child = spawn(
    'git',
    [
      '-c',
      'core.longpaths=true',
      'bundle',
      'create',
      '--quiet',
      '-',
      input.ref,
      ...input.known.slice(0, MAX_EXCLUDED).map((commit) => `^${commit}`),
    ],
    {
      cwd,
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      signal: input.signal
        ? AbortSignal.any([input.signal, AbortSignal.timeout(TIMEOUT_MS)])
        : AbortSignal.timeout(TIMEOUT_MS),
    },
  )
  const exit = ended(child)
  let bytes = 0
  let tooLarge = false
  try {
    await pipeline(
      child.stdout,
      async function* (source: AsyncIterable<Buffer>) {
        for await (const chunk of source) {
          bytes += chunk.length
          if (bytes > input.limit) {
            tooLarge = true
            return
          }
          yield chunk
        }
      },
      createWriteStream(input.file, { flags: 'wx', mode: 0o600 }),
    )
  } catch {
    // The exit code below says whether Git itself failed.
  }
  if (tooLarge) child.kill()
  const code = await exit
  input.signal?.throwIfAborted()
  if (tooLarge)
    throw new ControlFailure(
      'code_too_large',
      `The changes are larger than ${Math.round(input.limit / 1024 / 1024)} MB, the most Ari sends between machines. Push the branch to the Git remote, or leave large files out.`,
    )
  if (code !== 0) throw new ControlFailure('code_transfer_failed', 'Git could not pack the changes.')
  return bytes
}

function ended(child: ReturnType<typeof spawn>): Promise<number | null> {
  return new Promise((resolve) => {
    child.once('error', () => resolve(null))
    child.once('close', resolve)
  })
}

/** Where the pack begins, once the header names exactly the commit that was announced. */
async function packOffset(file: string, commit: string): Promise<number> {
  const handle = await open(file, 'r')
  let text: string
  try {
    const head = Buffer.alloc(MAX_HEADER_BYTES)
    const { bytesRead } = await handle.read(head, 0, head.length, 0)
    text = head.subarray(0, bytesRead).toString('latin1')
  } finally {
    await handle.close()
  }
  const end = text.indexOf('\n\n')
  const [signature, ...entries] = text.slice(0, Math.max(0, end)).split('\n')
  if (end < 0 || !/^# v[23] git bundle$/.test(signature ?? ''))
    throw refused('What arrived is not a Git bundle.')
  const refs = entries.filter((line) => !/^[@-]/.test(line))
  if (
    entries.some((line) => line.startsWith('@') && !/^@object-format=sha(?:1|256)$/.test(line)) ||
    refs.length !== 1 ||
    refs[0]!.split(' ')[0] !== commit
  )
    throw refused('The Git bundle does not hold the announced commit.')
  return end + 2
}

/**
 * Takes in a bundle that must hold `commit`, and names it `ref`. The pack goes
 * straight to Git's own checker, which refuses broken objects and trees that
 * name a `.git`. No hook, filter, remote or setting has a part in this, and no
 * file outside Git's object store changes.
 */
export async function readCodeBundle(
  cwd: string,
  input: {
    file: string
    commit: string
    ref: string
    limit: number
    /** Set when the commit must be a change to exactly this one. */
    parent?: string
  },
): Promise<void> {
  if (!oid.test(input.commit) || !/^refs\/ari\/orchestration\/[A-Za-z0-9_-]+\/[A-Za-z0-9_/-]+$/.test(input.ref))
    throw refused('Invalid commit or ref.')
  const { size } = await stat(input.file)
  if (size > input.limit) throw refused('The Git bundle is too large.')
  const start = await packOffset(input.file, input.commit)
  const hooks = await mkdtemp(join(tmpdir(), 'ari-no-hooks-'))
  const isolated = ['-c', `core.hooksPath=${hooks}`, '-c', 'core.fsmonitor=false']
  try {
    const child = spawn(
      'git',
      [
        ...isolated,
        '-c',
        'core.longpaths=true',
        'index-pack',
        '--stdin',
        '--fix-thin',
        '--strict',
        `--max-input-size=${input.limit}`,
      ],
      {
        cwd,
        shell: false,
        windowsHide: true,
        stdio: ['pipe', 'ignore', 'ignore'],
        env: {
          ...process.env,
          GIT_TERMINAL_PROMPT: '0',
          GIT_NO_LAZY_FETCH: '1',
          GIT_ALLOC_LIMIT: MAX_OBJECT,
        },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      },
    )
    const exit = ended(child)
    // Git closes its end when it refuses the pack; the exit code tells that.
    await pipeline(createReadStream(input.file, { start }), child.stdin).catch(() => undefined)
    if ((await exit) !== 0)
      throw refused('Git refused the bundle: it is damaged, or builds on commits that are not here.')
    await inspect(cwd, input.commit, input.parent)
    await read(cwd, [...isolated, 'update-ref', input.ref, input.commit])
  } finally {
    await rm(hooks, { recursive: true, force: true })
  }
}

/** Everything the commit needs must be here, be no bomb, and be a change to `parent` alone. */
async function inspect(cwd: string, commit: string, parent?: string): Promise<void> {
  const [found] = await knownCommits(cwd, [commit])
  if (found !== commit) throw refused('The Git bundle does not hold the announced commit.')
  if (parent !== undefined) {
    const parents = (await read(cwd, ['rev-list', '--parents', '--max-count=1', commit, '--']))
      .trim()
      .split(' ')
      .slice(1)
    if (parents.length !== 1 || parents[0] !== parent)
      throw refused('The result does not build on the commit the agent started from.')
  }
  const objects = lines(
    await read(cwd, ['rev-list', '--objects', commit, '--not', ...(parent ? [parent] : ['--all'])]),
  ).map((line) => line.split(' ')[0]!)
  if (objects.length === 0) return
  const sizes = lines(
    await read(cwd, ['cat-file', '--batch-check=%(objectsize)'], `${objects.join('\n')}\n`),
  )
  if (sizes.reduce((sum, size) => sum + (Number(size) || 0), 0) > MAX_UNPACKED_BYTES)
    throw refused('The files in the Git bundle are too large.')
  await countPaths(cwd, commit)
}

/**
 * A few small folders that name each other many times over stand for more files
 * than any Git command here could walk. Each folder is read once and counted.
 */
async function countPaths(cwd: string, commit: string): Promise<void> {
  // The commit itself, its top folder, and then each folder below it once.
  const [, ...names] = lines(
    await read(cwd, ['rev-list', '--objects', '--no-walk', '--filter=blob:none', commit, '--']),
  ).map((line) => line.split(' ')[0]!)
  const root = names[0]
  if (root === undefined) throw refused('A folder in the Git bundle is missing.')
  const raw = await read(cwd, ['cat-file', '--batch'], `${names.join('\n')}\n`, 'latin1')
  const folders = new Map<string, { files: number; folders: string[] }>()
  for (let at = 0; at < raw.length;) {
    const start = raw.indexOf('\n', at) + 1
    const [name, type, size] = raw.slice(at, start - 1).split(' ')
    if (start === 0 || type !== 'tree') throw refused('A folder in the Git bundle is missing.')
    folders.set(name!, readTree(raw.slice(start, start + Number(size)), root.length / 2))
    at = start + Number(size) + 1
  }
  const counted = new Map<string, number>()
  const count = (name: string, depth: number): number => {
    const folder = folders.get(name)
    if (!folder || depth > MAX_DEPTH)
      throw refused('The folders in the Git bundle are nested too deep.')
    let paths = counted.get(name)
    if (paths === undefined) {
      paths = folder.folders.reduce((sum, child) => sum + count(child, depth + 1), folder.files + 1)
      counted.set(name, paths)
    }
    return paths
  }
  if (count(root, 0) > MAX_PATHS) throw refused('The Git bundle holds too many files.')
}

/** The raw form of a folder: mode, name and the bytes of an object id, one after the other. */
function readTree(raw: string, idBytes: number): { files: number; folders: string[] } {
  const folders: string[] = []
  let files = 0
  for (let at = 0; at < raw.length;) {
    const id = raw.indexOf('\0', at) + 1
    if (id === 0) throw refused('A folder in the Git bundle is damaged.')
    if (/^0*40000 /.test(raw.slice(at, at + 8)))
      folders.push(Buffer.from(raw.slice(id, id + idBytes), 'latin1').toString('hex'))
    else files++
    at = id + idBytes
  }
  return { files, folders }
}
