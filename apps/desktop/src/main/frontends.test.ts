// @vitest-environment node
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FrontendLibrary } from './frontends'

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(
    dirs
      .splice(0)
      .map((dir) => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })),
  )
})

/** What a page does once the window opens it; null is Ari's own window. */
type Page = (library: FrontendLibrary) => void
const starts: Page = (library) => library.ready()
const hangs: Page = () => undefined

async function setup(root?: string, ready = 200) {
  const dir = root ?? (await mkdtemp(join(tmpdir(), 'ari-frontends-')))
  if (!root) dirs.push(dir)
  const opened: (string | null)[] = []
  const confirm = vi.fn(async () => true)
  const publish = vi.fn()
  const page = { next: starts }
  const library: FrontendLibrary = new FrontendLibrary({
    root: dir,
    ariVersion: '1.2.3',
    repository: 'https://example.com/ari.git',
    refs: ['abc'],
    publish,
    readyMs: { switch: ready, launch: ready, loaded: 20, settle: 10 },
    window: {
      open: (index) => {
        opened.push(index)
        if (index) queueMicrotask(() => page.next(library))
      },
      confirm,
    },
  })
  return { dir, library, opened, confirm, publish, page }
}

async function build(dir: string, text = 'one') {
  const folder = join(dir, `dist-${text}`)
  await mkdir(join(folder, 'assets'), { recursive: true })
  await writeFile(join(folder, 'index.html'), text)
  await writeFile(join(folder, 'assets', 'app.js'), text)
  await writeFile(join(folder, 'ari-frontend.json'), JSON.stringify({ ariVersion: '1.2.2' }))
  return folder
}
const builds = (dir: string) => readdir(join(dir, 'builds')).catch(() => [])

