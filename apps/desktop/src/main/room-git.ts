import { execFile } from 'node:child_process'
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  rmdir,
  stat,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { ROOM_ARTIFACT_BYTES, roomCommitSchema, type RoomBundle } from '@ari/contracts/rooms'

const DISPLAY_LIMIT = 60_000
const GIT_CONFIG = [
  '-c',
  'core.hooksPath=/dev/null',
  '-c',
  'gc.auto=0',
  '-c',
  'protocol.file.allow=always',
]

function git(
  cwd: string,
  args: string[],
  index?: string,
  isolated = false,
  input?: string | Buffer,
): Promise<Buffer> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0',
  }
  delete env['GIT_DIR']
  delete env['GIT_WORK_TREE']
  delete env['GIT_COMMON_DIR']
  delete env['GIT_INDEX_FILE']
  delete env['GIT_OBJECT_DIRECTORY']
  delete env['GIT_ALTERNATE_OBJECT_DIRECTORIES']
  if (isolated) {
    env['GIT_CONFIG_NOSYSTEM'] = '1'
    env['GIT_CONFIG_GLOBAL'] = '/dev/null'
    env['GIT_CONFIG_COUNT'] = '0'
    delete env['GIT_CONFIG_PARAMETERS']
  }
  if (index) env['GIT_INDEX_FILE'] = index
  return new Promise((resolve, reject) => {
    const child = execFile(
      'git',
      [...GIT_CONFIG, ...args],
      {
        cwd,
        env,
        encoding: 'buffer',
        maxBuffer: ROOM_ARTIFACT_BYTES + 8192,
        timeout: 40_000,
        windowsHide: true,
      },
      (error, stdout) => (error instanceof Error ? reject(error) : resolve(stdout)),
    )
    if (input !== undefined && child.stdin) {
      child.stdin.on('error', () => undefined)
      child.stdin.end(input)
    }
  })
}

async function temporary<T>(
  operation: (paths: { index: string; patch: string; bundle: string }) => Promise<T>,
): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'ari-room-'))
  const paths = {
    index: join(dir, 'index'),
    patch: join(dir, 'draft.patch'),
    bundle: join(dir, 'changes.bundle'),
  }
  try {
    return await operation(paths)
  } finally {
    await Promise.all(
      [...Object.values(paths), `${paths.index}.lock`].map((path) => rm(path, { force: true })),
    )
    // The directory contains only these operation-owned files.
    await rmdir(dir)
  }
}

function objectRef(commit: string): string {
  return `refs/ari-room/objects/${roomCommitSchema.parse(commit)}`
}

export async function roomGitHead(path: string): Promise<string> {
  try {
    return roomCommitSchema.parse(
      (await git(path, ['rev-parse', '--verify', 'HEAD^{commit}'])).toString().trim(),
    )
  } catch (cause) {
    throw new Error('Select a Git project with at least one commit.', { cause })
  }
}

export async function roomGitInitialize(
  path: string,
  project: string,
  base: string,
): Promise<void> {
  await mkdir(path, { recursive: true })
  await git(
    path,
    ['init', '--bare', '--template=', `--object-format=${base.length === 64 ? 'sha256' : 'sha1'}`],
    undefined,
    true,
  )
  await git(path, [
    'fetch',
    '--no-tags',
    '--no-write-fetch-head',
    '--',
    project,
    `${base}:${objectRef(base)}`,
  ])
}

export async function roomGitHas(path: string, commit: string): Promise<boolean> {
  try {
    await git(path, ['cat-file', '-e', `${roomCommitSchema.parse(commit)}^{commit}`])
    return true
  } catch {
    return false
  }
}

export async function roomGitAncestor(
  path: string,
  base: string,
  commit: string,
): Promise<boolean> {
  try {
    await git(path, [
      'merge-base',
      '--is-ancestor',
      roomCommitSchema.parse(base),
      roomCommitSchema.parse(commit),
    ])
    return true
  } catch (error) {
    if ((error as { code?: number | string }).code === 1) return false
    throw error
  }
}

export async function roomGitBundle(
  path: string,
  commit: string,
  have: string,
): Promise<RoomBundle> {
  return temporary(async ({ bundle }) => {
    const ref = objectRef(commit)
    await git(path, ['bundle', 'create', bundle, ref, `^${roomCommitSchema.parse(have)}`])
    if ((await stat(bundle)).size > ROOM_ARTIFACT_BYTES)
      throw new Error(
        'This revision exceeds the room transfer limit. Sync a more recent room revision first.',
      )
    return { commit, ref, data: (await readFile(bundle)).toString('base64') }
  })
}

