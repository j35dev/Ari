import { writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FILE_INDEX_CAP, ProjectFileIndex, walkWorkspaceFiles } from './file-index'
import {
  closeAllWatchers,
  ensureProjectWatched,
  getIndexedFiles,
  getWatcher,
  sameRoot,
  stopWatchingProject,
  stopWatchingUnder,
  watchedFiles,
} from './watcher-bridge'

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ari-watcher-bridge-'))
})

afterEach(async () => {
  await closeAllWatchers()
  await rm(dir, { recursive: true, force: true })
})

function sleep(ms: number): Promise<void> {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms))
}

describe('watcher bridge', () => {
  it('lazily creates and reuses one watcher per project path', () => {
    const first = getWatcher(dir)
    const second = getWatcher(dir)
    expect(second).toBe(first)
    expect(first.rootCount).toBe(1)
  })

  it('maps distinct project paths to distinct watchers', async () => {
    const other = join(dir, 'other')
    await mkdir(other, { recursive: true })
    const a = getWatcher(dir)
    const b = getWatcher(other)
    expect(b).not.toBe(a)
  })

  it('closes every watcher on closeAllWatchers', async () => {
    const watcher = getWatcher(dir)
    await closeAllWatchers()
    expect(watcher.rootCount).toBe(0)
    expect(getWatcher(dir)).not.toBe(watcher)
  })

  it('stops one project without touching the others', async () => {
    const other = join(dir, 'other')
    await mkdir(other, { recursive: true })
    const stopped = getWatcher(dir)
    const kept = getWatcher(other)

    await stopWatchingProject(dir, 'p1')
    expect(stopped.rootCount).toBe(0)
    // The next watch request starts fresh instead of reusing the closed one.
    expect(getWatcher(dir)).not.toBe(stopped)
    expect(kept.rootCount).toBe(1)
    expect(getWatcher(other)).toBe(kept)
  })

  it('stops all watchers inside a workspace while preserving sibling prefixes', async () => {
    const root = join(dir, 'work')
    const nested = join(root, 'src')
    const sibling = join(dir, 'work-other')
    await mkdir(nested, { recursive: true })
    await mkdir(sibling)
    const watchers = [getWatcher(root), getWatcher(nested)]
    const kept = getWatcher(sibling)
    await stopWatchingUnder(root)
    expect(watchers.map((watcher) => watcher.rootCount)).toEqual([0, 0])
    expect(kept.rootCount).toBe(1)
    await expect(stopWatchingUnder(root)).resolves.toBeUndefined()
  })

  it('drops the file index of a removed project', async () => {
    await ensureProjectWatched({ id: 'p2', path: dir }, { debounceMs: 25 })
    expect(getIndexedFiles('p2')).not.toBeNull()

    await stopWatchingProject(dir, 'p2')
    expect(getIndexedFiles('p2')).toBeNull()
  })

  it('is a no-op for a path that was never watched', async () => {
    await expect(stopWatchingProject(join(dir, 'never-watched'), 'nope')).resolves.toBeUndefined()
  })

  it('builds the file index for a project and is idempotent per id', async () => {
    await mkdir(join(dir, 'src'), { recursive: true })
    await writeFile(join(dir, 'src', 'a.ts'), '')
    await writeFile(join(dir, 'b.md'), '')

    await ensureProjectWatched({ id: 'p1', path: dir }, { debounceMs: 25 })
    await ensureProjectWatched({ id: 'p1', path: dir }, { debounceMs: 25 })
    expect(getIndexedFiles('p1')).toEqual(['b.md', 'src/a.ts'])
  })

  it('applies watcher change batches to the project index', async () => {
    await ensureProjectWatched({ id: 'p2', path: dir }, { debounceMs: 25 })
    await sleep(150)

    const added = join(dir, 'later.ts')
    await writeFile(added, '')
    await vi.waitFor(() => expect(getIndexedFiles('p2')).toContain('later.ts'), {
      timeout: 3000,
    })

    await rm(added)
    await vi.waitFor(() => expect(getIndexedFiles('p2')).not.toContain('later.ts'), {
      timeout: 3000,
    })
  })

  it('clears indexes on closeAllWatchers', async () => {
    await ensureProjectWatched({ id: 'p3', path: dir }, { debounceMs: 25 })
    expect(getIndexedFiles('p3')).not.toBeNull()
    await closeAllWatchers()
    expect(getIndexedFiles('p3')).toBeNull()
  })

  it('serves watched files only for projects already being watched', async () => {
    await writeFile(join(dir, 'a.ts'), '')
    expect(await watchedFiles('p4')).toBeNull()

    // A caller arriving mid-build waits for the complete listing.
    const first = ensureProjectWatched({ id: 'p4', path: dir }, { debounceMs: 25 })
    expect(await watchedFiles('p4')).toEqual(['a.ts'])
    await first

    await stopWatchingProject(dir, 'p4')
    expect(await watchedFiles('p4')).toBeNull()
  })

  // The platforms with one OS watch per project; chokidar cannot do all of this.
  describe.runIf(process.platform === 'win32' || process.platform === 'darwin')('one watch', () => {
    let root: string

    beforeEach(async () => {
      root = join(dir, 'project')
      await mkdir(join(root, 'src', 'deep'), { recursive: true })
      for (const file of ['a.ts', 'src/b.ts', 'src/deep/c.ts'])
        await writeFile(join(root, file), '')
    })

    it.each<[string, () => Promise<unknown>]>([
      [
        'a new folder with files',
        async () => {
          await mkdir(join(root, 'made', 'inner'), { recursive: true })
          await writeFile(join(root, 'made', 'inner', 'x.ts'), '')
        },
      ],
      ['a renamed folder', () => rename(join(root, 'src'), join(root, 'lib'))],
      ['a moved folder', () => rename(join(root, 'src', 'deep'), join(root, 'deep'))],
      ['a folder moved out', () => rename(join(root, 'src'), join(dir, 'src'))],
      ['a deleted folder', () => rm(join(root, 'src'), { recursive: true })],
      [
        'a folder swapped for an empty one',
        async () => {
          await rename(join(root, 'src'), join(dir, 'src'))
          await mkdir(join(root, 'src'))
        },
      ],
      [
        'a folder swapped for another',
        async () => {
          await mkdir(join(dir, 'next'))
          await writeFile(join(dir, 'next', 'n.ts'), '')
          await rename(join(root, 'src'), join(dir, 'src'))
          await rename(join(dir, 'next'), join(root, 'src'))
        },
      ],
      ['a name that only changed case', () => rename(join(root, 'a.ts'), join(root, 'A.ts'))],
      ['a folder name that only changed case', () => rename(join(root, 'src'), join(root, 'SRC'))],
      [
        'a project folder made again',
        async () => {
          await rm(root, { recursive: true })
          await mkdir(root)
          await writeFile(join(root, 'fresh.ts'), '')
        },
      ],
      [
        'a project folder swapped for another',
        async () => {
          await rename(root, `${root}-old`)
          await mkdir(root)
          await writeFile(join(root, 'fresh.ts'), '')
        },
      ],
    ])('lists what is on disk after %s', async (_label, act) => {
      await ensureProjectWatched({ id: 'p5', path: root }, { debounceMs: 25 })
      await sleep(150)
      const before = getIndexedFiles('p5')
      await act()
      await sleep(400)
      const listed = await walkWorkspaceFiles(root, FILE_INDEX_CAP)
      expect(listed).not.toEqual(before)
      expect(await watchedFiles('p5')).toEqual(listed)
      // And it goes on from there.
      await writeFile(join(root, 'after.ts'), '')
      await vi.waitFor(() => expect(getIndexedFiles('p5')).toContain('after.ts'), { timeout: 3000 })
    })

    // Only Windows drops names this soon.
    it.runIf(process.platform === 'win32')('walks once, on request, after a burst', async () => {
      const init = vi.spyOn(ProjectFileIndex.prototype, 'init')
      try {
        await ensureProjectWatched({ id: 'p6', path: root }, { debounceMs: 25 })
        for (let round = 0; round < 3; round++) {
          for (let file = 0; file < 700; file++) {
            writeFileSync(join(root, 'src', `r${round}-${file}.ts`), '')
          }
          await sleep(100)
        }
        await sleep(300)
        expect(init).toHaveBeenCalledTimes(1)
        const [files] = await Promise.all([watchedFiles('p6'), watchedFiles('p6')])
        expect(files).toHaveLength(3 + 2100)
        expect(init).toHaveBeenCalledTimes(2)
      } finally {
        init.mockRestore()
      }
    })

    it('lists nothing for a folder that is gone, and its files once it is back', async () => {
      await ensureProjectWatched({ id: 'p7', path: root }, { debounceMs: 25 })
      await rm(root, { recursive: true })
      expect(await watchedFiles('p7')).toEqual([])
      await mkdir(root)
      await writeFile(join(root, 'back.ts'), '')
      expect(await watchedFiles('p7')).toEqual(['back.ts'])
    })
  })

  it('compares roots under the platform case rules', () => {
    expect(sameRoot(join(dir, 'x'), join(dir, 'x', '..', 'x'))).toBe(true)
    expect(sameRoot(join(dir, 'x'), join(dir, 'y'))).toBe(false)
    if (process.platform === 'win32') expect(sameRoot(dir.toUpperCase(), dir)).toBe(true)
  })
})
