import { execFileSync } from 'node:child_process'
import {
  mkdtemp,
  mkdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
  utimes,
} from 'node:fs/promises'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ControlFailure } from '@ari/contracts/agent-control'
import type { Session } from '@ari/contracts/session'
import { err } from '@ari/shared/result'
import { snapshotPathspecs } from './git-service'
import { ManagedWorkspaces } from './managed-workspaces'
import { orchestrationBranch } from './orchestration-branch'

vi.mock('node:fs/promises', async (importOriginal) => {
  const original = await importOriginal<typeof fs>()
  return { ...original, rm: vi.fn(original.rm) }
})

const actualFs = await vi.importActual<typeof fs>('node:fs/promises')

let dir: string
let repo: string
let manager: ManagedWorkspaces
const root: Session = {
  id: 'root',
  projectId: 'project',
  title: 'Root',
  driverKind: 'claude',
  modelId: null,
  permissionMode: 'ask',
  status: 'idle',
  createdAt: 1,
  updatedAt: 1,
}
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim()

beforeEach(async () => {
  vi.mocked(fs.rm).mockReset().mockImplementation(actualFs.rm)
  dir = await realpath(await mkdtemp(join(tmpdir(), 'ari-managed-')))
  repo = join(dir, 'parent space')
  await mkdir(repo)
  git(repo, 'init', '-q')
  git(repo, 'config', 'core.autocrlf', 'false')
  git(repo, 'config', 'user.name', 'Test')
  git(repo, 'config', 'user.email', 'test@example.com')
  await writeFile(join(repo, 'file.txt'), 'base\n')
  await writeFile(join(repo, '.gitignore'), '*.ignored\n')
  git(repo, 'add', '.')
  git(repo, 'commit', '-qm', 'base')
  manager = new ManagedWorkspaces(join(dir, 'worktrees'))
})
afterEach(async () => {
  vi.restoreAllMocks()
  vi.mocked(fs.rm).mockReset().mockImplementation(actualFs.rm)
  await rm(dir, { recursive: true, force: true, maxRetries: 3 })
})

it.each(['returned', 'thrown'] as const)(
  'preserves the computed workspace when %s acknowledgement fails after checkout',
  async (failure) => {
    const original = manager.git.addWorktree.bind(manager.git)
    const add = vi.spyOn(manager.git, 'addWorktree').mockImplementationOnce(async (...args) => {
      const result = await original(...args)
      expect(result.ok).toBe(true)
      if (failure === 'thrown') throw new Error('untrusted worktree failure detail')
      return err({ code: 'command_failed', message: 'git timed out after checkout' })
    })
    const outcome: unknown = await manager
      .isolate(root, repo, 'uncertain-child', 'Worker')
      .catch((e: unknown) => e)
    const path = join(manager.rootDir, root.projectId, 'uncertain-child')
    const [, , branch, , start] = add.mock.calls[0]!
    // The branch starts at the real commit, never at Ari's snapshot.
    expect(start).toBe(git(repo, 'rev-parse', 'HEAD'))
    const baseCommit = git(repo, 'rev-parse', 'refs/ari/orchestration/uncertain-child/base')
    expect(outcome).toMatchObject({
      code: 'uncertain_outcome',
      details: {
        childSessionId: 'uncertain-child',
        projectId: root.projectId,
        stage: 'workspace_preparing',
        workspacePath: path,
        workspace: {
          kind: 'managed-worktree',
          path,
          branch,
          baseRef: 'refs/ari/orchestration/uncertain-child/base',
          baseCommit,
        },
      },
    })
    expect(outcome).toBeInstanceOf(ControlFailure)
    if (!(outcome instanceof ControlFailure)) throw new Error('Expected uncertain worktree failure')
    expect(outcome.message).not.toContain('untrusted')
    expect(await readFile(join(path, 'file.txt'), 'utf8')).toBe('base\n')
    expect(git(repo, 'worktree', 'list', '--porcelain')).toContain(path.replaceAll('\\', '/'))
    expect(add).toHaveBeenCalledTimes(1)
  },
)

it('starts the session branch at HEAD and brings the parent unsaved files as uncommitted changes', async () => {
  await writeFile(join(repo, 'old.txt'), 'old\n')
  git(repo, 'add', 'old.txt')
  git(repo, 'commit', '-qm', 'old file')
  const head = git(repo, 'rev-parse', 'HEAD')
  await writeFile(join(repo, 'file.txt'), 'parent edit\n')
  await writeFile(join(repo, 'draft.txt'), 'draft\n')
  await rm(join(repo, 'old.txt'))
  await writeFile(join(repo, 'local.ignored'), 'private\n')

  const workspace = await manager.isolate(root, repo, 'carry-child')
  if (workspace.kind !== 'managed-worktree') throw new Error('expected managed workspace')
  expect(git(workspace.path, 'rev-parse', 'HEAD')).toBe(head)
  // Unstaged: the index stays at HEAD.
  expect(git(workspace.path, 'diff', '--cached', '--name-only')).toBe('')
  expect(
    git(workspace.path, 'status', '--porcelain', '--untracked-files=all')
      .split('\n')
      .map((line) => line.trim()),
  ).toEqual(['M file.txt', 'D old.txt', '?? draft.txt'])
  expect(await readFile(join(workspace.path, 'file.txt'), 'utf8')).toBe('parent edit\n')
  await expect(fs.stat(join(workspace.path, 'local.ignored'))).rejects.toMatchObject({
    code: 'ENOENT',
  })

  // The result still compares against the snapshot: only the agent's work shows.
  const child = { ...root, id: 'carry-child', parentSessionId: root.id, workspace }
  await writeFile(join(workspace.path, 'agent.txt'), 'agent\n')
  const diff = (await manager.diff(child, false)) as {
    currentSnapshotCommit: string
    files: { path: string }[]
  }
  expect(diff.files.map((file) => file.path)).toEqual(['agent.txt'])
  expect(await manager.integrate(root, repo, child, diff.currentSnapshotCommit)).toMatchObject({
    status: 'integrated',
    files: ['agent.txt'],
  })

  // Merging the agent's commits never brings Ari's snapshot into history.
  git(workspace.path, 'add', '-A')
  git(workspace.path, 'commit', '-qm', 'agent work')
  const authors = git(repo, 'log', '--format=%an %s', workspace.branch)
  expect(authors).not.toContain('Ari')
  expect(authors).not.toContain('snapshot')
}, 30_000)

