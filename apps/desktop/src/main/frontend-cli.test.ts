// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

type Call = (method: string, params: Record<string, unknown>, timeoutMs: number) => unknown
const { runFrontend, USAGE } = createRequire(import.meta.url)(
  '../../resources/cli/frontend.cjs',
) as {
  USAGE: string
  runFrontend(argv: string[], call: Call): Promise<{ text?: string; result?: unknown }>
}

let dir = ''
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ari-frontend-cli-'))
})
afterAll(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }))

function app() {
  return vi.fn((method: string) => ({
    ok: true,
    result:
      method === 'frontend.guide'
        ? {
            guide: 'the guide',
            workshop: {
              ariVersion: '1.0.0',
              repository: 'file:///nowhere',
              refs: ['x'],
              sources: join(dir, 'sources'),
              tools: join(dir, 'tools'),
            },
            frontends: [{ id: 'taken' }],
          }
        : { method },
  }))
}

it('explains itself, and hands over the guide as text', async () => {
  expect(await runFrontend([], app())).toEqual({ text: USAGE })
  expect(await runFrontend(['guide'], app())).toEqual({ text: 'the guide' })
})

it('sends each request to the app, giving the user time to answer the first one', async () => {
  const call = app()
  await runFrontend(['use', 'focus', '--from', 'dist', '--name', 'Focus', '--key', 'k'], call)
  expect(call).toHaveBeenLastCalledWith(
    'frontend.use',
    { id: 'focus', name: 'Focus', directory: resolve('dist'), idempotencyKey: 'k' },
    600_000,
  )
  await runFrontend(['screenshot', '--size', '640x480', '--json'], call)
  expect(call).toHaveBeenLastCalledWith(
    'theme.screenshot',
    { size: { width: 640, height: 480 } },
    expect.any(Number),
  )
  await runFrontend(['restore', '--key', 'k'], call)
  expect(call).toHaveBeenLastCalledWith(
    'frontend.restore',
    { idempotencyKey: 'k' },
    expect.any(Number),
  )
})

it.each([
  [['nope'], /ari frontend guide/],
  [['build'], /needs one id/],
  [['list', 'focus'], /takes no id/],
  [['build', '../escape'], /short lowercase id/],
  [['build', 'focus', '--force'], /Unknown option/],
  [['use', 'focus', '--from'], /Missing value/],
  [['screenshot', '--size', 'small'], /640x480/],
  [['build', 'focus'], /create focus first/],
  [['create', 'taken'], /already a frontend called taken/],
])('refuses %j', async (argv, problem) => {
  await expect(runFrontend(argv, app())).rejects.toThrow(problem)
})

it('never overwrites a source folder that is already there', async () => {
  await mkdir(join(dir, 'sources', 'mine'), { recursive: true })
  await expect(runFrontend(['create', 'mine'], app())).rejects.toThrow(
    'already has a source folder',
  )
})

it('passes on what the app answered when it refuses', async () => {
  const call = () => ({ ok: false, error: { code: 'invalid_request', message: 'not allowed' } })
  await expect(runFrontend(['use', 'focus'], call)).rejects.toMatchObject({
    message: 'not allowed',
    code: 'invalid_request',
  })
})

it('moves edits onto a new version, stopping where both changed the same lines', async () => {
  const root = join(dir, 'update')
  const upstream = join(root, 'ari')
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
  const release = async (version: string, window: string) => {
    await mkdir(join(upstream, 'apps/desktop'), { recursive: true })
    await writeFile(join(upstream, 'apps/desktop/package.json'), JSON.stringify({ version }))
    await writeFile(join(upstream, 'window.txt'), window)
    git(upstream, 'add', '-A')
    git(upstream, 'commit', '-q', '--no-gpg-sign', '-m', version)
    return git(upstream, 'rev-parse', 'HEAD')
  }
  // Stands in for the package manager, which would need the network.
  const pnpm = join(root, 'tools/pnpm-10.29.3/package/bin')
  await mkdir(pnpm, { recursive: true })
  await writeFile(join(pnpm, 'pnpm.cjs'), '')
  await mkdir(upstream, { recursive: true })
  git(upstream, 'init', '-q')
  git(upstream, 'config', 'core.autocrlf', 'false')

  let refs = [await release('1.0.0', 'one\n')]
  const call: Call = () => ({
    ok: true,
    result: {
      guide: '',
      workshop: {
        ariVersion: '1.0.0',
        repository: pathToFileURL(upstream).href,
        refs,
        sources: join(root, 'sources'),
        tools: join(root, 'tools'),
      },
      frontends: [],
    },
  })
  await runFrontend(['create', 'mine'], call)
  const window = join(root, 'sources/mine/window.txt')
  await writeFile(window, 'mine\n')

  refs = ['refs/tags/v0.0.0', await release('1.1.0', 'two\n')]
  expect(await runFrontend(['update', 'mine'], call)).toMatchObject({
    result: { conflicts: [window] },
  })
  await expect(runFrontend(['build', 'mine'], call)).rejects.toThrow('update is unfinished')

  await writeFile(window, 'mine on two\n')
  expect(await runFrontend(['update', 'mine', '--continue'], call)).toMatchObject({
    result: { ariVersion: '1.1.0' },
  })
  expect(await readFile(window, 'utf8')).toBe('mine on two\n')
  expect(await runFrontend(['update', 'mine'], call)).toMatchObject({
    result: { next: 'Already on the installed version.' },
  })
}, 30_000)
