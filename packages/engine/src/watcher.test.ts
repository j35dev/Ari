import { writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WorkspaceWatcher } from './watcher'

const SETTLE_MS = 120

function sleep(ms: number): Promise<void> {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms))
}

/**
 * Collects onChange batches; `next` fails if no batch lands within 1s. macOS
 * names a changed root after itself, as if it lay inside; that name is left out.
 */
class BatchCollector {
  readonly batches: string[][] = []
  #notify: (() => void) | null = null

  push(batch: string[]): void {
    const paths = batch.filter((path) => basename(path) !== basename(dirname(path)))
    if (paths.length === 0) return
    this.batches.push(paths)
    const notify = this.#notify
    this.#notify = null
    notify?.()
  }

  next(timeoutMs = 1000): Promise<string[]> {
    if (this.#notify !== null) throw new Error('already waiting for a batch')
    return new Promise((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        this.#notify = null
        rejectPromise(new Error(`no change batch within ${timeoutMs}ms`))
      }, timeoutMs)
      this.#notify = () => {
        clearTimeout(timer)
        resolvePromise(this.batches[this.batches.length - 1] ?? [])
      }
    })
  }
}

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ari-watcher-'))
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

describe('WorkspaceWatcher', () => {
  it('batches rapid writes into a single sorted callback', async () => {
    const collector = new BatchCollector()
    const watcher = new WorkspaceWatcher({ events: { onChange: (p) => collector.push(p) } })
    try {
      watcher.watch(dir)
      await sleep(SETTLE_MS)
      const pending = collector.next()
      await Promise.all([
        writeFile(join(dir, 'c.txt'), '1'),
        writeFile(join(dir, 'a.txt'), '2'),
        writeFile(join(dir, 'b.txt'), '3'),
      ])
      const batch = await pending
      expect(batch).toEqual([join(dir, 'a.txt'), join(dir, 'b.txt'), join(dir, 'c.txt')])
      expect(collector.batches).toHaveLength(1)
    } finally {
      await watcher.close()
    }
  })

  it('ignores default noise dirs and root dotfiles, honors extra ignored names', async () => {
    const collector = new BatchCollector()
    const watcher = new WorkspaceWatcher({ events: { onChange: (p) => collector.push(p) } })
    try {
      watcher.watch(dir, { ignored: ['scratch'] })
      await sleep(SETTLE_MS)
      await mkdir(join(dir, 'node_modules'), { recursive: true })
      await mkdir(join(dir, '.git'), { recursive: true })
      await mkdir(join(dir, 'scratch'), { recursive: true })
      await mkdir(join(dir, 'nested', 'dot.dir'), { recursive: true })
      await writeFile(join(dir, 'node_modules', 'pkg.js'), '{}')
      await writeFile(join(dir, '.git', 'index'), '')
      await writeFile(join(dir, '.env'), 'SECRET')
      await writeFile(join(dir, 'scratch', 'x.txt'), 'x')
      await sleep(600)
      expect(collector.batches).toHaveLength(0)
      // Nested dotfiles are past depth 1 and stay watchable.
      await writeFile(join(dir, 'nested', 'dot.dir', 'deep.txt'), 'd')
      expect(await collector.next()).toEqual([join(dir, 'nested', 'dot.dir', 'deep.txt')])
    } finally {
      await watcher.close()
    }
  })

  it('stops at the file index depth and skips build output and nested dot-folders', async () => {
    const collector = new BatchCollector()
    const watcher = new WorkspaceWatcher({ events: { onChange: (p) => collector.push(p) } })
    const deepest = join(dir, 'a', 'b', 'c', 'd', 'e')
    try {
      await mkdir(join(deepest, 'f'), { recursive: true })
      await mkdir(join(dir, 'app', 'obj'), { recursive: true })
      await mkdir(join(dir, 'app', 'bin'), { recursive: true })
      await mkdir(join(dir, 'app', '.cache', 'inner'), { recursive: true })
      watcher.watch(dir)
      await sleep(SETTLE_MS)
      await writeFile(join(deepest, 'f', 'too-deep.txt'), 'x')
      await writeFile(join(dir, 'app', 'obj', 'out.dll'), 'x')
      await writeFile(join(dir, 'app', '.cache', 'inner', 'blob'), 'x')
      await sleep(600)
      expect(collector.batches).toHaveLength(0)
      // Six segments deep is still watched, a nested dotfile too, and `bin`,
      // where many projects keep source scripts.
      await writeFile(join(deepest, 'six.txt'), 'x')
      await writeFile(join(dir, 'app', '.eslintrc'), 'x')
      await writeFile(join(dir, 'app', 'bin', 'run.sh'), 'x')
      await sleep(600)
      expect(collector.batches.flat().sort()).toEqual(
        [
          join(deepest, 'six.txt'),
          join(dir, 'app', '.eslintrc'),
          join(dir, 'app', 'bin', 'run.sh'),
        ].sort(),
      )
    } finally {
      await watcher.close()
    }
  })

  it('close discards pending events and stops delivery', async () => {
    const collector = new BatchCollector()
    const watcher = new WorkspaceWatcher({ events: { onChange: (p) => collector.push(p) } })
    watcher.watch(dir)
    await sleep(SETTLE_MS)
    await writeFile(join(dir, 'pending.txt'), 'x')
    await watcher.close()
    await writeFile(join(dir, 'after-close.txt'), 'y')
    await sleep(600)
    expect(collector.batches).toHaveLength(0)
    await expect(watcher.close()).resolves.toBeUndefined()
    expect(() => watcher.watch(dir)).toThrow(/closed/)
  })

  it('counts distinct watched roots and ignores duplicates', async () => {
    const collector = new BatchCollector()
    const watcher = new WorkspaceWatcher({ events: { onChange: (p) => collector.push(p) } })
    try {
      const other = join(dir, 'other')
      await mkdir(other, { recursive: true })
      expect(watcher.rootCount).toBe(0)
      watcher.watch(dir)
      watcher.watch(other)
      watcher.watch(resolve(dir))
      if (process.platform === 'win32') watcher.watch(resolve(dir).toUpperCase())
      expect(watcher.rootCount).toBe(2)
      await watcher.close()
      expect(watcher.rootCount).toBe(0)
    } finally {
      await watcher.close()
    }
  })
})