it('deletes the branch of a session that did nothing beyond the carried-over files', async () => {
  await writeFile(join(repo, 'file.txt'), 'parent edit\n')
  await writeFile(join(repo, 'draft.txt'), 'draft\n')
  const workspace = await manager.isolate(root, repo, 'idle-child')
  if (workspace.kind !== 'managed-worktree') throw new Error('expected managed workspace')
  await manager.release('idle-child')
  expect(git(repo, 'branch', '--list', 'ari/*')).toBe('')
  expect(git(repo, 'for-each-ref', 'refs/ari/orchestration/idle-child/')).toBe('')
}, 30_000)

it('starts a worktree pinned to a real commit on that commit, even a root commit', async () => {
  const pinned = git(repo, 'rev-parse', 'HEAD')
  const workspace = await manager.isolate(root, repo, 'pinned-child', 'Pinned', pinned)
  if (workspace.kind !== 'managed-worktree') throw new Error('expected managed workspace')
  expect(workspace.baseCommit).toBe(pinned)
  expect(git(workspace.path, 'rev-parse', 'HEAD')).toBe(pinned)
  expect(git(workspace.path, 'status', '--porcelain')).toBe('')
  await manager.release('pinned-child')
  expect(git(repo, 'branch', '--list', 'ari/*')).toBe('')
}, 30_000)

it('rejects invalid frozen bases before attempting a worktree', async () => {
  const add = vi.spyOn(manager.git, 'addWorktree')
  await expect(
    manager.isolate(root, repo, 'invalid-child', 'Worker', 'invalid'),
  ).rejects.toMatchObject({
    code: 'invalid_request',
  })
  expect(add).not.toHaveBeenCalled()
  await expect(
    fs.stat(join(manager.rootDir, root.projectId, 'invalid-child')),
  ).rejects.toMatchObject({
    code: 'ENOENT',
  })
})

it('captures committed, deleted, renamed and binary worker files without importing ignored files', async () => {
  const workspace = await manager.isolate(root, repo, 'binary-child')
  if (workspace.kind !== 'managed-worktree') throw new Error('expected managed workspace')
  const child = { ...root, id: 'binary-child', parentSessionId: root.id, workspace }
  await writeFile(join(workspace.path, 'renamed.txt'), 'base\n')
  await rm(join(workspace.path, 'file.txt'))
  await writeFile(join(workspace.path, 'binary.dat'), Buffer.from([0, 1, 2, 0, 255]))
  git(workspace.path, 'add', '.')
  git(workspace.path, 'commit', '-qm', 'worker changes')
  await writeFile(join(workspace.path, 'new untracked.txt'), 'after commit\n')
  await writeFile(join(workspace.path, 'private.ignored'), 'not integrated')
  const diff = (await manager.diff(child, true)) as {
    currentSnapshotCommit: string
    files: { path: string; status: string; binary: boolean }[]
  }
  expect(diff.files.find((file) => file.path === 'file.txt')?.status).toBe('D')
  expect(diff.files.find((file) => file.path === 'renamed.txt')?.status).toBe('A')
  expect(diff.files.find((file) => file.path === 'binary.dat')?.binary).toBe(true)
  expect(await manager.integrate(root, repo, child, diff.currentSnapshotCommit)).toMatchObject({
    status: 'integrated',
  })
  expect(await readFile(join(repo, 'binary.dat'))).toEqual(Buffer.from([0, 1, 2, 0, 255]))
  expect(await readFile(join(repo, 'new untracked.txt'), 'utf8')).toBe('after commit\n')
  await expect(readFile(join(repo, 'file.txt'))).rejects.toThrow()
  await expect(readFile(join(repo, 'private.ignored'))).rejects.toThrow()
}, 30_000)

it('isolates staged, unstaged and untracked state without changing the parent index or HEAD', async () => {
  await writeFile(join(repo, 'file.txt'), 'staged\n')
  git(repo, 'add', 'file.txt')
  await writeFile(join(repo, 'file.txt'), 'unstaged\n')
  await writeFile(join(repo, 'new.txt'), 'untracked\n')
  await writeFile(join(repo, 'secret.ignored'), 'ignored\n')
  const before = git(repo, 'status', '--porcelain=v1')
  const index = await readFile(join(repo, '.git', 'index'))
  const head = git(repo, 'rev-parse', 'HEAD')
  const workspace = await manager.isolate(root, repo, 'child')
  expect(await readFile(join(repo, '.git', 'index'))).toEqual(index)
  if (workspace.kind !== 'managed-worktree') throw new Error('expected managed workspace')
  expect(await readFile(join(workspace.path, 'file.txt'), 'utf8')).toBe('unstaged\n')
  expect(await readFile(join(workspace.path, 'new.txt'), 'utf8')).toBe('untracked\n')
  await expect(readFile(join(workspace.path, 'secret.ignored'))).rejects.toThrow()
  expect(git(repo, 'status', '--porcelain=v1')).toBe(before)
  expect(git(repo, 'rev-parse', 'HEAD')).toBe(head)
  expect(git(repo, 'show', ':file.txt')).toBe('staged')
}, 20_000)

