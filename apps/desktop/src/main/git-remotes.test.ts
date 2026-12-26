// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseGitRemotes, readLocalRemotes, withGitTurn, type GitRemote } from './git-remotes'
import { useTempDirs } from './testing/temp-dirs'

const temp = useTempDirs()
afterEach(() => vi.unstubAllEnvs())

const CONFIG =
  '[core]\n\trepositoryformatversion = 0\n\tbare = false\n[remote "origin"]\n\turl = git@github.com:Acme/App.git\n'

/** A repository as git leaves it on disk, without starting git. */
async function repository(path: string, config = CONFIG): Promise<string> {
  await mkdir(join(path, '.git/objects'), { recursive: true })
  await mkdir(join(path, '.git/refs'), { recursive: true })
  await writeFile(join(path, '.git/HEAD'), 'ref: refs/heads/main\n')
  await writeFile(join(path, '.git/config'), config)
  return path
}

/** Repeatable config files: mostly what git writes, with something odd now and then. */
function configFiles(count: number): string[] {
  let state = 7
  const below = (limit: number): number => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff
    return Math.floor((state / 0x80000000) * limit)
  }
  const pick = (choices: readonly string[]): string => choices[below(choices.length)]!
  const usual = [
    '[remote "origin"]',
    '[remote "origin"]',
    '[REMOTE \t"Up.stream-1"]  ',
    '[remote "with space]#"]',
    '\turl = https://github.com/Acme/App.git',
    '\turl=git@github.com:Acme/App.git \t',
    '  URL =\tssh://git@host:22/team/ünï',
    '\turl =',
    '\tfetch = +refs/heads/*:refs/remotes/origin/*',
    '[branch "main"]',
    '\tremote = origin # note',
    '\tmerge = refs/heads/main ; note',
    '# comment \\',
    '; "comment',
    '\t ',
    '[remote]',
  ]
  const odd = [
    '\turl = https://host/a#b',
    '\turl = "https://host/a b"',
    '\turl = C:\\\\src\\\\app',
    '\turl = https://host/a b',
    '\turl',
    '\tnote = first \\',
    '\tnote = "open',
    '[remote "a\\"b"]',
    '[remote ""]',
    '[remote.origin]',
    '[remote "x"] url = https://host/x/y',
    '[broken',
    '\tnot_a_key = 1',
    '\turl = a\rb',
  ]
  return Array.from({ length: count }, () => {
    const lines = Array.from({ length: 2 + below(12) }, () =>
      below(30) === 0 ? pick(odd) : pick(usual),
    )
    const eol = below(3) === 0 ? '\r\n' : '\n'
    return `${below(8) === 0 ? '\uFEFF' : ''}${['[core]', ...lines].join(eol)}${below(4) === 0 ? '' : eol}`
  })
}

