import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import {
  appendFile,
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Session } from '@ari/contracts/session'
import { knownCommits, offeredCommits, readCodeBundle, writeCodeBundle } from './code-bundle'
import { ManagedWorkspaces } from './managed-workspaces'

const LIMIT = 4 * 1024 * 1024
let dir: string
let here: string
let there: string
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim()
const session = (id: string, patch: Partial<Session> = {}): Session => ({
  id,
  projectId: 'project',
  title: 'Work',
  driverKind: 'claude',
  modelId: null,
  permissionMode: 'ask',
  status: 'idle',
  createdAt: 1,
  updatedAt: 1,
  ...patch,
})
const baseRef = (id: string) => `refs/ari/orchestration/${id}/base`

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'ari-bundle-')))
  here = join(dir, 'here')
  there = join(dir, 'there')
  await mkdir(here)
  git(here, 'init', '-q', '-b', 'main')
  for (const [key, value] of [
    ['core.autocrlf', 'false'],
    ['user.name', 'Test'],
    ['user.email', 'test@example.com'],
  ])
    git(here, 'config', key!, value!)
  await writeFile(join(here, 'file.txt'), 'pushed\n')
  await writeFile(join(here, '.gitignore'), '.env\n')
  git(here, 'add', '.')
  git(here, 'commit', '-qm', 'pushed')
  git(dir, '-c', 'core.autocrlf=false', 'clone', '-q', here, there)
  git(there, 'config', 'core.autocrlf', 'false')
})
afterEach(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }))

/** Sends what `cwd` has now and returns the commit the other side can start from. */
async function send(cwd: string, to: string, id: string, limit = LIMIT): Promise<string> {
  const commit = await new ManagedWorkspaces(join(dir, 'a')).snapshot(cwd, baseRef(id))
  const file = join(dir, `${id}.bundle`)
  const known = await knownCommits(to, await offeredCommits(cwd, commit))
  await writeCodeBundle(cwd, { file, ref: baseRef(id), known, limit })
  await readCodeBundle(to, { file, commit, ref: baseRef(id), limit })
  return commit
}

describe('sending code to another machine', () => {
  it('brings unpushed commits and unsaved files, and never an ignored one', async () => {
    await writeFile(join(here, 'committed.txt'), 'not pushed\n')
    git(here, 'add', '.')
    git(here, 'commit', '-qm', 'not pushed')
    await writeFile(join(here, 'file.txt'), 'edited\n')
    await writeFile(join(here, 'new.txt'), 'untracked\n')
    await writeFile(join(here, '.env'), 'SECRET=1\n')

    const commit = await send(here, there, 'child')
    const workspaces = new ManagedWorkspaces(join(dir, 'worktrees'))
    const workspace = await workspaces.isolate(session('x'), there, 'child', 'Work', commit)
    if (workspace.kind !== 'managed-worktree') throw new Error('not isolated')

    expect(await readFile(join(workspace.path, 'committed.txt'), 'utf8')).toBe('not pushed\n')
    expect(await readFile(join(workspace.path, 'file.txt'), 'utf8')).toBe('edited\n')
    expect(await readFile(join(workspace.path, 'new.txt'), 'utf8')).toBe('untracked\n')
    expect(existsSync(join(workspace.path, '.env'))).toBe(false)
    expect(git(workspace.path, 'log', '-1', '--format=%s')).toBe('not pushed')
    const everything = git(there, 'rev-list', '--objects', '--all')
    expect(everything).not.toContain('.env')
  })

  it('sends only what the other side lacks', async () => {
    await writeFile(join(here, 'big.bin'), randomBytes(600_000))
    git(here, 'add', '.')
    git(here, 'commit', '-qm', 'big')
    git(there, 'fetch', '-q', 'origin')
    await writeFile(join(here, 'small.txt'), 'small\n')
    await send(here, there, 'child')
    expect((await stat(join(dir, 'child.bundle'))).size).toBeLessThan(5000)
  })

  it('stops at the limit with a reason', async () => {
    await writeFile(join(here, 'big.bin'), randomBytes(300_000))
    await expect(send(here, there, 'child', 100_000)).rejects.toMatchObject({
      code: 'code_too_large',
    })
  })
})