/** The tree Git builds when it reads every file: HEAD in an empty index, then all of the folder. */
function fullTree(cwd: string): string {
  const env = { ...process.env, GIT_INDEX_FILE: join(dir, 'full-index') }
  const run = (...args: string[]) =>
    execFileSync('git', args, { cwd, env, encoding: 'utf8', windowsHide: true }).trim()
  run('read-tree', 'HEAD')
  run('add', '--all', ...snapshotPathspecs(['.']))
  return run('write-tree')
}

const write = (path: string, text: string) => writeFile(join(repo, path), text)

it.each<[string, () => Promise<unknown>]>([
  [
    'staged, unstaged, deleted, untracked and ignored files together',
    async () => {
      await write('staged.txt', 'staged\n')
      await write('gone.txt', 'gone\n')
      await write('forced.ignored', 'forced\n')
      git(repo, 'add', '-f', 'staged.txt', 'gone.txt', 'forced.ignored')
      git(repo, 'update-index', '--chmod=+x', 'two.txt')
      git(repo, 'rm', '-q', '--cached', 'three.txt')
      await rm(join(repo, 'gone.txt'))
      await write('file.txt', 'edit\n')
      await write('intended.txt', 'intended\n')
      git(repo, 'add', '-N', 'intended.txt')
      await write('untracked.txt', 'untracked\n')
      await write('left.ignored', 'ignored\n')
    },
  ],
  [
    'an unresolved conflict',
    async () => {
      git(repo, 'checkout', '-qb', 'other')
      await write('file.txt', 'theirs\n')
      git(repo, 'commit', '-qam', 'theirs')
      git(repo, 'checkout', '-q', '-')
      await write('file.txt', 'ours\n')
      git(repo, 'commit', '-qam', 'ours')
      expect(() => git(repo, 'merge', '-q', 'other')).toThrow()
    },
  ],
  [
    'an edit hidden by assume-unchanged',
    async () => {
      git(repo, 'update-index', '--assume-unchanged', 'file.txt')
      await write('file.txt', 'hidden\n')
    },
  ],
  [
    'an edit hidden by skip-worktree',
    async () => {
      git(repo, 'update-index', '--skip-worktree', 'file.txt')
      await write('file.txt', 'hidden\n')
    },
  ],
  [
    'a sparse checkout',
    async () => git(repo, 'sparse-checkout', 'set', '--no-cone', 'file.txt', '.gitignore'),
  ],
  [
    'a split index',
    async () => {
      git(repo, 'update-index', '--split-index')
      await write('file.txt', 'edit\n')
    },
  ],
  [
    'an index another Git process holds',
    async () => {
      await write('.git/index.lock', '')
      await write('file.txt', 'edit\n')
    },
  ],
  ['a missing index', async () => rm(join(repo, '.git', 'index'))],
  ['a damaged index', async () => write('.git/index', 'not an index')],
])(
  'snapshots exactly what reading every file would with %s',
  async (_state, prepare) => {
    await write('two.txt', 'two\n')
    await write('three.txt', 'three\n')
    git(repo, 'add', '.')
    git(repo, 'commit', '-qm', 'more files')
    await prepare()
    const files = await fs.readdir(join(repo, '.git'))
    const index = await readFile(join(repo, '.git', 'index')).catch(() => null)

    const commit = await manager.snapshot(repo, 'refs/ari/orchestration/same/base')
    expect(git(repo, 'rev-parse', `${commit}^{tree}`)).toBe(fullTree(repo))
    expect(await readFile(join(repo, '.git', 'index')).catch(() => null)).toEqual(index)
    expect(await fs.readdir(join(repo, '.git'))).toEqual(files)
  },
  30_000,
)

it('reads only changed files for a snapshot, and every file before a session folder goes', async () => {
  // Git runs a clean filter on each file it reads.
  const log = join(dir, 'reads.log')
  const reads = async () => {
    const text = await readFile(log, 'utf8').catch(() => '')
    await rm(log, { force: true })
    return [...new Set(text.split('\n').filter(Boolean))].sort()
  }
  const age = async (cwd: string) => {
    // Files as new as the index are read again to be safe.
    for (const path of git(cwd, 'ls-files').split('\n'))
      await utimes(join(cwd, path), 1_700_000_000, 1_700_000_000)
    git(cwd, 'update-index', '--refresh')
  }
  await write('.gitattributes', '* filter=count\n')
  await write('two.txt', 'two\n')
  git(repo, 'add', '.')
  git(repo, 'commit', '-qm', 'four files')
  const workspace = await manager.isolate(root, repo, 'counted-child')
  if (workspace.kind !== 'managed-worktree') throw new Error('expected managed workspace')
  await age(repo)
  await age(workspace.path)
  git(repo, 'config', 'filter.count.clean', `echo %f >> "${log.replaceAll('\\', '/')}"; cat`)

  await write('file.txt', 'an edit\n')
  const commit = await manager.snapshot(repo, 'refs/ari/orchestration/counted/base')
  expect(git(repo, 'show', `${commit}:file.txt`)).toBe('an edit')
  expect(await reads()).toEqual(['file.txt'])

  await manager.release('counted-child')
  expect(await reads()).toEqual(['.gitattributes', '.gitignore', 'file.txt', 'two.txt'])
}, 30_000)

