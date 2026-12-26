import { statSync } from 'node:fs'
import type * as Fs from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { chmod, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { basename, delimiter, join, relative, sep } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DriverKind } from '@ari/contracts/common'
import { detectDriver, detectionRound, findBinaries, wellKnownDirs } from './detector'
import { useTempDirs } from './testing/temp-dirs'
import type { DetectEnvironment } from './types'

/** Every look at the disk, and folders that refuse to be listed. */
const disk = vi.hoisted(() => ({
  listed: [] as string[],
  checked: [] as string[],
  blocking: 0,
  unlistable: new Set<string>(),
}))

vi.mock('node:fs', async (original) => {
  const fs = await original<typeof Fs>()
  return {
    ...fs,
    statSync: ((...args: Parameters<typeof fs.statSync>) => {
      disk.blocking += 1
      return fs.statSync(...args)
    }) as typeof fs.statSync,
  }
})

vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof FsPromises>()
  return {
    ...fs,
    readdir: async (path: string) => {
      disk.listed.push(path)
      if (disk.unlistable.has(join(path, '.').replace(/(?<=.)[\\/]+$/, '')))
        throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' })
      return fs.readdir(path)
    },
    stat: async (path: string) => {
      disk.checked.push(path)
      return fs.stat(path)
    },
  }
})

const tempDir = useTempDirs()

beforeEach(() => {
  disk.listed = []
  disk.checked = []
  disk.blocking = 0
  disk.unlistable.clear()
})

const windows = (cli: string) => [`${cli}.exe`, `${cli}.cmd`, `${cli}.ps1`]
const NAMES: Partial<Record<DriverKind, { win32: string[]; posix: string[] }>> = {
  claude: { win32: windows('claude'), posix: ['claude', 'claude.cmd', 'claude.exe', 'claude.ps1'] },
  codex: { win32: windows('codex'), posix: ['codex', 'codex.cmd', 'codex.exe', 'codex.ps1'] },
  opencode: {
    win32: windows('opencode'),
    posix: ['opencode', 'opencode.cmd', 'opencode.exe', 'opencode.ps1'],
  },
  qoder: {
    win32: ['qodercli.exe', 'qodercli.cmd', 'qoder.cmd', 'qodercli.ps1', 'qoder.ps1'],
    posix: [
      ...['qodercli', 'qodercli.exe', 'qodercli.cmd', 'qodercli.ps1'],
      ...['qoder', 'qoder.cmd', 'qoder.ps1'],
    ],
  },
  muse: { win32: windows('muse'), posix: ['muse', 'muse.cmd', 'muse.exe', 'muse.ps1'] },
  antigravity: { win32: windows('agy'), posix: ['agy', 'agy.exe', 'agy.cmd', 'agy.ps1'] },
}
const KINDS = Object.keys(NAMES) as DriverKind[]

/**
 * The search as it was before folders were listed: every name in every folder
 * asked for by itself. Slow, and by definition right.
 */
function askForEveryName(kind: DriverKind, env: DetectEnvironment): string[] {
  const win = env.platform === 'win32'
  const names = NAMES[kind]![win ? 'win32' : 'posix']
  const isFile = (path: string) => {
    try {
      return statSync(path, { throwIfNoEntry: false })?.isFile() ?? false
    } catch {
      return false
    }
  }
  const search = (dirs: string[], wanted: string[], keyOf: (dir: string) => string) => {
    const seen = new Set<string>()
    return dirs.flatMap((dir) => {
      if (seen.has(keyOf(dir))) return []
      seen.add(keyOf(dir))
      return wanted.map((name) => join(dir, name)).find(isFile) ?? []
    })
  }
  const fold = (text: string) => (win ? text.toLowerCase() : text)
  const path = env.pathEnv.split(delimiter).filter((dir) => dir.length > 0)
  const { homeDir, localAppData = '', appData = '' } = env
  const extra: Partial<Record<DriverKind, string[]>> = {
    qoder: [['bin', 'qodercli'], ['bin'], ['entry']].map((at) => join(homeDir, '.qoder', ...at)),
    muse: win ? [join(localAppData, 'Programs', 'muse')] : [],
    antigravity: win ? [join(localAppData, 'agy', 'bin')] : [],
  }
  const found = search([...path, ...(extra[kind] ?? []), ...wellKnownDirs(env)], names, (dir) =>
    fold(dir.replace(/(?<=.)[\\/]+$/, '')),
  )
  if (kind === 'opencode') {
    const prefixes = win
      ? [join(appData, 'npm')]
      : ['/usr/local', '/opt/homebrew', join(homeDir, '.npm-global')]
    const packages = prefixes.flatMap((prefix) => {
      const modules = win ? join(prefix, 'node_modules') : join(prefix, 'lib', 'node_modules')
      return [
        win ? prefix : join(prefix, 'bin'),
        join(modules, '@opencode', 'cli', 'bin'),
        join(modules, '@opencode-ai', 'cli', 'bin'),
      ]
    })
    const v2 = search([...path, ...packages], win ? windows('opencode2') : ['opencode2'], fold)
    return [...v2, ...found.filter((hit) => !v2.map(fold).includes(fold(hit)))]
  }
  const dispatcher = (hit: string) => Number(!/^qodercli(?:\.|$)/i.test(basename(hit)))
  return kind === 'qoder' ? found.sort((a, b) => dispatcher(a) - dispatcher(b)) : found
}