describe('taking in a result', () => {
  /** What an agent there made of the code, bundled as its machine sends it. */
  async function result(change: (path: string) => Promise<void>) {
    const base = await send(here, there, 'child')
    const workspaces = new ManagedWorkspaces(join(dir, 'worktrees'))
    const workspace = await workspaces.isolate(session('x'), there, 'child', 'Work', base)
    if (workspace.kind !== 'managed-worktree') throw new Error('not isolated')
    await change(workspace.path)
    const commit = await workspaces.currentSnapshot(session('child', { workspace }))
    const file = join(dir, 'result.bundle')
    const ref = 'refs/ari/orchestration/child/current'
    await writeCodeBundle(there, { file, ref, known: [base], limit: LIMIT })
    return { base, commit, file, ref, workspace }
  }
  const take = (input: { base: string; commit: string; file: string; ref: string }) =>
    readCodeBundle(here, {
      file: input.file,
      commit: input.commit,
      ref: input.ref,
      parent: input.base,
      limit: LIMIT,
    })

  it('goes through the diff and integrate path of a local child', async () => {
    await writeFile(join(here, 'unsaved.txt'), 'mine\n')
    const sent = await result(async (path) => {
      await writeFile(join(path, 'file.txt'), 'changed there\n')
      git(path, '-c', 'user.name=A', '-c', 'user.email=a@b.c', 'commit', '-qam', 'there')
      await writeFile(join(path, 'extra.txt'), 'not committed\n')
    })
    const before = git(here, 'status', '--porcelain')
    await take(sent)
    expect(git(here, 'status', '--porcelain')).toBe(before)
    expect(await readFile(join(here, 'file.txt'), 'utf8')).toBe('pushed\n')

    const workspaces = new ManagedWorkspaces(join(dir, 'a'), undefined, async () => here)
    const child = session('child', {
      machine: { id: 'machine_1', name: 'Sandbox' },
      workspace: { ...sent.workspace, path: join(dir, 'never') },
    })
    const diff = await workspaces.diff(child, false)
    expect(diff.files.map((file) => file.path).sort()).toEqual(['extra.txt', 'file.txt'])
    const done = await workspaces.integrate(session('root'), here, child, diff.currentSnapshotCommit)
    expect(done.status).toBe('integrated')
    expect(await readFile(join(here, 'file.txt'), 'utf8')).toBe('changed there\n')
    expect(await readFile(join(here, 'unsaved.txt'), 'utf8')).toBe('mine\n')

    await workspaces.queueRelease('child', [here])
    await workspaces.release('child')
    expect(git(here, 'for-each-ref', 'refs/ari/orchestration/child')).toBe('')
  })

  it('runs no hook of this repository or of the bundle', async () => {
    const sent = await result((path) => writeFile(join(path, 'file.txt'), 'x\n'))
    const mark = join(dir, 'hook-ran').replaceAll('\\', '/')
    for (const name of ['reference-transaction', 'post-checkout', 'post-merge']) {
      const hook = join(here, '.git', 'hooks', name)
      await writeFile(hook, `#!/bin/sh\necho ran >> "${mark}"\n`)
      await chmod(hook, 0o755)
    }
    await take(sent)
    expect(existsSync(mark)).toBe(false)
  })

  it('refuses a result that builds on something else', async () => {
    const sent = await result((path) => writeFile(join(path, 'file.txt'), 'x\n'))
    const other = git(here, 'rev-parse', 'HEAD')
    await expect(take({ ...sent, base: other })).rejects.toMatchObject({ code: 'code_refused' })
    expect(git(here, 'for-each-ref', 'refs/ari/orchestration/child/current')).toBe('')
  })

  it('refuses a bundle with another commit, a second ref or a filter', async () => {
    const sent = await result((path) => writeFile(join(path, 'file.txt'), 'x\n'))
    await expect(take({ ...sent, commit: 'a'.repeat(40) })).rejects.toMatchObject({
      code: 'code_refused',
    })
    const whole = await readFile(sent.file)
    const at = whole.indexOf('\n\n')
    const head = whole.subarray(0, at).toString('latin1')
    const pack = whole.subarray(at + 2)
    for (const bad of [
      `${head}\n${sent.commit} refs/heads/main`,
      head.replace('# v2 git bundle', '# v3 git bundle\n@object-format=sha1\n@filter=blob:none'),
      '#!/bin/sh\necho hello',
    ]) {
      await writeFile(sent.file, Buffer.concat([Buffer.from(`${bad}\n\n`, 'latin1'), pack]))
      await expect(take(sent)).rejects.toMatchObject({ code: 'code_refused' })
    }
  })

  it('refuses a few folders that stand for more files than Git could walk', async () => {
    const base = git(there, 'rev-parse', 'HEAD')
    const pack = async (levels: number) => {
      const blob = git(there, 'rev-parse', 'HEAD:file.txt')
      const tree = (entry: string) =>
        execFileSync('git', ['mktree'], {
          cwd: there,
          input: Array.from({ length: 10 }, (_, n) => `${entry}\t${n}\n`).join(''),
          encoding: 'utf8',
          windowsHide: true,
        }).trim()
      let folder = tree(`100644 blob ${blob}`)
      for (let n = 0; n < levels; n++) folder = tree(`040000 tree ${folder}`)
      const commit = git(there, '-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit-tree', folder, '-p', base, '-m', 'x')
      git(there, 'update-ref', baseRef('bomb'), commit)
      const file = join(dir, `bomb-${levels}.bundle`)
      const size = await writeCodeBundle(there, { file, ref: baseRef('bomb'), known: [base], limit: LIMIT })
      expect(size).toBeLessThan(5000)
      return { file, commit, ref: baseRef('child'), limit: LIMIT, parent: base }
    }
    await expect(readCodeBundle(here, await pack(9))).rejects.toMatchObject({
      code: 'code_refused',
      message: 'The Git bundle holds too many files.',
    })
    expect(git(here, 'for-each-ref', 'refs/ari')).toBe('')
    await readCodeBundle(here, await pack(2))
  })

  it('refuses a damaged pack', async () => {
    const sent = await result((path) => writeFile(join(path, 'file.txt'), 'x\n'))
    const whole = await readFile(sent.file)
    whole[whole.length - 30]! ^= 0xff
    await writeFile(sent.file, whole)
    await expect(take(sent)).rejects.toMatchObject({ code: 'code_refused' })
  })

  it.each([
    ['a .git folder', ['040000 tree', '.git']],
    ['a disguised .git folder', ['040000 tree', '.GIT']],
    ['a path that climbs out', ['040000 tree', '..']],
  ])('refuses a tree with %s', async (_name, [kind, name]) => {
    const base = await send(here, there, 'child')
    const hook = execFileSync('git', ['hash-object', '-w', '--stdin'], {
      cwd: there,
      input: '#!/bin/sh\n',
      encoding: 'utf8',
    }).trim()
    const inner = execFileSync('git', ['mktree'], {
      cwd: there,
      input: `100755 blob ${hook}\tpost-checkout\n`,
      encoding: 'utf8',
    }).trim()
    // Git's own commands refuse to write such a tree, so its bytes are made here.
    const entry = Buffer.concat([
      Buffer.from(`${kind!.split(' ')[0]!.replace(/^0/, '')} ${name}\0`),
      Buffer.from(inner, 'hex'),
    ])
    const tree = execFileSync(
      'git',
      ['hash-object', '-t', 'tree', '-w', '--literally', '--stdin'],
      { cwd: there, input: entry, encoding: 'utf8' },
    ).trim()
    const commit = git(
      there,
      '-c',
      'user.name=A',
      '-c',
      'user.email=a@b.c',
      'commit-tree',
      tree,
      '-p',
      base,
      '-m',
      'x',
    )
    const ref = 'refs/ari/orchestration/child/current'
    git(there, 'update-ref', ref, commit)
    const file = join(dir, 'hostile.bundle')
    await writeCodeBundle(there, { file, ref, known: [base], limit: LIMIT })
    await expect(take({ base, commit, file, ref })).rejects.toMatchObject({ code: 'code_refused' })
    expect(git(here, 'for-each-ref', ref)).toBe('')
  })

  it('refuses a file over the limit before Git sees it', async () => {
    const sent = await result((path) => writeFile(join(path, 'file.txt'), 'x\n'))
    await appendFile(sent.file, Buffer.alloc(LIMIT))
    await expect(take(sent)).rejects.toMatchObject({ code: 'code_refused' })
  })
})