it('diffs untracked files and integrates exact snapshots incrementally into a dirty parent', async () => {
  const workspace = await manager.isolate(root, repo, 'child')
  if (workspace.kind !== 'managed-worktree') throw new Error('expected managed workspace')
  const child = { ...root, id: 'child', parentSessionId: root.id, workspace }
  await writeFile(join(workspace.path, 'new.txt'), 'worker\n')
  await writeFile(join(repo, 'parent.txt'), 'parent work\n')
  const diff = (await manager.diff(child, true)) as { currentSnapshotCommit: string; patch: string }
  expect(diff.patch).toContain('new.txt')
  expect(
    ((await manager.diff(child, false)) as { currentSnapshotCommit: string }).currentSnapshotCommit,
  ).toBe(diff.currentSnapshotCommit)
  expect(await manager.integrate(root, repo, child, diff.currentSnapshotCommit)).toMatchObject({
    status: 'integrated',
  })
  expect(await readFile(join(repo, 'new.txt'), 'utf8')).toBe('worker\n')
  expect(await readFile(join(repo, 'parent.txt'), 'utf8')).toBe('parent work\n')
  await writeFile(join(workspace.path, 'new.txt'), 'worker update\n')
  const next = (await manager.diff(child, false)) as { currentSnapshotCommit: string }
  expect(
    await manager.integrate(
      root,
      repo,
      child,
      next.currentSnapshotCommit,
      diff.currentSnapshotCommit,
    ),
  ).toMatchObject({ status: 'integrated' })
  expect(await readFile(join(repo, 'new.txt'), 'utf8')).toBe('worker update\n')
}, 30_000)

it('returns conflicts while preserving parent working files and index', async () => {
  const workspace = await manager.isolate(root, repo, 'child')
  if (workspace.kind !== 'managed-worktree') throw new Error('expected managed workspace')
  const child = { ...root, id: 'child', parentSessionId: root.id, workspace }
  await writeFile(join(workspace.path, 'file.txt'), 'worker\n')
  await writeFile(join(repo, 'file.txt'), 'parent\n')
  const index = await readFile(join(repo, '.git', 'index'))
  const diff = (await manager.diff(child, false)) as { currentSnapshotCommit: string }
  expect(await manager.integrate(root, repo, child, diff.currentSnapshotCommit)).toMatchObject({
    status: 'conflict',
    files: ['file.txt'],
  })
  expect(await readFile(join(repo, 'file.txt'), 'utf8')).toBe('parent\n')
  expect(await readFile(join(repo, '.git', 'index'))).toEqual(index)
}, 20_000)

it('does not apply a partially generated patch and removes its scratch file on failure', async () => {
  const workspace = await manager.isolate(root, repo, 'child')
  if (workspace.kind !== 'managed-worktree') throw new Error('expected managed workspace')
  const child = { ...root, id: 'child', parentSessionId: root.id, workspace }
  await writeFile(join(workspace.path, 'file.txt'), 'worker\n')
  const diff = await manager.diff(child, false)
  const index = await readFile(join(repo, '.git', 'index'))
  const head = git(repo, 'rev-parse', 'HEAD')
  const run = manager.git.runPlumbing.bind(manager.git)
  let patchFile: string | undefined
  const plumbing = vi
    .spyOn(manager.git, 'runPlumbing')
    .mockImplementation(async (cwd, args, ...rest) => {
      if (args[0] === 'diff' && args.includes('--binary')) {
        patchFile = args.find((arg) => arg.startsWith('--output='))?.slice('--output='.length)
        if (patchFile) await writeFile(patchFile, 'partial patch\n')
        return { ok: false, error: { code: 'command_failed', message: 'patch generation failed' } }
      }
      return run(cwd, args, ...rest)
    })
  await expect(
    manager.integrate(root, repo, child, diff.currentSnapshotCommit),
  ).rejects.toMatchObject({
    code: 'integration_failed',
    message: 'patch generation failed',
  })
  expect(plumbing.mock.calls.some(([, args]) => args[0] === 'apply')).toBe(false)
  expect(await readFile(join(repo, 'file.txt'), 'utf8')).toBe('base\n')
  expect(await readFile(join(repo, '.git', 'index'))).toEqual(index)
  expect(git(repo, 'rev-parse', 'HEAD')).toBe(head)
  expect(patchFile).toBeDefined()
  await expect(readFile(patchFile!)).rejects.toThrow()
}, 20_000)

it('keeps the parent race guard between patch generation and application and cleans the patch', async () => {
  const workspace = await manager.isolate(root, repo, 'child')
  if (workspace.kind !== 'managed-worktree') throw new Error('expected managed workspace')
  const child = { ...root, id: 'child', parentSessionId: root.id, workspace }
  await writeFile(join(workspace.path, 'file.txt'), 'worker\n')
  const diff = await manager.diff(child, false)
  const index = await readFile(join(repo, '.git', 'index'))
  const head = git(repo, 'rev-parse', 'HEAD')
  const snapshot = manager.snapshot.bind(manager)
  vi.spyOn(manager, 'snapshot').mockImplementation(async (cwd, ref, parent) => {
    if (ref.endsWith('/integration-check'))
      await writeFile(join(repo, 'parent-race.txt'), 'concurrent parent edit\n')
    return snapshot(cwd, ref, parent)
  })
  const plumbing = vi.spyOn(manager.git, 'runPlumbing')
  await expect(
    manager.integrate(root, repo, child, diff.currentSnapshotCommit),
  ).rejects.toMatchObject({
    code: 'integration_parent_dirty',
  })
  expect(
    plumbing.mock.calls.filter(([, args]) => args[0] === 'apply').map(([, args]) => args[1]),
  ).toEqual(['--check'])
  const output = plumbing.mock.calls
    .flatMap(([, args]) => args)
    .find((arg) => arg.startsWith('--output='))
  expect(output).toBeDefined()
  await expect(readFile(output!.slice('--output='.length))).rejects.toThrow()
  expect(await readFile(join(repo, 'file.txt'), 'utf8')).toBe('base\n')
  expect(await readFile(join(repo, 'parent-race.txt'), 'utf8')).toBe('concurrent parent edit\n')
  expect(await readFile(join(repo, '.git', 'index'))).toEqual(index)
  expect(git(repo, 'rev-parse', 'HEAD')).toBe(head)
}, 20_000)