describe('FrontendLibrary', () => {
  it('asks once, then runs its own copy of the build', async () => {
    const { dir, library, opened, confirm } = await setup()
    const directory = await build(dir)
    await library.use({ id: 'mine', name: 'Mine', directory })
    await rm(directory, { recursive: true })

    expect(await readFile(opened.at(-1)!, 'utf8')).toBe('one')
    expect(library.active).toMatchObject({ id: 'mine', name: 'Mine', ariVersion: '1.2.2' })

    await library.use({ id: 'mine', directory: await build(dir, 'two') })
    expect(await readFile(opened.at(-1)!, 'utf8')).toBe('two')
    expect(library.active?.name).toBe('Mine')
    expect(confirm).toHaveBeenCalledTimes(1)
    // The build it replaced is gone.
    expect(await builds(dir)).toEqual([library.active!.build])
  })

  it('changes nothing when the user says no', async () => {
    const { dir, library, opened, confirm } = await setup()
    confirm.mockResolvedValueOnce(false)
    await expect(library.use({ id: 'mine', directory: await build(dir) })).rejects.toThrow(
      'did not allow',
    )
    expect(opened).toEqual([])
    expect(library.list().frontends).toEqual([])
    expect(await builds(dir)).toEqual([])
  })

  it('returns to the previous build when the new one never starts, and says what it logged', async () => {
    const { dir, library, opened, page } = await setup()
    await library.use({ id: 'mine', directory: await build(dir) })
    const good = opened.at(-1)
    page.next = (it) => {
      const font = `Loading the font 'data:font/woff2;base64,${'A'.repeat(900)}' failed`
      it.logged(font)
      it.logged(font)
      it.logged('TypeError: nope')
    }
    const failure = await library
      .use({ id: 'mine', directory: await build(dir, 'two') })
      .catch((error: Error) => error.message)

    expect(failure).toContain('went back to the previous one')
    expect(failure).toContain('TypeError: nope')
    expect(String(failure).match(/Loading the font/g)).toHaveLength(1)
    expect(String(failure).length).toBeLessThan(400)
    expect(opened.at(-1)).toBe(good)
    expect(await builds(dir)).toEqual([library.active!.build])
  })

  it('does not wait out the clock for a page that reports its own crash', async () => {
    const { dir, library, page } = await setup()
    page.next = (it) => it.ready('Error: boom')
    await expect(library.use({ id: 'mine', directory: await build(dir) })).rejects.toThrow(
      'It crashed: Error: boom',
    )
    expect(library.active).toBeNull()
  })

  it('gives up soon after a page has loaded without starting', async () => {
    // Waiting out the full time would run into the test's own limit.
    const { dir, library, page } = await setup(undefined, 60_000)
    page.next = (it) => it.loaded()
    await expect(library.use({ id: 'mine', directory: await build(dir) })).rejects.toThrow(
      'did not finish starting',
    )
  })

  it('counts a crash straight after the first paint as not starting', async () => {
    const { dir, library, page } = await setup()
    page.next = (it) => {
      it.ready()
      queueMicrotask(() => it.ready('Error: late'))
    }
    await expect(library.use({ id: 'mine', directory: await build(dir) })).rejects.toThrow('late')
  })

  it('opens the chosen frontend at the next launch, and drops one that no longer starts', async () => {
    const first = await setup()
    await first.library.use({ id: 'mine', directory: await build(first.dir) })

    const second = await setup(first.dir)
    expect(await second.library.load()).toBe(first.opened.at(-1))
    second.library.watchLaunch()
    await vi.waitFor(() => expect(second.library.active).toBeNull())
    expect(second.opened).toEqual([null])
    expect(second.library.list().frontends[0]?.problem).toContain('did not finish starting')

    // Remembered, so the launch after that is not another blank window.
    await vi.waitFor(async () => {
      const third = await setup(first.dir)
      expect(await third.library.load()).toBeNull()
    })
  })

  it('starts with its own window when the files are missing or the list is unreadable', async () => {
    const first = await setup()
    await first.library.use({ id: 'mine', directory: await build(first.dir) })
    await rm(join(first.dir, 'builds'), { recursive: true })
    const second = await setup(first.dir)
    expect(await second.library.load()).toBeNull()
    expect(second.library.list().frontends[0]?.problem).toBe('Its files are missing.')

    await writeFile(join(first.dir, 'frontends.json'), '{ nope')
    expect(await (await setup(first.dir)).library.load()).toBeNull()
  })

  it('never opens a build outside its own folder', async () => {
    const { dir, library } = await setup()
    await build(dir)
    await writeFile(
      join(dir, 'frontends.json'),
      JSON.stringify({
        active: 'mine',
        frontends: [
          {
            id: 'mine',
            name: 'Mine',
            build: '../dist-one',
            ariVersion: null,
            updatedAt: 1,
            problem: null,
          },
        ],
      }),
    )
    expect(await library.load()).toBeNull()
  })

  it('goes back to its own window at once, even while a page is still coming up', async () => {
    const { dir, library, opened, page } = await setup()
    await library.use({ id: 'mine', directory: await build(dir) })
    page.next = hangs
    const pending = library.use({ id: 'mine', directory: await build(dir, 'two') })
    pending.catch(() => undefined)
    await vi.waitFor(() => expect(opened).toHaveLength(2))
    await library.restore()
    await expect(pending).rejects.toThrow()
    expect(opened.at(-1)).toBeNull()
    expect(library.active).toBeNull()
    // Still in the list, to switch on again.
    page.next = starts
    await library.use({ id: 'mine' })
    expect(library.active?.id).toBe('mine')
  })

  it('reloads after one crash and gives up after two', async () => {
    const { dir, library, opened } = await setup()
    expect(library.crashed('oom')).toBe(false)
    await library.use({ id: 'mine', directory: await build(dir) })
    expect(library.crashed('oom')).toBe(false)
    expect(library.crashed('oom')).toBe(true)
    await vi.waitFor(() => expect(library.active).toBeNull())
    expect(opened.at(-1)).toBeNull()
  })

  it('removes the build and the source', async () => {
    const { dir, library, opened } = await setup()
    await library.use({ id: 'mine', directory: await build(dir) })
    await mkdir(library.sourceFolder('mine'), { recursive: true })
    await library.remove('mine')
    expect(opened.at(-1)).toBeNull()
    expect(await builds(dir)).toEqual([])
    expect(existsSync(library.sourceFolder('mine'))).toBe(false)
  })

  it('refuses what is not a build, before asking', async () => {
    const { dir, library, confirm } = await setup()
    await mkdir(join(dir, 'empty'))
    await expect(library.use({ id: 'mine', directory: join(dir, 'empty') })).rejects.toThrow(
      'no index.html',
    )
    await expect(library.use({ id: 'mine', directory: 'dist' })).rejects.toThrow('full path')
    await expect(library.use({ id: 'mine' })).rejects.toThrow('no frontend called mine')

    const linked = await build(dir, 'linked')
    // A junction needs no special rights on Windows.
    await symlink(join(dir, 'empty'), join(linked, 'out'), 'junction')
    await expect(library.use({ id: 'mine', directory: linked })).rejects.toThrow('is a link')
    expect(confirm).not.toHaveBeenCalled()
  })
})
