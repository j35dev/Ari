import { access, constants, lstat, readFile, realpath, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'

export interface GitRemote {
  name: string
  url: string
}

/** What one repository's own config file says, without the user's or the machine's. */
export interface LocalRemotes {
  /** Every URL in file order; a remote with several has several entries. */
  remotes: GitRemote[]
  /** The file includes others, which `git config --local` leaves out and plain `git config` reads. */
  includes: boolean
}

const MAX_CONFIG_BYTES = 1024 * 1024
const MAX_GIT_READS = 4
/** Each of these sends git to another repository or another file. */
const REDIRECTS = [
  'GIT_DIR',
  'GIT_COMMON_DIR',
  'GIT_WORK_TREE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_CONFIG',
]

/**
 * The remotes in a config file made only of plain lines, as `git config` lists them. Null hands the
 * file to git: quotes, escapes, line continuations and comments behind a value, settings that change
 * how the repository is read, and anything git might refuse.
 */
export function parseGitRemotes(text: string): LocalRemotes | null {
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]|\r(?!\n)/.test(text)) return null
  const found: LocalRemotes = { remotes: [], includes: false }
  let section: string | null = null
  let remote: string | null = null
  for (const raw of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    // Git's own idea of blank; trim() would also take a no-break space.
    const line = raw.replace(/^[ \t]+|[ \t]+$/g, '')
    if (line === '' || line.startsWith('#') || line.startsWith(';')) continue
    const header = /^\[([A-Za-z0-9-]+)(?:[ \t]+"([^"\\]+)")?\]$/.exec(line)
    if (header) {
      section = header[1]!.toLowerCase()
      remote = section === 'remote' ? (header[2] ?? null) : null
      if (section === 'extensions') return null
      if (section === 'include' || section === 'includeif') found.includes = true
      continue
    }
    const entry = /^([A-Za-z][A-Za-z0-9-]*)[ \t]*(?:=[ \t]*(.*))?$/.exec(line)
    if (!entry || section === null || /["\\]/.test(line)) return null
    const key = entry[1]!.toLowerCase()
    const value = entry[2]
    if (section === 'core') {
      if (key === 'worktree') return null
      if (key === 'repositoryformatversion' && !/^[01]$/.test(value ?? '')) return null
      // Git stops at a value it cannot read in either of these.
      if ((key === 'bare' || key === 'longpaths') && !/^(?:true|false)$/.test(value ?? ''))
        return null
    }
    if (remote === null || key !== 'url') continue
    if (value === undefined || /[ \t#;]/.test(value)) return null
    found.remotes.push({ name: remote, url: value })
  }
  return found
}

function isMissing(error: unknown): boolean {
  return ['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path)
    return true
  } catch (error) {
    if (isMissing(error)) return false
    throw error
  }
}

/** Git looks in every parent folder, and takes a folder with a HEAD of its own for a bare repository. */
async function insideRepository(path: string): Promise<boolean> {
  let folder = await realpath(path)
  for (;;) {
    if ((await exists(join(folder, '.git'))) || (await exists(join(folder, 'HEAD')))) return true
    const parent = dirname(folder)
    if (parent === folder) return false
    folder = parent
  }
}

/**
 * The remotes of the repository at `path`, read without starting git: a process each costs tens of
 * milliseconds, and project lists ask for every project at once. Null when only git can answer:
 * a linked worktree, a submodule, a folder inside a repository, or a config file beyond
 * {@link parseGitRemotes}.
 */
export async function readLocalRemotes(path: string): Promise<LocalRemotes | null> {
  if (REDIRECTS.some((name) => process.env[name] !== undefined)) return null
  const git = join(path, '.git')
  try {
    if (!(await exists(git)))
      return (await insideRepository(path)) ? null : { remotes: [], includes: false }
    const [folder, dir, shared, head] = await Promise.all([
      stat(path),
      lstat(git),
      exists(join(git, 'commondir')),
      readFile(join(git, 'HEAD'), 'utf8'),
      access(join(git, 'objects'), constants.X_OK),
      access(join(git, 'refs'), constants.X_OK),
    ])
    if (!dir.isDirectory() || shared) return null
    if (!/^(?:ref:\s*refs\/|[0-9a-f]{40})/.test(head)) return null
    // Git ignores a repository that belongs to somebody else, unless the user trusts it.
    const user = process.geteuid?.()
    if (user !== undefined && (folder.uid !== user || dir.uid !== user)) return null
    const config = join(git, 'config')
    if (!(await exists(config))) return { remotes: [], includes: false }
    if ((await stat(config)).size > MAX_CONFIG_BYTES) return null
    return parseGitRemotes(await readFile(config, 'utf8'))
  } catch (error) {
    // A folder that is gone has no remotes; one that cannot be read is git's to explain.
    if (isMissing(error) && !(await exists(path).catch(() => true)))
      return { remotes: [], includes: false }
    return null
  }
}

let running = 0
const waiting: (() => void)[] = []

/** Runs git for a project once a turn is free, so a long project list never starts one process each. */
export async function withGitTurn<T>(read: () => Promise<T>): Promise<T> {
  if (running >= MAX_GIT_READS) await new Promise<void>((resume) => waiting.push(resume))
  else running++
  try {
    return await read()
  } finally {
    const next = waiting.shift()
    if (next) next()
    else running--
  }
}