it('integrates an empty delta without invoking apply', async () => {
  const workspace = await manager.isolate(root, repo, 'child')
  const child = { ...root, id: 'child', parentSessionId: root.id, workspace }
  const diff = await manager.diff(child, false)
  const index = await readFile(join(repo, '.git', 'index'))
  const head = git(repo, 'rev-parse', 'HEAD')
  const plumbing = vi.spyOn(manager.git, 'runPlumbing')
  expect(await manager.integrate(root, repo, child, diff.currentSnapshotCommit)).toEqual({
    status: 'integrated',
    snapshotCommit: diff.currentSnapshotCommit,
    files: [],
  })
  expect(plumbing.mock.calls.some(([, args]) => args[0] === 'apply')).toBe(false)
  expect(await readFile(join(repo, '.git', 'index'))).toEqual(index)
  expect(git(repo, 'rev-parse', 'HEAD')).toBe(head)
}, 20_000)

it.runIf(process.platform === 'win32')(
  'isolates a project holding a stray Windows device-named file such as nul',
  async () => {
    // A `2>nul` run in a POSIX shell leaves a real file Git for Windows cannot index.
    await writeFile(`\\\\?\\${join(repo, 'nul')}`, 'stray\n')
    await writeFile(join(repo, 'draft.txt'), 'untracked work\n')
    const workspace = await manager.isolate(root, repo, 'child')
    if (workspace.kind !== 'managed-worktree') throw new Error('expected managed workspace')
    expect(await readFile(join(workspace.path, 'draft.txt'), 'utf8')).toBe('untracked work\n')
  },
  20_000,
)

it('rejects invalid, missing and foreign snapshots and stale parent previews before generating a patch', async () => {
  const workspace = await manager.isolate(root, repo, 'child')
  if (workspace.kind !== 'managed-worktree') throw new Error('expected managed workspace')
  const child = { ...root, id: 'child', parentSessionId: root.id, workspace }
  await writeFile(join(workspace.path, 'file.txt'), 'worker\n')
  const diff = await manager.diff(child, false)
  const other = await manager.snapshot(repo, 'refs/ari/orchestration/other/current')
  git(
    repo,
    'update-ref',
    `refs/ari/orchestration/child/snapshots/${other}`,
    diff.currentSnapshotCommit,
  )
  const preview = await manager.snapshot(repo, 'refs/ari/orchestration/root/preview')
  await writeFile(join(repo, 'parent.txt'), 'parent edit after preview\n')
  const index = await readFile(join(repo, '.git', 'index'))
  const head = git(repo, 'rev-parse', 'HEAD')
  const plumbing = vi.spyOn(manager.git, 'runPlumbing')
  for (const [snapshot, code] of [
    ['invalid', 'invalid_request'],
    ['f'.repeat(40), 'integration_failed'],
    [other, 'scope_denied'],
  ])
    await expect(manager.integrate(root, repo, child, snapshot!)).rejects.toMatchObject({ code })
  await expect(
    manager.integrate(root, repo, child, diff.currentSnapshotCommit, undefined, preview),
  ).rejects.toMatchObject({ code: 'stale_snapshot' })
  expect(
    plumbing.mock.calls.some(([, args]) => args[0] === 'apply' || args.includes('--binary')),
  ).toBe(false)
  expect(await readFile(join(repo, 'file.txt'), 'utf8')).toBe('base\n')
  expect(await readFile(join(repo, 'parent.txt'), 'utf8')).toBe('parent edit after preview\n')
  expect(await readFile(join(repo, '.git', 'index'))).toEqual(index)
  expect(git(repo, 'rev-parse', 'HEAD')).toBe(head)
}, 30_000)

it('names an isolated branch after the child title and releases a collision too', async () => {
  const id = 'sess_c2825b69-d75a-415c-aef6-1deba05b3ded'
  const preferred = orchestrationBranch('Edit queued message', id)
  git(repo, 'branch', preferred)
  const workspace = await manager.isolate(root, repo, id, 'Edit queued message')
  if (workspace.kind !== 'managed-worktree') throw new Error('expected managed workspace')
  expect(workspace.branch).toBe(`${preferred}-2`)
  await manager.release(id)
  expect(git(repo, 'branch', '--list', preferred)).toBe('')
  expect(git(repo, 'branch', '--list', workspace.branch)).toBe('')
}, 30_000)

it.each(['current', 'legacy-short'] as const)(
  'preserves another unregistered %s root branch with a colliding timestamp prefix during cleanup',
  async (format) => {
    const one = 'sess_mabcd123a_aaaaaa'
    const two = 'sess_mabcd123a_bbbbbb'
    const workspace = await manager.isolate(root, repo, one, 'Work')
    if (workspace.kind !== 'managed-worktree') throw new Error('expected managed workspace')
    const otherPath = join(manager.rootDir, root.projectId, two)
    const otherBranch =
      format === 'current' ? `${orchestrationBranch('Work', two)}-2` : 'ari/work-mabcd123-2'
    git(repo, 'worktree', 'add', '-b', otherBranch, otherPath)
    await writeFile(join(otherPath, 'other.txt'), 'Unintegrated other root work\n')
    git(otherPath, 'add', '.')
    git(otherPath, 'commit', '-qm', 'other root work')
    const otherCommit = git(otherPath, 'rev-parse', 'HEAD')
    git(repo, 'worktree', 'remove', '--force', otherPath)

    git(repo, 'branch', `ari/parent/${one}`)
    git(repo, 'branch', `ari/parent/${two}`, otherCommit)
    await manager.release(one)
    await new ManagedWorkspaces(manager.rootDir).release(one)
    expect(git(repo, 'branch', '--list', workspace.branch)).toBe('')
    expect(git(repo, 'branch', '--list', `ari/parent/${one}`)).toBe('')
    expect(git(repo, 'rev-parse', '--verify', `refs/heads/ari/parent/${two}`)).toBe(otherCommit)
    expect(git(repo, 'rev-parse', '--verify', `refs/heads/${otherBranch}`)).toBe(otherCommit)
    expect(git(repo, 'show', `${otherBranch}:other.txt`)).toBe('Unintegrated other root work')
  },
  30_000,
)