/** A small repeatable random source, so a failing seed can be run again. */
function randomFrom(seed: number) {
  let state = seed
  const next = () => {
    state = (state + 0x6d2b79f5) | 0
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32
  }
  const chance = (odds: number) => next() < odds
  const pick = <T>(from: readonly T[]): T => from[Math.floor(next() * from.length)]!
  return { chance, pick }
}

const POOL = [
  ...new Set([...Object.values(NAMES).flatMap(({ posix }) => posix), 'opencode2']),
  ...windows('opencode2'),
  'qoder.exe',
  'node.exe',
  'README',
]

/** Fills folders with CLIs, look-alikes and links, in whatever case. */
async function randomTree(root: string, { chance, pick }: ReturnType<typeof randomFrom>) {
  const home = join(root, 'home')
  const local = join(root, 'local')
  const roaming = join(root, 'roaming')
  const onPath = ['a', 'b', 'c', 'd e', 'locked'].map((name) => join(root, name))
  const installs = [
    join(home, '.local', 'bin'),
    join(home, '.qoder', 'bin'),
    join(home, '.qoder', 'entry'),
    join(home, '.opencode', 'bin'),
    join(home, '.npm-global', 'bin'),
    join(local, 'Programs'),
    join(local, 'Programs', 'muse'),
    join(local, 'agy', 'bin'),
    join(roaming, 'npm'),
    join(roaming, 'npm', 'node_modules', '@opencode', 'cli', 'bin'),
  ].filter(() => chance(0.4))
  for (const dir of [...onPath, ...installs]) {
    await mkdir(dir, { recursive: true })
    // By name, not by looking: a link to nowhere is taken but does not exist.
    const taken = new Set<string>()
    for (let i = 0; i < 5; i++) {
      const name = chance(0.2) ? pick(POOL).toUpperCase() : pick(POOL)
      const at = join(dir, name)
      if (taken.has(name.toLowerCase())) continue
      taken.add(name.toLowerCase())
      if (chance(0.2)) await mkdir(at)
      // A junction needs no rights on Windows; elsewhere this is a plain link.
      else if (chance(0.15))
        await symlink(chance(0.5) ? join(root, 'gone') : join(root, 'a'), at, 'junction')
      else if (process.platform !== 'win32' && chance(0.3)) await symlink(join(root, 'file'), at)
      else await writeFile(at, '')
    }
  }
  await writeFile(join(root, 'file'), '')
  const linked = join(root, 'linked')
  await symlink(join(root, 'b'), linked, 'junction')
  return { home, local, roaming, dirs: [...onPath, ...installs, linked] }
}

