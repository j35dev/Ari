// @vitest-environment node
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { ProjectStore } from '@ari/engine/projects'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { FoundRepositoryList } from './found-repositories'
import { explain, parseCloneProgress, ProjectClones, readCloneSource } from './project-clone'
import { defaultProjectsFolder } from './project-create'
import { RepositoryIdentities } from './remote-host-metadata'
import { git, gitServer, type GitServer } from './testing/git-server'

let shared: string
let server: GitServer
beforeAll(async () => {
  shared = await realpath(await mkdtemp(join(tmpdir(), 'ari-git-server-')))
  server = await gitServer(shared, ['team/sample.git', 'team/other.git'])
})
afterAll(async () => {
  await server.close()
  await rm(shared, { recursive: true, force: true, maxRetries: 10 })
})

let root: string
let home: string
let projects: ProjectStore
let clones: ProjectClones
let found: FoundRepositoryList
beforeEach(async () => {
  server.clones = 0
  server.cut = false
  server.hold = false
  root = await realpath(await mkdtemp(join(tmpdir(), 'ari-clone-')))
  home = join(root, 'home')
  await mkdir(home)
  setUp()
})
afterEach(async () => {
  server.release()
  await clones.dispose()
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

/** The services as `registerRpc` joins them, over folders of this test alone. */
function setUp(
  options: {
    register?: (path: string, name?: string) => Promise<never>
    env?: NodeJS.ProcessEnv
  } = {},
): void {
  projects = new ProjectStore({ dir: root })
  const identities = new RepositoryIdentities()
  const open = (path: string, name?: string) => projects.open(path, name)
  found = new FoundRepositoryList({
    discover: async () => [],
    roots: async () => [
      defaultProjectsFolder(await projects.load(), home),
      join(home, 'Projects'),
      home,
    ],
    known: () => projects.load(),
    open,
    identities,
  })
  clones = new ProjectClones({
    place: () => ({ projects, home, userData: join(root, 'user-data') }),
    existing: async (key) => {
      for (const project of await projects.load()) {
        const identity = await identities.read(project.path)
        if ((identity?.origin ?? identity)?.canonicalKey === key) return project.path
      }
      return found.find(key)
    },
    register: options.register ?? open,
    env: async () => options.env ?? process.env,
  })
}

const sample = () => `${server.origin}/team/sample.git`
const ended = (id: string, owner = 'device') =>
  vi.waitFor(
    () => {
      const clone = clones.get(owner, id)
      expect(clone?.status).not.toBe('running')
      return clone!
    },
    { timeout: 20_000, interval: 50 },
  )
/** The server has the request and keeps the objects back. */
const asked = () => vi.waitFor(() => expect(server.clones).toBeGreaterThan(0), { timeout: 20_000 })

describe('cloning a repository', { timeout: 40_000 }, () => {
  it('puts it in the projects folder under its own name and adds it', async () => {
    expect(clones.start('device', { cloneId: 'clone-0001', url: sample() })).toMatchObject({
      ok: true,
      clone: { cloneId: 'clone-0001', name: 'sample', status: 'running', projectId: null },
    })
    const clone = await ended('clone-0001')
    expect(clone).toMatchObject({ status: 'done', existing: false, error: null })
    const [project] = await projects.load()
    expect(project).toMatchObject({ id: clone.projectId, name: 'sample', open: true })
    expect(project!.path).toBe(join(home, 'Projects', 'sample'))
    expect(await readFile(join(project!.path, 'README.md'), 'utf8')).toContain('Sample')
    expect(await readdir(join(home, 'Projects'))).toEqual(['sample'])
  })

  it('never uses a folder that is already there', async () => {
    const taken = join(home, 'Projects', 'sample')
    await mkdir(taken, { recursive: true })
    await writeFile(join(taken, 'mine.txt'), 'mine')
    clones.start('device', { cloneId: 'clone-0001', url: sample() })
    expect((await ended('clone-0001')).status).toBe('done')
    expect(await readdir(taken)).toEqual(['mine.txt'])
    expect((await projects.load()).map(({ path }) => basename(path))).toEqual(['sample-2'])
  })

  it('clones once for one id, for two requests at the same time, and for a project that is there', async () => {
    server.hold = true
    clones.start('device', { cloneId: 'clone-0001', url: sample() })
    clones.start('device', { cloneId: 'clone-0001', url: sample() })
    // Another device, the same repository written differently.
    clones.start('other', { cloneId: 'clone-0001', url: sample().replace(/\.git$/, '') })
    await asked()
    server.release()
    const [first, second] = [await ended('clone-0001'), await ended('clone-0001', 'other')]
    clones.start('device', { cloneId: 'clone-0002', url: sample() })
    const third = await ended('clone-0002')
    expect(third).toMatchObject({ status: 'done', existing: true })
    expect(new Set([first.projectId, second.projectId, third.projectId]).size).toBe(1)
    expect(server.clones).toBe(1)
    expect(await projects.load()).toHaveLength(1)
  })

  it('tells a device only about its own clones', () => {
    clones.start('device', { cloneId: 'clone-0001', url: sample() })
    expect(clones.get('other', 'clone-0001')).toBeNull()
    expect(clones.cancel('other', 'clone-0001')).toBe(false)
  })

  it('leaves nothing behind when it is cancelled', async () => {
    server.hold = true
    clones.start('device', { cloneId: 'clone-0001', url: sample() })
    await asked()
    expect(clones.cancel('device', 'clone-0001')).toBe(true)
    expect(await ended('clone-0001')).toMatchObject({ status: 'cancelled', projectId: null })
    await clones.dispose()
    expect(await readdir(join(home, 'Projects'))).toEqual([])
    expect(await projects.load()).toEqual([])
  })

  it('goes on for the other request when one of two is cancelled', async () => {
    server.hold = true
    clones.start('device', { cloneId: 'clone-0001', url: sample() })
    clones.start('other', { cloneId: 'clone-0002', url: sample() })
    await asked()
    clones.cancel('device', 'clone-0001')
    server.release()
    expect((await ended('clone-0002', 'other')).status).toBe('done')
    expect(clones.get('device', 'clone-0001')).toMatchObject({
      status: 'cancelled',
      projectId: null,
    })
  })

  it('starts again after a cancelled one, even before that one has stopped', async () => {
    server.hold = true
    clones.start('device', { cloneId: 'clone-0001', url: sample() })
    await asked()
    clones.cancel('device', 'clone-0001')
    server.release()
    clones.start('device', { cloneId: 'clone-0002', url: sample() })
    expect((await ended('clone-0002')).status).toBe('done')
  })

  it.each([
    ['the connection breaks', () => (server.cut = true), 'team/sample.git'],
    ['it is not there', () => undefined, 'team/missing.git'],
    ['it asks for a sign-in', () => undefined, 'private/sample.git'],
  ])('leaves nothing behind when %s', async (_, arrange, path) => {
    arrange()
    clones.start('device', { cloneId: 'clone-0001', url: `${server.origin}/${path}` })
    const clone = await ended('clone-0001')
    expect(clone).toMatchObject({ status: 'failed', projectId: null })
    if (path.startsWith('team/sample')) expect(clone.error?.code).toBe('unreachable')
    else
      expect(clone.error).toMatchObject({
        code: 'no-access',
        message: expect.stringMatching(
          /does not exist, or .* may not read it. Check the address, .* private, sign in to Git there/,
        ),
      })
    // What is said about it holds neither the address nor a folder.
    expect(clone.error!.message).not.toMatch(/http|private\/|Projects/)
    await clones.dispose()
    expect(await readdir(join(home, 'Projects'))).toEqual([])
    expect(await projects.load()).toEqual([])
  })

  it('removes the folder when the project cannot be added', async () => {
    setUp({ register: () => Promise.reject(new Error(`no room at ${home}`)) })
    clones.start('device', { cloneId: 'clone-0001', url: sample() })
    const clone = await ended('clone-0001')
    expect(clone).toMatchObject({ status: 'failed', error: { code: 'failed' } })
    expect(clone.error!.message).not.toContain(home)
    await clones.dispose()
    expect(await readdir(join(home, 'Projects'))).toEqual([])
  })

  it('says so when Git is not installed', async () => {
    setUp({ env: { PATH: join(root, 'nothing'), Path: join(root, 'nothing') } })
    clones.start('device', { cloneId: 'clone-0001', url: sample() })
    expect((await ended('clone-0001')).error?.code).toBe('no-git')
  })

  it('keeps Git to http, https and ssh even when its settings rewrite the address', async () => {
    const config = join(root, 'gitconfig')
    await writeFile(
      config,
      `[url "file://${join(shared, 'served').replaceAll('\\', '/')}/"]\n\tinsteadOf = ${server.origin}/\n`,
    )
    setUp({ env: { ...process.env, GIT_CONFIG_GLOBAL: config } })
    clones.start('device', { cloneId: 'clone-0001', url: sample() })
    expect((await ended('clone-0001')).status).toBe('failed')
  })

  it.each([
    'ext::sh -c touch%20x',
    'file:///srv/sample.git',
    '/srv/sample.git',
    '../sample.git',
    'C:\\sample',
    '--upload-pack=x',
    'git@-oProxyCommand=x:team/sample',
    'https://someone:secret@example.com/team/sample.git',
    'https://token@example.com/team/sample.git',
    'https://example.com/team/sample.git?access_token=secret',
  ])('refuses %s without running Git or repeating it', (url) => {
    const started = clones.start('device', { cloneId: 'clone-0001', url })
    expect(started.ok).toBe(false)
    expect(JSON.stringify(started)).not.toMatch(/secret|token@|srv/)
    expect(clones.get('device', 'clone-0001')).toBeNull()
  })
})

describe('a machine whose home folder is the project', { timeout: 40_000 }, () => {
  it('clones inside it, without taking it for the repository', async () => {
    await projects.open(home, 'Home')
    clones.start('device', { cloneId: 'clone-0001', url: sample() })
    const clone = await ended('clone-0001')
    expect(clone).toMatchObject({ status: 'done', existing: false })
    expect(projects.get(clone.projectId!)?.path).toBe(join(home, 'Projects', 'sample'))
    expect(await projects.load()).toHaveLength(2)
  })

  it('clones beside the repositories directly in the home folder', async () => {
    await projects.open(home, 'Home')
    await git(home, 'init', 'first')
    await projects.open(join(home, 'first'))
    clones.start('device', { cloneId: 'clone-0001', url: sample() })
    const clone = await ended('clone-0001')
    expect(projects.get(clone.projectId!)?.path).toBe(join(home, 'sample'))
  })

  it('adds a copy that is already in the home folder instead of cloning it again', async () => {
    await projects.open(home, 'Home')
    await git(home, 'clone', sample(), 'work-copy')
    server.clones = 0
    clones.start('device', { cloneId: 'clone-0001', url: sample() })
    const clone = await ended('clone-0001')
    expect(clone).toMatchObject({ status: 'done', existing: true, name: 'work-copy' })
    expect(projects.get(clone.projectId!)?.path).toBe(join(home, 'work-copy'))
    expect(server.clones).toBe(0)
  })
})

describe('repositories found on this computer', { timeout: 40_000 }, () => {
  it('lists those that are not projects, by name and token, and adds one', async () => {
    await projects.open(home, 'Home')
    await git(home, 'clone', sample(), 'work-copy')
    await git(home, 'init', 'known')
    await projects.open(join(home, 'known'))
    await mkdir(join(home, 'plain-folder'))
    const listed = await found.list('device')
    expect(listed).toEqual({
      repositories: [
        { token: expect.any(String), name: 'work-copy', branch: 'main', repository: 'team/sample' },
      ],
      truncated: false,
    })
    const { token } = listed.repositories[0]!
    expect(await found.add('other', token)).toBeNull()
    expect(await found.add('device', join(home, 'work-copy'))).toBeNull()
    const added = await found.add('device', token)
    expect(projects.get(added!.projectId)?.path).toBe(join(home, 'work-copy'))
    expect((await found.list('device')).repositories).toEqual([])
  })

  it('does not add a folder from an old list or one that is gone', async () => {
    await git(home, 'init', 'one')
    const [one] = (await found.list('device')).repositories
    const later = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 16 * 60_000)
    expect(await found.add('device', one!.token)).toBeNull()
    later.mockRestore()
    await rm(join(home, 'one'), { recursive: true, force: true, maxRetries: 10 })
    expect(await found.add('device', one!.token)).toBeNull()
  })
})

describe('what another machine could clone', { timeout: 40_000 }, () => {
  it('leaves the sign-in out and tells when something is not pushed', async () => {
    const copy = join(root, 'copy')
    await git(root, 'clone', sample(), 'copy')
    expect(await readCloneSource(copy)).toEqual({ url: sample(), unpushed: false })
    await writeFile(join(copy, 'new.txt'), 'new')
    expect((await readCloneSource(copy)).unpushed).toBe(true)
    await git(copy, 'add', '.')
    await git(copy, 'commit', '-m', 'second')
    expect((await readCloneSource(copy)).unpushed).toBe(true)
    await git(copy, 'remote', 'set-url', 'origin', 'https://me:secret@example.com/team/sample.git')
    expect((await readCloneSource(copy)).url).toBe('https://example.com/team/sample.git')
  })

  it('has nothing to offer without a remote another machine can reach', async () => {
    await git(root, 'init', 'alone')
    expect(await readCloneSource(join(root, 'alone'))).toEqual({ url: null, unpushed: false })
    await git(join(root, 'alone'), 'remote', 'add', 'origin', join(root, 'elsewhere'))
    expect((await readCloneSource(join(root, 'alone'))).url).toBeNull()
  })
})

it.each([
  // The number of missing bytes is no HTTP status.
  [
    'error: RPC failed; curl 18\nerror: 403 bytes of body are still expected\nfatal: early EOF',
    'unreachable',
  ],
  ['error: 4012 bytes of body are still expected\nfatal: early EOF', 'unreachable'],
  ["fatal: unable to access 'x': The requested URL returned error: 403", 'no-access'],
  ['error: RPC failed; HTTP 403 curl 22 The requested URL returned error: 403', 'no-access'],
  [
    'git@x: Permission denied (publickey).\nfatal: Could not read from remote repository.',
    'no-access',
  ],
  ['fatal: unable to access x: Could not resolve host: example.com', 'unreachable'],
  ['ssh: Could not resolve hostname example.com: Name or service not known', 'unreachable'],
])('reads %j as %s', (said, code) => {
  expect(explain({ missing: false, timedOut: false, said }, 'example.com').code).toBe(code)
})

it('tells a host that is not there from a repository that is missing or private', () => {
  const message = (said: string, host: string): string =>
    explain({ missing: false, timedOut: false, said }, host).message
  for (const said of [
    'fatal: unable to access x: Could not resolve host: githib.example',
    'ssh: Could not resolve hostname githib.example: Name or service not known\nfatal: Could not read from remote repository.',
  ]) {
    expect(message(said, 'githib.example')).toMatch(/could not find githib\.example.*address/)
    expect(message(said, 'githib.example')).not.toMatch(/sign in/i)
  }
  // GitHub's two answers for a private repository and for one that does not exist.
  const asked = 'fatal: could not read Username for x: terminal prompts disabled'
  const missing = 'remote: Repository not found.\nfatal: repository x not found'
  expect(message(asked, 'github.com')).toBe(message(missing, 'github.com'))
  expect(message(missing, 'github.com')).toMatch(
    /does not exist.*Check the address.*if it is private, sign in to Git there.*gh auth login/,
  )
})

it.each([
  ['remote: Counting objects:  40% (4/10)', { stage: 'connecting', percent: null }],
  [
    'Receiving objects:  42% (420/1000), 1.20 MiB | 2.00 MiB/s',
    { stage: 'downloading', percent: 42 },
  ],
  ['Resolving deltas: 100% (7/7), done.', { stage: 'unpacking', percent: 100 }],
  ['Updating files:   9% (1/11)', { stage: 'unpacking', percent: 9 }],
  ["Cloning into 'x'...", null],
])('reads Git’s progress from %s', (line, progress) => {
  expect(parseCloneProgress(line)).toEqual(progress)
})