it('releases an integrated worktree, its branch and orchestration refs and is idempotent', async () => {
  const workspace = await manager.isolate(root, repo, 'child')
  if (workspace.kind !== 'managed-worktree') throw new Error('expected managed workspace')
  const child = { ...root, id: 'child', parentSessionId: root.id, workspace }
  await writeFile(join(workspace.path, 'new.txt'), 'worker\n')
  const diff = (await manager.diff(child, false)) as { currentSnapshotCommit: string }
  await manager.integrate(root, repo, child, diff.currentSnapshotCommit)
  expect(git(repo, 'for-each-ref', 'refs/ari/orchestration/child/')).not.toBe('')
  await manager.release('child')
  await expect(readFile(join(workspace.path, 'new.txt'))).rejects.toThrow()
  expect(git(repo, 'worktree', 'list', '--porcelain')).not.toContain(workspace.path)
  expect(git(repo, 'branch', '--list', workspace.branch)).toBe('')
  expect(git(repo, 'for-each-ref', 'refs/ari/orchestration/child/')).toBe('')
  await manager.release('child')
  await manager.release('missing-child')
}, 30_000)

it('keeps committed and uncommitted work on the session branch when a session is deleted', async () => {
  const workspace = await manager.isolate(root, repo, 'kept-child', 'Kept')
  if (workspace.kind !== 'managed-worktree') throw new Error('expected managed workspace')
  await writeFile(join(workspace.path, 'committed.txt'), 'committed\n')
  git(workspace.path, 'add', 'committed.txt')
  git(workspace.path, 'commit', '-qm', 'agent commit')
  await writeFile(join(workspace.path, 'file.txt'), 'edited\n')
  await writeFile(join(workspace.path, 'untracked.txt'), 'untracked\n')
  await writeFile(join(workspace.path, 'scratch.ignored'), 'ignored\n')
  const index = await readFile(join(repo, '.git', 'index'))

  await manager.release('kept-child')
  await expect(fs.lstat(workspace.path)).rejects.toMatchObject({ code: 'ENOENT' })
  expect(git(repo, 'log', '-1', '--format=%s', workspace.branch)).toBe(
    'Saved by Ari when the session was deleted',
  )
  // The user's own identity: this commit is theirs to merge.
  expect(git(repo, 'log', '-1', '--format=%an <%ae>|%cn <%ce>', workspace.branch)).toBe(
    'Test <test@example.com>|Test <test@example.com>',
  )
  expect(git(repo, 'log', '-1', '--format=%s', `${workspace.branch}~1`)).toBe('agent commit')
  expect(git(repo, 'show', `${workspace.branch}:file.txt`)).toBe('edited')
  expect(git(repo, 'show', `${workspace.branch}:untracked.txt`)).toBe('untracked')
  expect(git(repo, 'show', `${workspace.branch}:committed.txt`)).toBe('committed')
  expect(git(repo, 'ls-tree', '--name-only', workspace.branch)).not.toContain('scratch.ignored')
  expect(git(repo, 'for-each-ref', 'refs/ari/orchestration/kept-child/')).toBe('')
  expect(await readFile(join(repo, '.git', 'index'))).toEqual(index)
  const saved = git(repo, 'rev-parse', workspace.branch)
  await manager.release('kept-child')
  expect(git(repo, 'rev-parse', workspace.branch)).toBe(saved)
}, 30_000)

it('saves deleted session work as Ari only when the repository has no identity', async () => {
  const workspace = await manager.isolate(root, repo, 'anonymous-child')
  if (workspace.kind !== 'managed-worktree') throw new Error('expected managed workspace')
  git(repo, 'config', '--unset', 'user.name')
  git(repo, 'config', '--unset', 'user.email')
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(dir, 'no-global-config'))
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
  try {
    await writeFile(join(workspace.path, 'unsaved.txt'), 'unsaved\n')
    await manager.release('anonymous-child')
  } finally {
    vi.unstubAllEnvs()
  }
  expect(git(repo, 'log', '-1', '--format=%an <%ae>', workspace.branch)).toBe('Ari <ari@localhost>')
}, 30_000)

it('saves work from a detached session checkout to a session branch of its own', async () => {
  const workspace = await manager.isolate(root, repo, 'detached-child')
  if (workspace.kind !== 'managed-worktree') throw new Error('expected managed workspace')
  git(workspace.path, 'checkout', '-q', '--detach')
  await writeFile(join(workspace.path, 'detached.txt'), 'detached work\n')
  await manager.release('detached-child')
  expect(git(repo, 'branch', '--list', workspace.branch)).toBe('')
  const saved = orchestrationBranch('saved', 'detached-child')
  expect(git(repo, 'show', `${saved}:detached.txt`)).toBe('detached work')
}, 30_000)

it('deletes a session branch whose commits another branch already contains', async () => {
  const workspace = await manager.isolate(root, repo, 'merged-child')
  if (workspace.kind !== 'managed-worktree') throw new Error('expected managed workspace')
  await writeFile(join(workspace.path, 'merged.txt'), 'merged\n')
  git(workspace.path, 'add', 'merged.txt')
  git(workspace.path, 'commit', '-qm', 'merged work')
  git(repo, 'branch', 'feature', workspace.branch)
  await manager.release('merged-child')
  expect(git(repo, 'branch', '--list', workspace.branch)).toBe('')
  expect(git(repo, 'show', 'feature:merged.txt')).toBe('merged')
}, 30_000)