export async function roomGitReceive(path: string, bundle: RoomBundle): Promise<void> {
  if (bundle.ref !== objectRef(bundle.commit)) throw new Error('The room sent an invalid revision.')
  await temporary(async ({ bundle: file }) => {
    await writeFile(file, Buffer.from(bundle.data, 'base64'))
    await git(path, ['bundle', 'verify', file])
    const heads = (await git(path, ['bundle', 'list-heads', file])).toString().trim()
    if (heads !== `${bundle.commit} ${bundle.ref}`)
      throw new Error('The room bundle did not contain the requested revision.')
    await git(path, [
      'fetch',
      '--no-tags',
      '--no-write-fetch-head',
      '--',
      file,
      `${bundle.ref}:${bundle.ref}`,
    ])
  })
}

export async function roomGitTrack(path: string, roomId: string, commit: string): Promise<void> {
  await git(path, ['update-ref', `refs/ari-room/rooms/${roomId}`, roomCommitSchema.parse(commit)])
}

export async function roomGitCheckout(path: string, target: string, commit: string): Promise<void> {
  const head = roomCommitSchema.parse(commit)
  const exists = await stat(target).then(
    () => true,
    (error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
      throw error
    },
  )
  if (exists) {
    const repo = async (cwd: string) =>
      realpath(
        (await git(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir']))
          .toString()
          .trim(),
      )
    if ((await repo(path)) !== (await repo(target)) || (await roomGitHead(target)) !== head)
      throw new Error(
        'This checkout has its own history. Open its project or create a checkout of a newer revision.',
      )
    return
  }
  await mkdir(dirname(target), { recursive: true })
  await git(path, ['worktree', 'add', '--detach', '--', target, head])
}

/** Build a pack of just the selected commit and its tracked tree. Its parents are deliberately absent. */
export async function roomGitStarter(
  path: string,
  commit: string,
): Promise<{ commit: string; data: string }> {
  roomCommitSchema.parse(commit)
  try {
    const tree = (await git(path, ['rev-parse', `${commit}^{tree}`], undefined, true))
      .toString()
      .trim()
    const listing = (await git(path, ['ls-tree', '-r', '-t', '-z', tree], undefined, true))
      .toString()
      .split('\x00')
    const objects = new Set([commit, tree])
    for (const row of listing) {
      const object = /^\d+ (?:blob|tree) ([a-f0-9]+)\t/.exec(row)?.[1]
      if (object) objects.add(object)
    }
    const pack = await git(
      path,
      ['pack-objects', '--stdout', '--no-reuse-delta'],
      undefined,
      true,
      `${[...objects].join('\n')}\n`,
    )
    if (pack.length > ROOM_ARTIFACT_BYTES) throw new Error('Starter size exceeds room limit.')
    return { commit, data: pack.toString('base64') }
  } catch (cause) {
    throw new Error(
      'The host could not prepare a starter checkout. Join with an existing clone of the project.',
      { cause },
    )
  }
}

export async function roomGitInstallStarter(
  target: string,
  commit: string,
  data: string,
): Promise<void> {
  const head = roomCommitSchema.parse(commit)
  const existing = await stat(target).then(
    () => true,
    (error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
      throw error
    },
  )
  if (existing) {
    if (await roomGitHas(target, head)) return
    throw new Error('The starter checkout path is already in use.')
  }
  const pack = Buffer.from(data, 'base64')
  if (!pack.length || pack.length > ROOM_ARTIFACT_BYTES || pack.toString('base64') !== data)
    throw new Error('The host sent an invalid starter checkout.')
  await mkdir(dirname(target), { recursive: true })
  const parent = await realpath(dirname(target))
  const pending = await mkdtemp(join(parent, 'pending-'))
  let installed = false
  try {
    const isolated = (args: string[], input?: Buffer) => git(pending, args, undefined, true, input)
    await isolated([
      'init',
      '--template=',
      '--initial-branch=room',
      `--object-format=${head.length === 64 ? 'sha256' : 'sha1'}`,
    ])
    await writeFile(join(pending, '.git', 'shallow'), `${head}\n`, { flag: 'wx' })
    await isolated(['index-pack', '--stdin', '--strict'], pack)
    await isolated(['update-ref', 'HEAD', head])
    await isolated(['fsck', '--connectivity-only', '--no-reflogs'])
    // Only used in a fresh, operation-owned directory.
    await isolated(['reset', '--hard', head])
    await rename(pending, target)
    installed = true
  } catch (cause) {
    throw new Error(
      'Ari could not open the starter checkout. You can retry or select an existing clone.',
      { cause },
    )
  } finally {
    if (!installed) {
      const resolved = await realpath(pending)
      if (/^pending-[a-z0-9]+$/i.test(relative(parent, resolved)))
        await rm(resolved, { recursive: true, force: true })
    }
  }
}

export async function roomGitTracked(path: string, roomId: string): Promise<string | undefined> {
  const current = await git(path, [
    'rev-parse',
    '--verify',
    `refs/ari-room/rooms/${roomId}^{commit}`,
  ]).catch(() => null)
  return current ? roomCommitSchema.parse(current.toString().trim()) : undefined
}

export async function roomGitAdvance(path: string, before: string, after: string): Promise<void> {
  const checkedOut = await roomGitHead(path)
  if (checkedOut === after) return
  if (
    checkedOut !== before ||
    (await git(path, ['status', '--porcelain', '--untracked-files=normal'])).length
  )
    throw new Error(
      'This worktree has local changes. Continue here or start from the latest revision in a separate worktree.',
    )
  if (!(await roomGitAncestor(path, checkedOut, after)))
    throw new Error(
      'The room revision does not include your starting draft. Keep working from this draft until it is accepted.',
    )
  try {
    await git(path, ['merge', '--ff-only', '--no-edit', roomCommitSchema.parse(after)])
  } catch (cause) {
    throw new Error('Git could not advance this worktree. Check for local changes and try again.', {
      cause,
    })
  }
}

function diffText(payload: Buffer) {
  return {
    diff: payload.toString('utf8').slice(0, DISPLAY_LIMIT),
    truncated: payload.length > DISPLAY_LIMIT,
  }
}

/** A private index includes files created by the agent without touching its index or HEAD. */
export async function roomGitDraft(path: string, base: string) {
  return temporary(async ({ index }) => {
    await git(path, ['read-tree', roomCommitSchema.parse(base)], index)
    await git(path, ['add', '-A', '--', '.'], index)
    const compare = ['--cached', '--no-ext-diff', '--no-textconv', base, '--']
    const patch = await git(path, ['diff', '--binary', ...compare], index)
    if (patch.length === 0) throw new Error('There are no changes to publish from this worktree.')
    if (patch.length > ROOM_ARTIFACT_BYTES)
      throw new Error('This draft exceeds the 8 MiB transfer limit.')
    const files = (await git(path, ['diff', '--stat', ...compare], index)).toString().slice(0, 6000)
    return { patch: patch.toString('base64'), files, ...diffText(patch) }
  })
}

async function writeCommit(
  path: string,
  tree: string,
  parents: string[],
  title: string,
): Promise<string> {
  const commit = roomCommitSchema.parse(
    (
      await git(path, [
        '-c',
        'user.name=Ari Rooms',
        '-c',
        'user.email=rooms@ari.local',
        '-c',
        'commit.gpgSign=false',
        'commit-tree',
        roomCommitSchema.parse(tree),
        ...parents.flatMap((parent) => ['-p', roomCommitSchema.parse(parent)]),
        '-m',
        title,
      ])
    )
      .toString()
      .trim(),
  )
  await git(path, ['update-ref', objectRef(commit), commit])
  return commit
}

export async function roomGitApply(
  path: string,
  base: string,
  data: string,
  title: string,
): Promise<string> {
  return temporary(async ({ index, patch }) => {
    const bytes = Buffer.from(data, 'base64')
    if (!bytes.length || bytes.length > ROOM_ARTIFACT_BYTES || bytes.toString('base64') !== data)
      throw new Error('The draft patch is invalid or exceeds the room limit.')
    await writeFile(patch, bytes)
    await git(path, ['read-tree', roomCommitSchema.parse(base)], index)
    try {
      await git(path, ['apply', '--cached', '--binary', '--', patch], index)
    } catch (cause) {
      throw new Error('The draft could not be applied to its starting revision.', { cause })
    }
    const tree = (await git(path, ['write-tree'], index)).toString().trim()
    const before = (await git(path, ['rev-parse', `${base}^{tree}`])).toString().trim()
    if (tree === before) throw new Error('This draft does not change the project.')
    return writeCommit(path, tree, [base], title)
  })
}

async function mergedTree(path: string, head: string, commit: string): Promise<string | null> {
  try {
    // The host's global custom merge drivers must not process a guest's tree.
    const merged = await git(path, ['merge-tree', '--write-tree', head, commit], undefined, true)
    return roomCommitSchema.parse(merged.toString().split('\n')[0]?.trim())
  } catch (cause) {
    if ((cause as { code?: number | string }).code === 1) return null
    throw new Error('Git could not compare the draft with the room revision.', { cause })
  }
}

export async function roomGitReview(path: string, head: string, commit: string, base: string) {
  const tree = await mergedTree(path, head, commit)
  return {
    ...diffText(
      await git(path, [
        'diff',
        '--no-ext-diff',
        '--no-textconv',
        tree ? head : base,
        tree ?? commit,
        '--',
      ]),
    ),
    conflicts: tree === null,
  }
}

export async function roomGitAccept(
  path: string,
  head: string,
  commit: string,
  title: string,
): Promise<string> {
  const tree = await mergedTree(path, head, commit)
  if (!tree)
    throw new Error(
      'This draft conflicts with the current room revision. Resolve it and publish a new draft.',
    )
  return writeCommit(path, tree, [head, commit], title)
}
