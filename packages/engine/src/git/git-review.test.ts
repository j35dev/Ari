import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GitReviewService } from './git-review'

const roots: string[] = []
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
async function repository() {
  const root = await mkdtemp(join(tmpdir(), 'ari-review-'))
  roots.push(root)
  git(root, 'init', '-b', 'main')
  git(root, 'config', 'user.name', 'Ari tests')
  git(root, 'config', 'user.email', 'test@ari.local')
  git(root, 'config', 'commit.gpgsign', 'false')
  git(root, 'config', 'core.autocrlf', 'false')
  await writeFile(join(root, 'app.ts'), 'one\n')
  await writeFile(join(root, '.gitignore'), 'ignored.txt\n')
  git(root, 'add', '.')
  git(root, 'commit', '-m', 'base')
  return root
}
afterEach(async () => {
  await Promise.all(
    roots
      .splice(0)
      .map((root) => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })),
  )
})

describe('snapshot-backed Git review', { timeout: 60_000 }, () => {
  it('isolates review scopes by comparison, selected base, branch and workspace', async () => {
    const root = await repository()
    await writeFile(join(root, 'app.ts'), 'two\n')
    git(root, 'add', 'app.ts')
    const service = new GitReviewService(root)
    const working = await service.manifest({ kind: 'working-tree' })
    const staged = await service.manifest({ kind: 'staged' })
    const automatic = await service.manifest({ kind: 'branch' })
    const explicit = await service.manifest({ kind: 'branch', base: 'main' })
    git(root, 'switch', '-c', 'feature')
    const branch = await service.manifest({ kind: 'working-tree' })
    const other = await new GitReviewService(await repository()).manifest({ kind: 'working-tree' })
    for (const result of [working, staged, automatic, explicit, branch, other])
      if (!result.ok) throw new Error(result.error.message)
    expect(
      new Set(
        [working, staged, automatic, explicit, branch, other].map((result) =>
          result.ok ? result.value.reviewScopeId : null,
        ),
      ).size,
    ).toBe(6)
    git(root, 'commit', '-m', 'new base')
    await writeFile(join(root, 'app.ts'), 'six\n')
    const newBase = await service.manifest({ kind: 'working-tree' })
    if (!newBase.ok || !branch.ok) throw new Error('review unavailable')
    expect(newBase.value.reviewScopeId).not.toBe(branch.value.reviewScopeId)
  })

  it('fingerprints binary content, modes, deletions and literal rename paths from snapshot objects', async () => {
    const root = await repository()
    await writeFile(join(root, 'image.bin'), Buffer.from([0, 1, 2]))
    git(root, 'add', 'image.bin')
    git(root, 'commit', '-m', 'binary base')
    await writeFile(join(root, 'image.bin'), Buffer.from([0, 3, 4]))
    const service = new GitReviewService(root)
    const first = await service.manifest({ kind: 'working-tree' })
    await writeFile(join(root, 'image.bin'), Buffer.from([0, 5, 6]))
    const second = await service.manifest({ kind: 'working-tree' })
    git(root, 'mv', 'app.ts', 'renamed [file].ts')
    const rename = await service.manifest({ kind: 'working-tree' })
    git(root, 'update-index', '--chmod=+x', 'renamed [file].ts')
    const executable = await service.manifest({ kind: 'staged' })
    git(root, 'rm', '-f', 'renamed [file].ts')
    const deleted = await service.manifest({ kind: 'working-tree' })
    if (!first.ok || !second.ok || !rename.ok || !executable.ok || !deleted.ok)
      throw new Error('review unavailable')
    expect(first.value.files[0]?.binary).toBe(true)
    expect(first.value.files[0]?.contentId).toMatch(/^[a-f0-9]{64}$/)
    expect(second.value.files[0]?.contentId).not.toBe(first.value.files[0]?.contentId)
    const renamed = rename.value.files.find((file) => file.kind === 'renamed')!
    const mode = executable.value.files.find((file) => file.kind === 'renamed')!
    expect(renamed).toMatchObject({ path: 'renamed [file].ts', oldPath: 'app.ts' })
    expect(mode.contentId).not.toBe(renamed.contentId)
    const deletion = deleted.value.files.find((file) => file.path === 'app.ts')!
    expect(deletion.kind).toBe('deleted')
    expect(deletion.contentId).toMatch(/^[a-f0-9]{64}$/)
  })

  it('counts branch and changed files without reading history or ignored paths', async () => {
    const root = await repository()
    await writeFile(join(root, 'app.ts'), 'one\ntwo\n')
    await writeFile(join(root, 'fresh.ts'), 'fresh\n')
    await writeFile(join(root, 'ignored.txt'), 'private\n')
    const summary = await new GitReviewService(root).summary()
    if (!summary.ok) throw new Error(summary.error.message)
    expect(summary.value).toEqual({
      branch: 'main',
      changedFiles: 2,
      // One line added to app.ts, one in the new fresh.ts; ignored.txt not counted.
      additions: 2,
      deletions: 0,
      upstream: null,
      ahead: 0,
      behind: 0,
      hasRemote: false,
      operation: null,
    })
  })

  it('counts deleted lines and leaves binary new files out of the line totals', async () => {
    const root = await repository()
    await writeFile(join(root, 'app.ts'), '')
    await writeFile(join(root, 'notes.md'), 'a\nb\nc')
    await writeFile(join(root, 'blob.bin'), Buffer.from([0, 1, 2]))
    const summary = await new GitReviewService(root).summary()
    if (!summary.ok) throw new Error(summary.error.message)
    expect(summary.value).toMatchObject({ changedFiles: 3, additions: 3, deletions: 1 })
  })

  it('leaves line totals out before the first commit', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ari-review-'))
    roots.push(root)
    git(root, 'init', '-b', 'main')
    await writeFile(join(root, 'first.ts'), 'first\n')
    const summary = await new GitReviewService(root).summary()
    if (!summary.ok) throw new Error(summary.error.message)
    expect(summary.value.changedFiles).toBe(1)
    expect(summary.value).not.toHaveProperty('additions')
  })

  it('separates staged and unstaged scopes without changing the real index or HEAD', async () => {
    const root = await repository()
    await writeFile(join(root, 'app.ts'), 'one\nstaged\n')
    git(root, 'add', 'app.ts')
    await writeFile(join(root, 'app.ts'), 'one\nstaged\nunstaged\n')
    const before = [git(root, 'write-tree'), git(root, 'rev-parse', 'HEAD')]
    const service = new GitReviewService(root)
    const staged = await service.manifest({ kind: 'staged' })
    const unstaged = await service.manifest({ kind: 'unstaged' })
    if (!staged.ok || !unstaged.ok) throw new Error('review unavailable')
    expect(staged.value.files[0]).toMatchObject({
      path: 'app.ts',
      staged: true,
      unstaged: true,
      additions: 1,
    })
    const stagedPatch = await service.diff(staged.value.id, 'app.ts')
    if (!stagedPatch.ok) throw new Error(stagedPatch.error.message)
    expect(stagedPatch.value).toContain('+staged')
    const patch = await service.diff(unstaged.value.id, 'app.ts')
    if (!patch.ok) throw new Error(patch.error.message)
    expect(patch.value).toContain('+unstaged')
    expect(patch.value).not.toContain('+staged')
    expect([git(root, 'write-tree'), git(root, 'rev-parse', 'HEAD')]).toEqual(before)
  })

  it('includes new literal-path files, excludes ignored files, and keeps old comparisons immutable', async () => {
    const root = await repository()
    await writeFile(join(root, 'new [日本語].ts'), 'fresh\n')
    await writeFile(join(root, 'ignored.txt'), 'private\n')
    const service = new GitReviewService(root)
    const review = await service.manifest({ kind: 'working-tree' })
    if (!review.ok) throw new Error(review.error.message)
    expect(review.value.files.map((file) => file.path)).toEqual(['new [日本語].ts'])
    await writeFile(join(root, 'new [日本語].ts'), 'later edit\n')
    const patch = await service.diff(review.value.id, 'new [日本語].ts')
    if (!patch.ok) throw new Error(patch.error.message)
    expect(patch.value).toContain('+fresh')
    expect(patch.value).not.toContain('later edit')
    expect(git(root, 'status', '--porcelain')).toContain('??')
  })

  it('keeps committed agent changes in branch scope and supports a single commit', async () => {
    const root = await repository()
    git(root, 'switch', '-c', 'feature/review')
    await writeFile(join(root, 'app.ts'), 'committed\n')
    git(root, 'add', 'app.ts')
    git(root, 'commit', '-m', 'agent change')
    await writeFile(join(root, 'fresh.ts'), 'uncommitted\n')
    const service = new GitReviewService(root)
    const branch = await service.manifest({ kind: 'branch' })
    const working = await service.manifest({ kind: 'working-tree' })
    const commit = await service.manifest({ kind: 'commit', ref: 'HEAD' })
    if (!branch.ok || !working.ok || !commit.ok) throw new Error('review unavailable')
    expect(branch.value.files.map((file) => file.path)).toEqual(['app.ts', 'fresh.ts'])
    expect(working.value.files.map((file) => file.path)).toEqual(['fresh.ts'])
    expect(commit.value.files.map((file) => file.path)).toEqual(['app.ts'])
    expect(commit.value.live).toBe(false)
  })

  it('scopes a nested project without exposing sibling changes', async () => {
    const root = await repository()
    await mkdir(join(root, 'nested'))
    await writeFile(join(root, 'nested', 'file.ts'), 'inside\n')
    await writeFile(join(root, 'outside.ts'), 'outside\n')
    const service = new GitReviewService(join(root, 'nested'))
    const review = await service.manifest({ kind: 'working-tree' })
    if (!review.ok) throw new Error(review.error.message)
    expect(review.value.files.map((file) => file.path)).toEqual(['file.ts'])
    expect(await service.diff(review.value.id, '../outside.ts')).toMatchObject({
      ok: false,
      error: { code: 'stale' },
    })
    const patch = await service.diff(review.value.id, 'file.ts')
    if (!patch.ok) throw new Error(patch.error.message)
    expect(patch.value).toContain('+inside')
  })

  it('handles unborn repositories and requires stable turn endpoints', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ari-unborn-review-'))
    roots.push(root)
    git(root, 'init', '-b', 'main')
    await writeFile(join(root, 'first.ts'), 'first\n')
    const service = new GitReviewService(root)
    const review = await service.manifest({ kind: 'working-tree' })
    if (!review.ok) throw new Error(review.error.message)
    expect(review.value.files[0]).toMatchObject({ path: 'first.ts', additions: 1 })
    expect(await service.manifest({ kind: 'turn', turnId: 'turn_1' })).toMatchObject({
      ok: false,
      error: { code: 'unavailable' },
    })
    const controller = new AbortController()
    controller.abort()
    expect(await service.manifest({ kind: 'working-tree' }, {}, controller.signal)).toMatchObject({
      ok: false,
      error: { code: 'unavailable' },
    })
  })

  it('starts its reads side by side, one per turn of the event loop, and reads each fact once', async () => {
    const root = await repository()
    await writeFile(join(root, 'app.ts'), 'two\n')
    const service = new GitReviewService(root)
    let turn = 0
    let ticking = true
    const tick = () => {
      turn++
      if (ticking) setImmediate(tick)
    }
    tick()
    const started: number[] = []
    let release = () => {}
    const gate = new Promise<void>((resolve) => (release = resolve))
    // Nothing answers before every read has started.
    const hold =
      <A extends unknown[], T>(read: (...args: A) => Promise<T>) =>
      async (...args: A) => {
        started.push(turn)
        await gate
        return read(...args)
      }
    const { git: runner, checkpoints } = service
    const heldRun = hold(runner.run.bind(runner))
    const heldIndex = hold(checkpoints.indexTree.bind(checkpoints))
    const heldWorktree = hold(checkpoints.worktreeTree.bind(checkpoints))
    const run = vi.spyOn(runner, 'run').mockImplementation(heldRun)
    const index = vi.spyOn(checkpoints, 'indexTree').mockImplementation(heldIndex)
    const worktree = vi.spyOn(checkpoints, 'worktreeTree').mockImplementation(heldWorktree)
    const reviews = Promise.all([1, 2, 3].map(() => service.manifest({ kind: 'working-tree' })))
    try {
      // Status, places and remotes, the index, the working tree.
      await vi.waitFor(() => expect(started).toHaveLength(15))
      expect(new Set(started).size).toBe(15)
    } finally {
      ticking = false
      release()
    }
    for (const review of await reviews) {
      if (!review.ok) throw new Error(review.error.message)
      expect(review.value.files).toMatchObject([{ path: 'app.ts', additions: 1, deletions: 1 }])
    }
    // Then the tree of HEAD and one diff.
    expect(run).toHaveBeenCalledTimes(3 * 5)

    // A commit never changes, so neither the index nor the folder is read for it.
    index.mockClear()
    worktree.mockClear()
    const commit = await service.manifest({ kind: 'commit', ref: 'HEAD' })
    expect(commit).toMatchObject({ ok: true, value: { baseLabel: 'Empty tree', live: false } })
    expect(index).not.toHaveBeenCalled()
    expect(worktree).not.toHaveBeenCalled()
  })

  it.each(['', 'nested'])('reports an unfinished merge and its conflict from "%s"', async (at) => {
    const root = await repository()
    await mkdir(join(root, 'nested'))
    const path = join(root, 'nested', 'file.ts')
    const commit = async (text: string) => {
      await writeFile(path, text)
      git(root, 'add', '.')
      git(root, 'commit', '-m', 'edit')
    }
    await commit('base\n')
    git(root, 'switch', '-c', 'theirs')
    await commit('theirs\n')
    git(root, 'switch', 'main')
    await commit('ours\n')
    const service = new GitReviewService(join(root, at))
    expect(await service.status()).toMatchObject({ ok: true, value: { operation: null } })
    expect(() => git(root, 'merge', 'theirs')).toThrow()
    const file = { path: at ? 'file.ts' : 'nested/file.ts', kind: 'conflicted' }
    expect(await service.status()).toMatchObject({
      ok: true,
      value: { operation: 'merge', files: [file] },
    })
    expect(await service.manifest({ kind: 'working-tree' })).toMatchObject({
      ok: true,
      value: { files: [file] },
    })
    // A conflicted index has no tree.
    expect((await service.manifest({ kind: 'staged' })).ok).toBe(false)
  })

  it('keeps line counts apart from names that look like Git records', async () => {
    const root = await repository()
    git(root, 'config', 'core.protectNTFS', 'false')
    const add = (from: string, path: string) =>
      git(
        root,
        'update-index',
        '--add',
        '--cacheinfo',
        '100644',
        git(root, 'rev-parse', from),
        path,
      )
    const odd = [':100644 100644 a b M', '3\t4\tname', 'line\nbreak']
    // Only in the index: Windows cannot hold files with these names.
    for (const path of odd) add('HEAD:.gitignore', path)
    add('HEAD:app.ts', ':renamed.ts')
    git(root, 'update-index', '--force-remove', 'app.ts')
    const review = await new GitReviewService(root).manifest({ kind: 'staged' })
    if (!review.ok) throw new Error(review.error.message)
    const files = new Map(review.value.files.map((file) => [file.path, file]))
    expect([...files.keys()].sort()).toEqual([...odd, ':renamed.ts'].sort())
    for (const path of odd)
      expect(files.get(path)).toMatchObject({ kind: 'added', additions: 1, deletions: 0 })
    expect(files.get(':renamed.ts')).toMatchObject({ kind: 'renamed', oldPath: 'app.ts' })
    expect(review.value.files.every((file) => file.contentId)).toBe(true)
  })

  it('retains rename and binary metadata and enforces the per-file size cap', async () => {
    const root = await repository()
    git(root, 'mv', 'app.ts', 'renamed.ts')
    await writeFile(join(root, 'image.bin'), Buffer.from([0, 1, 2]))
    await writeFile(join(root, 'large.txt'), 'new line\n'.repeat(140_000))
    const service = new GitReviewService(root)
    const review = await service.manifest({ kind: 'working-tree' })
    if (!review.ok) throw new Error(review.error.message)
    expect(review.value.files).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: 'renamed.ts', oldPath: 'app.ts', kind: 'renamed' }),
        expect.objectContaining({ path: 'image.bin', binary: true }),
      ]),
    )
    expect(await service.diff(review.value.id, 'large.txt')).toMatchObject({
      ok: false,
      error: { code: 'too-large' },
    })
    expect((await service.diff(review.value.id, 'renamed.ts')).ok).toBe(true)
  })

  it('keeps session endpoints after commits and turn endpoints after later edits', async () => {
    const root = await repository()
    const base = git(root, 'rev-parse', 'HEAD')
    await writeFile(join(root, 'app.ts'), 'agent edit\n')
    git(root, 'add', 'app.ts')
    git(root, 'commit', '-m', 'agent')
    const head = git(root, 'rev-parse', 'HEAD')
    const service = new GitReviewService(root)
    expect((await service.manifest({ kind: 'session' }, { base })).ok).toBe(true)
    await writeFile(join(root, 'app.ts'), 'manual edit\n')
    const turn = await service.manifest({ kind: 'turn', turnId: 'turn_1' }, { base, head })
    if (!turn.ok) throw new Error(turn.error.message)
    const patch = await service.diff(turn.value.id, 'app.ts')
    if (!patch.ok) throw new Error(patch.error.message)
    expect(patch.value).toContain('+agent edit')
    expect(patch.value).not.toContain('manual edit')
    expect(turn.value.live).toBe(false)
  })
})