it('preserves shared dependency directories linked into a released worktree', async () => {
  const workspace = await manager.isolate(root, repo, 'linked-dependencies')
  if (workspace.kind !== 'managed-worktree') throw new Error('expected managed workspace')
  const shared = join(dir, 'shared dependencies')
  await mkdir(join(shared, '.bin'), { recursive: true })
  await writeFile(join(shared, '.bin', 'tool.cmd'), 'shared tool\n')
  await mkdir(join(workspace.path, 'packages', 'engine'), { recursive: true })
  const modules = join(workspace.path, 'node_modules')
  await mkdir(join(modules, '.pnpm', 'fixture', 'node_modules', 'fixture'), { recursive: true })
  await writeFile(
    join(modules, '.pnpm', 'fixture', 'node_modules', 'fixture', 'index.js'),
    'export {}\n',
  )
  await symlink(shared, join(modules, 'shared'), process.platform === 'win32' ? 'junction' : 'dir')
  await symlink(
    shared,
    join(workspace.path, 'packages', 'engine', 'node_modules'),
    process.platform === 'win32' ? 'junction' : 'dir',
  )

  await manager.release('linked-dependencies')
  expect(await readFile(join(shared, '.bin', 'tool.cmd'), 'utf8')).toBe('shared tool\n')
  expect(git(repo, 'worktree', 'list', '--porcelain')).not.toContain(workspace.path)
  await expect(fs.lstat(workspace.path)).rejects.toMatchObject({ code: 'ENOENT' })
  await manager.release('linked-dependencies')
}, 30_000)

it('removes remaining files even when Git reports a successful removal', async () => {
  const workspace = await manager.isolate(root, repo, 'leftovers')
  if (workspace.kind !== 'managed-worktree') throw new Error('expected managed workspace')
  await mkdir(join(workspace.path, 'node_modules', 'fixture'), { recursive: true })
  await writeFile(join(workspace.path, 'node_modules', 'fixture', 'index.js'), 'fixture\n')
  vi.spyOn(manager.git, 'removeWorktree').mockResolvedValue({ ok: true, value: undefined })
  const remove = vi.mocked(fs.rm)
  await manager.release('leftovers')
  expect(remove).toHaveBeenCalledWith(
    workspace.path,
    expect.objectContaining({ maxRetries: 6, retryDelay: 200 }),
  )
  await expect(fs.lstat(workspace.path)).rejects.toMatchObject({ code: 'ENOENT' })
}, 30_000)

it('retries a failed removal on the next manager, including Git refs after .git is gone', async () => {
  const workspace = await manager.isolate(root, repo, 'retry-child')
  if (workspace.kind !== 'managed-worktree') throw new Error('expected managed workspace')
  vi.spyOn(manager.git, 'removeWorktree').mockImplementation(async () => {
    await rm(join(workspace.path, '.git'))
    return { ok: true, value: undefined }
  })
  vi.mocked(fs.rm).mockImplementation(async (path, options) => {
    if (path === workspace.path) throw Object.assign(new Error('busy'), { code: 'EBUSY' })
    return actualFs.rm(path, options)
  })
  await expect(manager.release('retry-child')).rejects.toMatchObject({ code: 'EBUSY' })
  await manager.queueRelease('retry-child')
  const pending = JSON.parse(
    await readFile(join(manager.rootDir, '.pending-releases.json'), 'utf8'),
  ) as Record<string, string[]>
  expect(pending['retry-child']?.map((path) => resolve(path))).toEqual([repo])
  vi.restoreAllMocks()
  vi.mocked(fs.rm).mockImplementation(actualFs.rm)
  const restart = new ManagedWorkspaces(manager.rootDir)
  await restart.retryReleases(async () => false)
  expect((await fs.lstat(workspace.path)).isDirectory()).toBe(true)
  const stop = vi.fn(async () => undefined)
  await restart.retryReleases(stop)
  expect(stop).toHaveBeenCalledWith('retry-child')
  await expect(fs.lstat(workspace.path)).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(fs.lstat(join(manager.rootDir, '.pending-releases.json'))).rejects.toMatchObject({
    code: 'ENOENT',
  })
  expect(git(repo, 'branch', '--list', workspace.branch)).toBe('')
  expect(git(repo, 'for-each-ref', 'refs/ari/orchestration/retry-child/')).toBe('')
  expect(git(repo, 'worktree', 'list', '--porcelain')).not.toContain(
    workspace.path.replaceAll('\\', '/'),
  )
}, 30_000)

it('sweeps only unregistered orphans while preserving live folders and external junction targets', async () => {
  const workspace = await manager.isolate(root, repo, 'registered-orphan')
  if (workspace.kind !== 'managed-worktree') throw new Error('expected managed workspace')
  await rm(join(workspace.path, '.git'))
  const project = join(manager.rootDir, root.projectId)
  const orphan = join(project, 'old-child')
  const live = join(project, 'live-child')
  const external = join(dir, 'external')
  for (const path of [orphan, live, external]) await mkdir(path, { recursive: true })
  await writeFile(join(external, 'keep.txt'), 'keep\n')
  await writeFile(join(orphan, 'leftover.txt'), 'old\n')
  await writeFile(join(live, 'keep.txt'), 'live\n')
  await symlink(external, join(orphan, 'linked'), process.platform === 'win32' ? 'junction' : 'dir')
  await symlink(
    external,
    join(project, 'external-child'),
    process.platform === 'win32' ? 'junction' : 'dir',
  )
  await symlink(
    external,
    join(manager.rootDir, 'external-project'),
    process.platform === 'win32' ? 'junction' : 'dir',
  )
  const old = new Date(Date.now() - 10 * 60_000)
  await utimes(orphan, old, old)
  await utimes(live, old, old)
  await manager.sweepOrphans(async (id) => id === 'live-child', [repo])
  await expect(fs.lstat(orphan)).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await readFile(join(live, 'keep.txt'), 'utf8')).toBe('live\n')
  expect(await readFile(join(external, 'keep.txt'), 'utf8')).toBe('keep\n')
  expect((await fs.lstat(workspace.path)).isDirectory()).toBe(true)
  await manager.release('external-child')
  await expect(fs.lstat(join(project, 'external-child'))).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await readFile(join(external, 'keep.txt'), 'utf8')).toBe('keep\n')
  await expect(manager.release('../external')).rejects.toMatchObject({ code: 'invalid_request' })
}, 30_000)