describe('remotes in a config file', () => {
  it('are what git lists, for every file the reader answers for', async () => {
    const files = configFiles(400)
    const dir = temp('ari-remotes-')
    const answered = files.flatMap((text) => {
      const found = parseGitRemotes(text)
      return found ? [{ text, remotes: found.remotes }] : []
    })
    // Neither side of the comparison may be empty.
    expect(answered.length).toBeGreaterThan(100)
    expect(answered.length).toBeLessThan(files.length)
    expect(answered.filter(({ remotes }) => remotes.length > 0).length).toBeGreaterThan(50)

    // One git process reads them all: a file it refuses fails the listing.
    await Promise.all(answered.map(({ text }, at) => writeFile(join(dir, `c${at}`), text)))
    await writeFile(
      join(dir, 'all'),
      answered.map((_, at) => `[include]\n\tpath = c${at}\n`).join(''),
    )
    const records = execFileSync(
      'git',
      [
        ...['config', '--file', join(dir, 'all'), '--includes', '--null', '--show-origin'],
        ...['--get-regexp', '^remote\\..*\\.url$'],
      ],
      { windowsHide: true },
    )
      .toString('utf8')
      .split('\0')
    const git: GitRemote[][] = answered.map(() => [])
    for (let at = 0; at + 1 < records.length; at += 2) {
      const [, name, url] = /^remote\.(.+)\.url\n(.*)$/s.exec(records[at + 1]!)!
      git[Number(/c(\d+)$/.exec(records[at]!)![1])]!.push({ name: name!, url: url! })
    }
    answered.forEach(({ text, remotes }, at) => expect(remotes, text).toEqual(git[at]))
  })

  it.each([
    ['a quoted URL', '[remote "o"]\nurl = "https://host/a/b"'],
    ['an escape', '[remote "o"]\nurl = C:\\\\src'],
    ['a comment behind a URL', '[remote "o"]\nurl = https://host/a/b # main'],
    ['a line that continues', '[alias]\na = b \\\n[remote "o"]\nurl = https://host/a/b'],
    ['the old section spelling', '[remote.o]\nurl = https://host/a/b'],
    ['worktree configuration', '[extensions]\nworktreeConfig = true'],
    ['a newer repository format', '[core]\nrepositoryformatversion = 2'],
    ['a work tree elsewhere', '[core]\nworktree = ../other'],
    ['a setting git would refuse', '[core]\nbare = perhaps'],
    ['a damaged line', '[remote "o"]\nurl = https://host/a/b\n[oops'],
    ['a NUL byte', '[remote "o"]\nurl = https://host/a/b\0'],
  ])('leaves %s to git', (_, text) => {
    expect(parseGitRemotes(text)).toBeNull()
  })

  it('says when a file includes others', () => {
    expect(parseGitRemotes(`${CONFIG}[include]\n\tpath = more`)?.includes).toBe(true)
    expect(parseGitRemotes(`${CONFIG}[includeIf "gitdir:~/work/"]\n\tpath = more`)?.includes).toBe(
      true,
    )
    expect(parseGitRemotes(CONFIG)?.includes).toBe(false)
  })
})

describe('remotes of a folder', () => {
  it('come from its own repository, without git', async () => {
    const path = await repository(temp('ari-remotes-'))
    expect(await readLocalRemotes(path)).toEqual({
      remotes: [{ name: 'origin', url: 'git@github.com:Acme/App.git' }],
      includes: false,
    })
    await rm(join(path, '.git/config'))
    expect(await readLocalRemotes(path)).toEqual({ remotes: [], includes: false })
  })

  it('are none for a plain folder and for one that is gone', async () => {
    const path = temp('ari-remotes-')
    const none = { remotes: [], includes: false }
    expect(await readLocalRemotes(path)).toEqual(none)
    expect(await readLocalRemotes(join(path, 'gone'))).toEqual(none)
  })

  it.each<[string, (path: string) => Promise<string | void>]>([
    [
      'a linked worktree or submodule',
      async (path) => {
        await rm(join(path, '.git'), { recursive: true })
        await writeFile(join(path, '.git'), 'gitdir: ../other/.git/worktrees/app\n')
      },
    ],
    ['a shared git folder', (path) => writeFile(join(path, '.git/commondir'), '../other\n')],
    [
      'a folder inside a repository',
      async (path) => {
        await mkdir(join(path, 'packages/app'), { recursive: true })
        return join(path, 'packages/app')
      },
    ],
    ['a bare repository', async (path) => join(path, '.git')],
    ['a repository without HEAD', (path) => rm(join(path, '.git/HEAD'))],
    ['a damaged HEAD', (path) => writeFile(join(path, '.git/HEAD'), 'main\n')],
    ['a repository without objects', (path) => rm(join(path, '.git/objects'), { recursive: true })],
    [
      'a config that cannot be read',
      async (path) => {
        await rm(join(path, '.git/config'))
        await mkdir(join(path, '.git/config'))
      },
    ],
    ['a redirected git', async () => void vi.stubEnv('GIT_DIR', '/elsewhere/.git')],
  ])('are left to git for %s', async (_, change) => {
    const path = await repository(temp('ari-remotes-'))
    expect(await readLocalRemotes((await change(path)) ?? path)).toBeNull()
  })
})

it('runs a few git reads at a time and goes on after one that fails', async () => {
  let running = 0
  let most = 0
  const reads = Array.from({ length: 20 }, (_, at) =>
    withGitTurn(async () => {
      most = Math.max(most, ++running)
      await new Promise((resume) => setTimeout(resume, 1))
      running--
      if (at % 5 === 0) throw new Error('git failed')
      return at
    }),
  )
  const done = await Promise.allSettled(reads)
  expect(done.filter(({ status }) => status === 'fulfilled')).toHaveLength(16)
  expect(most).toBe(4)
})