describe('looking for CLIs by listing folders', () => {
  it('finds exactly what asking for every name does, over random folders and PATHs', async () => {
    let hits = 0
    for (let seed = 1; seed <= 12; seed++) {
      const random = randomFrom(seed)
      const root = await tempDir('ari-lookup-')
      const { home, local, roaming, dirs } = await randomTree(root, random)
      disk.unlistable = new Set([join(root, 'locked')])
      const odd = [
        join(root, 'gone'),
        join(root, 'file'),
        `"${join(root, 'a')}"`,
        `'${join(root, 'b')}'`,
        `${join(root, 'a')} `,
        relative(process.cwd(), join(root, 'c')),
        '.',
        '~',
        '',
      ]
      for (let round = 0; round < 12; round++) {
        const entries = Array.from({ length: 8 }, () => {
          if (random.chance(0.25)) return random.pick(odd)
          const dir = random.pick(dirs)
          if (random.chance(0.15)) return `${dir}${sep}`
          return random.chance(0.15) ? dir.toUpperCase() : dir
        })
        const env: DetectEnvironment = {
          platform: random.pick(['win32', 'linux', 'darwin']),
          pathEnv: entries.join(delimiter),
          homeDir: home,
          localAppData: local,
          appData: roaming,
        }
        const shared = detectionRound(env)
        const found = await Promise.all(KINDS.map((kind) => findBinaries(kind, shared)))
        const expected = KINDS.map((kind) => askForEveryName(kind, env))
        expect(found, `seed ${seed}, ${env.platform}, PATH ${env.pathEnv}`).toEqual(expected)
        hits += expected.flat().length
      }
    }
    // Guards the test itself: empty answers on both sides would agree too.
    expect(hits).toBeGreaterThan(500)
  }, 60_000)

  it('sees a CLI installed or removed between two rounds', async () => {
    const root = await tempDir('ari-lookup-')
    const cli = join(root, 'grok')
    const env: DetectEnvironment = { platform: 'linux', pathEnv: root, homeDir: join(root, 'home') }
    const look = () => findBinaries('grok', detectionRound(env))
    expect(await look()).not.toContain(cli)
    await writeFile(cli, '')
    expect(await look()).toContain(cli)
    await rm(cli)
    expect(await look()).not.toContain(cli)
  })

  it.skipIf(process.platform === 'win32')(
    'finds a CLI in a folder that may be entered but not listed',
    async () => {
      const root = await tempDir('ari-lookup-')
      const cli = join(root, 'closed', 'grok')
      await mkdir(join(root, 'closed'))
      await writeFile(cli, '')
      const pathEnv = join(root, 'closed')
      await chmod(pathEnv, 0o311)
      try {
        expect(
          await findBinaries('grok', { platform: 'linux', pathEnv, homeDir: join(root, 'home') }),
        ).toContain(cli)
      } finally {
        // The cleanup has to list the folder to empty it.
        await chmod(pathEnv, 0o755)
      }
    },
  )
})

describe('the disk work of one detection round', () => {
  it('reads each folder once for all providers and asks only about names it saw', async () => {
    const root = await tempDir('ari-lookup-')
    const folders = Array.from({ length: 30 }, (_, i) => join(root, `bin${i}`))
    for (const dir of folders) await mkdir(dir)
    const installed = [
      join(folders[3]!, 'claude.exe'),
      join(folders[7]!, 'codex.cmd'),
      join(folders[7]!, 'codex.exe'),
      join(folders[29]!, 'opencode2.cmd'),
    ]
    for (const path of installed) await writeFile(path, '')
    const kinds: DriverKind[] = [...KINDS, 'grok', 'pi', 'hermes']
    const env: DetectEnvironment = {
      platform: 'win32',
      pathEnv: folders.join(delimiter),
      homeDir: join(root, 'home'),
      localAppData: join(root, 'local'),
      appData: join(root, 'roaming'),
      vars: {},
    }
    const round = detectionRound(env)
    const rows = await Promise.all(
      kinds.map((kind) => detectDriver(kind, round, { readVersion: false })),
    )
    expect(rows.filter((row) => row.installed).map((row) => row.kind)).toEqual([
      'claude',
      'codex',
      'opencode',
    ])
    // 30 on PATH, 11 usual install folders, 5 of single providers, 2 of npm packages.
    expect(new Set(disk.listed).size).toBe(disk.listed.length)
    expect(disk.listed.length).toBeLessThanOrEqual(48)
    // `codex.exe` settles its folder, so the `.cmd` beside it is never asked about.
    expect(disk.checked.sort()).toEqual([installed[0], installed[2], installed[3]].sort())
    // A blocking look at a lost network drive freezes every window.
    expect(disk.blocking).toBe(0)
  })
})