it('skips failed repositories without aborting the orphan sweep or losing known registrations', async () => {
  const project = join(manager.rootDir, root.projectId)
  const registered = join(project, 'registered')
  const orphan = join(project, 'orphan')
  await mkdir(registered, { recursive: true })
  await mkdir(orphan)
  const old = new Date(Date.now() - 10 * 60_000)
  await utimes(orphan, old, old)
  const failure = {
    ok: false as const,
    error: { code: 'command_failed' as const, message: 'unavailable' },
  }
  const isRepo = vi
    .spyOn(manager.git, 'isRepo')
    .mockResolvedValueOnce(failure)
    .mockResolvedValue({ ok: true, value: true })
  const list = vi
    .spyOn(manager.git, 'listWorktrees')
    .mockResolvedValueOnce(failure)
    .mockResolvedValueOnce({
      ok: true,
      value: [
        {
          path: registered,
          head: '',
          branch: null,
          bare: false,
          detached: false,
        },
      ],
    })
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  try {
    await manager.sweepOrphans(async () => false, ['missing', 'broken', repo])
    expect(isRepo).toHaveBeenCalledTimes(3)
    expect(list).toHaveBeenCalledTimes(2)
    expect(warn).toHaveBeenCalledTimes(2)
    expect((await fs.lstat(registered)).isDirectory()).toBe(true)
    await expect(fs.lstat(orphan)).rejects.toMatchObject({ code: 'ENOENT' })
  } finally {
    isRepo.mockRestore()
    list.mockRestore()
    warn.mockRestore()
  }
})

it('keeps fresh folders and rechecks live session ids immediately before removal', async () => {
  const project = join(manager.rootDir, root.projectId)
  const fresh = join(project, 'fresh-spawn')
  const raced = join(project, 'raced-spawn')
  const orphan = join(project, 'old-orphan')
  for (const path of [fresh, raced, orphan]) await mkdir(path, { recursive: true })
  const external = join(dir, 'external')
  await mkdir(external)
  await writeFile(join(external, 'keep.txt'), 'shared')
  const link = join(raced, 'linked')
  await symlink(external, link, process.platform === 'win32' ? 'junction' : 'dir')
  const old = new Date(Date.now() - 10 * 60_000)
  for (const path of [raced, orphan]) await utimes(path, old, old)
  let checks = 0
  await manager.sweepOrphans(async (id) => id === 'raced-spawn' && ++checks === 2, [])
  expect(checks).toBe(2)
  expect((await fs.lstat(fresh)).isDirectory()).toBe(true)
  expect((await fs.lstat(raced)).isDirectory()).toBe(true)
  expect((await fs.lstat(link)).isSymbolicLink()).toBe(true)
  expect(await readFile(join(external, 'keep.txt'), 'utf8')).toBe('shared')
  await expect(fs.lstat(orphan)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('cancels release retries after teardown without starting a release or the next session', async () => {
  await mkdir(manager.rootDir)
  const path = join(manager.rootDir, '.pending-releases.json')
  await writeFile(path, JSON.stringify({ first: [], second: [] }))
  const controller = new AbortController()
  const stop = vi.fn(async () => {
    controller.abort()
  })
  const release = vi.spyOn(manager, 'release').mockResolvedValue(undefined)
  await manager.retryReleases(stop, controller.signal)
  expect(stop).toHaveBeenCalledTimes(1)
  expect(release).not.toHaveBeenCalled()
  expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ first: [], second: [] })
})

it('cancels a release during repository inspection without stripping workspace links', async () => {
  const path = join(manager.rootDir, root.projectId, 'cancelled')
  const external = join(dir, 'external')
  await mkdir(path, { recursive: true })
  await mkdir(external)
  const link = join(path, 'linked')
  await symlink(external, link, process.platform === 'win32' ? 'junction' : 'dir')
  const controller = new AbortController()
  vi.spyOn(manager.git, 'listWorktrees').mockImplementationOnce(async () => {
    controller.abort()
    return { ok: true, value: [] }
  })
  await expect(manager.release('cancelled', controller.signal)).rejects.toMatchObject({
    name: 'AbortError',
  })
  expect((await fs.lstat(link)).isSymbolicLink()).toBe(true)
  expect(
    JSON.parse(await readFile(join(manager.rootDir, '.pending-releases.json'), 'utf8')),
  ).toEqual({ cancelled: [] })
})

it('aborts an orphan sweep while repository inspection is in flight', async () => {
  const orphan = join(manager.rootDir, root.projectId, 'old-orphan')
  await mkdir(orphan, { recursive: true })
  const old = new Date(Date.now() - 10 * 60_000)
  await utimes(orphan, old, old)
  const controller = new AbortController()
  const inspect = vi.spyOn(manager.git, 'isRepo').mockImplementationOnce(async () => {
    controller.abort()
    return { ok: true, value: false }
  })
  try {
    await manager.sweepOrphans(async () => false, [repo], controller.signal)
    expect((await fs.lstat(orphan)).isDirectory()).toBe(true)
  } finally {
    inspect.mockRestore()
  }
})