/** Linux keeps chokidar, which needs a handle per folder. */
const wholeTree = process.platform === 'win32' || process.platform === 'darwin'

describe.runIf(wholeTree)('WorkspaceWatcher on one OS watch per root', () => {
  const handles = (): number =>
    process.getActiveResourcesInfo().filter((kind) => kind === 'FSEventWrap').length

  async function seed(root: string): Promise<void> {
    await mkdir(join(root, 'src', 'deep'), { recursive: true })
    for (const file of ['a.ts', 'src/b.ts', 'src/deep/c.ts']) await writeFile(join(root, file), '1')
  }

  /** What `act` reports, as sorted relative names; the folders chokidar never names are left out. */
  async function reported(
    root: string,
    recursive: boolean,
    act: () => Promise<unknown>,
  ): Promise<string[]> {
    const probe = 'probe.ts'
    const seen = new Set<string>()
    let last: number
    const watcher = new WorkspaceWatcher({
      recursive,
      debounceMs: 50,
      events: {
        onChange: (paths) => {
          last = Date.now()
          paths.forEach((path) => seen.add(relative(root, path)))
        },
      },
    })
    try {
      watcher.watch(root)
      // A busy machine can take a while to start watching, and what happens before that is lost.
      await vi.waitFor(
        async () => {
          await writeFile(join(root, probe), String(Date.now()))
          expect(seen).toContain(probe)
        },
        { timeout: 10_000, interval: 100 },
      )
      // macOS can still report what was written just before the watch began.
      await sleep(400)
      seen.clear()
      last = 0
      const start = Date.now()
      if (recursive) (globalThis as any).__start = start
      await act()
      // Until it has been quiet for a while, or nothing came at all.
      while (Date.now() - (last || start + 1500) < 500) await sleep(50)
      return [...seen]
        .map((name) => name.replaceAll('\\', '/'))
        .filter((name) => name !== probe && name !== basename(root))
        .sort()
    } finally {
      await watcher.close()
    }
  }

  it('opens one handle however many files the project has', async () => {
    for (let folder = 0; folder < 20; folder++) {
      await mkdir(join(dir, `f${folder}`))
      for (let file = 0; file < 15; file++)
        await writeFile(join(dir, `f${folder}`, `${file}.ts`), '')
    }
    const before = handles()
    const watcher = new WorkspaceWatcher({ events: { onChange: () => undefined } })
    try {
      watcher.watch(dir)
      await sleep(500)
      expect(handles() - before).toBe(1)
    } finally {
      await watcher.close()
    }
    await sleep(50)
    expect(handles()).toBe(before)
  })

  // Run on two trees of their own, so neither watcher sees or blocks the other's.
  it.each<[string, (root: string) => Promise<unknown>]>([
    ['creates a file', (root) => writeFile(join(root, 'src', 'new.ts'), '1')],
    ['changes a file', (root) => writeFile(join(root, 'src', 'b.ts'), '22')],
    ['deletes a file', (root) => rm(join(root, 'src', 'b.ts'))],
    ['renames a file', (root) => rename(join(root, 'a.ts'), join(root, 'z.ts'))],
    ['moves a file', (root) => rename(join(root, 'a.ts'), join(root, 'src', 'a.ts'))],
    [
      'creates a folder with files',
      async (root) => {
        await mkdir(join(root, 'made', 'inner'), { recursive: true })
        await writeFile(join(root, 'made', 'inner', 'x.ts'), '1')
      },
    ],
    ['makes an empty folder', (root) => mkdir(join(root, 'empty'))],
    [
      'moves a folder in',
      async (root) => {
        await mkdir(join(`${root}-outside`, 'inner'), { recursive: true })
        await writeFile(join(`${root}-outside`, 'inner', 'x.ts'), '1')
        await rename(`${root}-outside`, join(root, 'moved'))
      },
    ],
    ['deletes a folder', (root) => rm(join(root, 'src'), { recursive: true })],
  ])(
    'reports the same files as chokidar when someone %s',
    async (label, act) => {
      const [ours, theirs] = [join(dir, 'ours'), join(dir, 'theirs')]
      await Promise.all([seed(ours), seed(theirs)])
      const [seen, expected] = await Promise.all([
        reported(ours, true, () => act(ours)),
        reported(theirs, false, () => act(theirs)),
      ])
      const folders = ['made', 'made/inner', 'moved', 'src', 'src/deep']
      if (label === 'deletes a folder') console.log('DIAG', JSON.stringify(seen) === JSON.stringify(['src','src/b.ts','src/deep','src/deep/c.ts']) ? 'full' : 'PART', JSON.stringify({ seen, expected, start: (globalThis as any).__start, raw: (globalThis as any).__raw.slice(-14) }))
      expect(seen.filter((name) => !folders.includes(name))).toEqual(expected)
      if (label !== 'makes an empty folder') expect(expected).not.toEqual([])
    },
    30_000,
  )

  it('reports a save through a temporary file under its real name', async () => {
    await seed(dir)
    const seen = await reported(dir, true, async () => {
      await writeFile(join(dir, 'a.ts.tmp'), '2')
      await rename(join(dir, 'a.ts.tmp'), join(dir, 'a.ts'))
    })
    expect(seen).toContain('a.ts')
  }, 30_000)

  it('leaves the project folder and every folder in it free to be renamed', async () => {
    const root = join(dir, 'project')
    await seed(root)
    const watcher = new WorkspaceWatcher({ events: { onChange: () => undefined } })
    try {
      watcher.watch(root)
      await sleep(400)
      await rename(join(root, 'src'), join(root, 'lib'))
      await rename(root, join(dir, 'renamed'))
    } finally {
      await watcher.close()
    }
  })

  it.runIf(process.platform === 'win32')('says when a burst outran the OS buffer', async () => {
    const collector = new BatchCollector()
    const lost: string[] = []
    const watcher = new WorkspaceWatcher({
      events: { onChange: (p) => collector.push(p), onLost: (root) => lost.push(root) },
    })
    try {
      watcher.watch(dir)
      await sleep(SETTLE_MS)
      // Written without yielding, so the OS has nowhere to put the names.
      for (let file = 0; file < 2000; file++) writeFileSync(join(dir, `burst-${file}.ts`), '')
      await sleep(600)
      expect(lost).toContain(dir)
      const named = new Set(collector.batches.flat()).size
      expect(named).toBeLessThan(2000)
    } finally {
      await watcher.close()
    }
  })

  it('stops listening to a storm it ignores, until the watch is renewed', async () => {
    const collector = new BatchCollector()
    const lost: string[] = []
    const watcher = new WorkspaceWatcher({
      events: { onChange: (p) => collector.push(p), onLost: (root) => lost.push(root) },
    })
    try {
      await mkdir(join(dir, 'node_modules'))
      watcher.watch(dir)
      await sleep(SETTLE_MS)
      for (let file = 0; file < 20; file++) {
        await writeFile(join(dir, 'node_modules', `few-${file}.js`), '')
      }
      await sleep(400)
      expect(watcher.rootCount).toBe(1)
      expect(lost).toEqual([])

      const before = handles()
      for (let file = 0; file < 400; file++) {
        await writeFile(join(dir, 'node_modules', `many-${file}.js`), '')
      }
      await vi.waitFor(() => expect(watcher.rootCount).toBe(0), { timeout: 3000 })
      expect(lost).toEqual([dir])
      expect(handles()).toBe(before - 1)
      expect(collector.batches).toHaveLength(0)

      expect(await watcher.renew(dir)).toBe(true)
      await sleep(SETTLE_MS)
      const pending = collector.next(3000)
      await writeFile(join(dir, 'after.ts'), '')
      expect(await pending).toEqual([join(dir, 'after.ts')])
    } finally {
      await watcher.close()
    }
  })

  it('asks for a new listing when only the case of a name changed', async () => {
    await seed(dir)
    const lost: string[] = []
    const watcher = new WorkspaceWatcher({
      events: { onChange: () => undefined, onLost: (root) => lost.push(root) },
    })
    try {
      watcher.watch(dir)
      await sleep(SETTLE_MS)
      await rename(join(dir, 'a.ts'), join(dir, 'A.ts'))
      await sleep(600)
      expect(lost).toEqual([dir])
    } finally {
      await watcher.close()
    }
  })

  it('does not follow a junction, even one that loops back', async () => {
    await seed(dir)
    const seen = await reported(dir, true, async () => {
      await symlink(dir, join(dir, 'loop'), 'junction')
      await writeFile(join(dir, 'src', 'b.ts'), '2')
    })
    expect(seen).toEqual(['loop', 'src/b.ts'])
  })

  it.each<[string, (root: string) => Promise<unknown>]>([
    ['deleted and made again', (root) => rm(root, { recursive: true })],
    ['renamed away and replaced', (root) => rename(root, `${root}-old`)],
  ])('watches the folder at the path again after it was %s', async (_label, remove) => {
    const root = join(dir, 'project')
    await seed(root)
    const collector = new BatchCollector()
    const lost: string[] = []
    const watcher = new WorkspaceWatcher({
      events: { onChange: (p) => collector.push(p), onLost: (at) => lost.push(at) },
    })
    try {
      watcher.watch(root)
      expect(await watcher.renew(root)).toBe(true)
      expect(lost).toEqual([])
      await remove(root)
      await sleep(100)
      expect(await watcher.renew(root)).toBe(false)
      expect(watcher.rootCount).toBe(0)
      expect(lost).toEqual([root])

      await mkdir(root)
      expect(await watcher.renew(root)).toBe(true)
      collector.batches.length = 0
      await writeFile(join(root, 'back.ts'), '1')
      await sleep(600)
      expect(collector.batches.flat()).toEqual([join(root, 'back.ts')])
    } finally {
      await watcher.close()
    }
  })

  it('stays unwatched, without throwing, until there is a folder', async () => {
    const root = join(dir, 'missing')
    const lost: string[] = []
    const watcher = new WorkspaceWatcher({
      events: { onChange: () => undefined, onLost: (at) => lost.push(at) },
    })
    watcher.watch(root)
    expect(watcher.rootCount).toBe(0)
    expect(await watcher.renew(root)).toBe(false)
    expect(lost).toEqual([])
    // Whatever was put there before the watch began was never reported.
    await mkdir(root)
    expect(await watcher.renew(root)).toBe(true)
    expect(lost).toEqual([root])
    await watcher.close()
    expect(await watcher.renew(root)).toBe(false)
  })

  it('names a folder that another one replaced, and nothing past the index depth', async () => {
    const root = join(dir, 'project')
    await seed(root)
    await mkdir(join(dir, 'deep', 'b', 'c', 'd', 'e', 'f'), { recursive: true })
    await writeFile(join(dir, 'deep', 'b', 'c', 'd', 'e', 'six.ts'), '1')
    await writeFile(join(dir, 'deep', 'b', 'c', 'd', 'e', 'f', 'seven.ts'), '1')
    const seen = await reported(root, true, async () => {
      await rename(join(root, 'src'), join(dir, 'src-old'))
      await mkdir(join(root, 'src'))
      await rename(join(dir, 'deep'), join(root, 'deep'))
    })
    expect(seen).toEqual(['deep', 'deep/b/c/d/e/six.ts', 'src'])
  })
})
