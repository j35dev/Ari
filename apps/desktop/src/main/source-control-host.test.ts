// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RepositoryGit } from '@ari/engine/git'
import { initialReadModel } from '@ari/engine/projection'
import type { StreamFrame } from '@ari/contracts/rpc'
import { SourceControlHost } from './source-control-host'
import { RpcRegistry } from './rpc-registry'
import { HostingApi } from './hosting-api'
import { HostingService } from './hosting-service'
import { SourceControlConnections } from './source-control-connections'
import { aesGcmSecretBox } from './secret-box'

let root: string
let hosts: SourceControlHost[]
const run = (...args: string[]): string =>
  execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim()
beforeEach(async () => {
  hosts = []
  root = await mkdtemp(join(tmpdir(), 'ari-scm-host-'))
  run('init', '-q')
  run('config', 'core.autocrlf', 'false')
  await writeFile(join(root, 'a.txt'), 'before\n')
  run('add', '.')
  run(
    '-c',
    'user.name=test',
    '-c',
    'user.email=test@ari.dev',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-qm',
    'first',
  )
})
afterEach(async () => {
  for (const host of hosts) host.close()
  try {
    const list = execFileSync('git', ['worktree', 'list', '--porcelain'], {
      cwd: root,
      encoding: 'utf8',
    })
    for (const line of list.split('\n')) {
      if (!line.startsWith('worktree ')) continue
      const path = line.slice('worktree '.length).trim()
      if (resolve(path).toLowerCase() === resolve(root).toLowerCase()) continue
      execFileSync('git', ['worktree', 'remove', '--force', path], { cwd: root })
    }
  } catch {
    // The fixture repository is already gone.
  }
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})
function fixture(options: Partial<ConstructorParameters<typeof SourceControlHost>[1]> = {}) {
  const frames: StreamFrame[] = []
  const registry = new RpcRegistry({ send: (frame) => frames.push(frame) })
  const host = new SourceControlHost(registry, {
    root: async (scope) => {
      if (scope.projectId === 'unknown') throw new Error('unknown project')
      return root
    },
    session: async () => initialReadModel(),
    ...options,
  })
  host.register()
  hosts.push(host)
  return { registry, host, frames }
}

describe('scoped source-control RPC', { timeout: 30_000 }, () => {
  it('loads GitHub requests from the scoped repository using the existing CLI login', async () => {
    run('remote', 'add', 'origin', 'https://github.com/acme/demo.git')
    const connections = new SourceControlConnections(
      join(root, '.git', 'connections.json'),
      aesGcmSecretBox(randomBytes(32)),
    )
    const hostCommand = vi.fn(async () => ({
      stdout: JSON.stringify([
        {
          number: 4,
          title: 'Fix the bug',
          state: 'open',
          head: { ref: 'feature', sha: 'a'.repeat(40) },
          base: { ref: 'main' },
          user: { login: 'sam' },
          updated_at: '2026-11-06T00:00:00Z',
        },
      ]),
    }))
    const hosting = new HostingService(new HostingApi(connections, hostCommand))
    const { registry } = fixture({ hosting })
    expect(await registry.invoke('scm.summary', { projectId: 'p' })).toMatchObject({
      ok: true,
      value: { canCreateRequest: true },
    })
    expect(await registry.invoke('scm.requests', { projectId: 'p' })).toMatchObject({
      ok: true,
      value: {
        repository: { provider: 'github', name: 'acme/demo' },
        requests: [{ number: 4, title: 'Fix the bug' }],
      },
    })
    expect(hostCommand).toHaveBeenCalledWith(
      'gh',
      expect.arrayContaining([
        '--hostname',
        'github.com',
        'repos/acme/demo/pulls?state=open&per_page=30&limit=30',
      ]),
      expect.any(String),
      expect.any(AbortSignal),
      undefined,
    )
  })

  it('registers all operations, validates paths/scopes and reports unavailable workspaces explicitly', async () => {
    const { registry } = fixture()
    for (const method of [
      'scm.summary',
      'scm.requests',
      'scm.checkout',
      'scm.status',
      'scm.review',
      'scm.diff',
      'scm.cancel',
    ] as const)
      expect(registry.hasHandler(method)).toBe(true)
    await expect(registry.invoke('scm.status', { projectId: 'p', sessionId: 's' })).rejects.toThrow(
      'invalid params',
    )
    await expect(
      registry.invoke('scm.diff', {
        projectId: 'p',
        snapshotId: 'a'.repeat(64),
        path: '../secret',
      }),
    ).rejects.toThrow('invalid params')
    expect(await registry.invoke('scm.status', { projectId: 'unknown' })).toMatchObject({
      ok: false,
      error: { code: 'unavailable' },
    })
    expect(await registry.invoke('scm.status', { projectId: 'p' })).toMatchObject({
      ok: true,
      value: { commits: [{ subject: 'first' }] },
    })
    expect(await registry.invoke('scm.summary', { projectId: 'p' })).toMatchObject({
      ok: true,
      value: { changedFiles: 0 },
    })
    expect(await registry.invoke('scm.requests', { projectId: 'p' })).toMatchObject({
      ok: true,
      value: { repository: null, requests: [] },
    })
    expect(await registry.invoke('scm.checkout', { projectId: 'p', number: 1 })).toMatchObject({
      ok: false,
      error: { code: 'unavailable' },
    })
    run('remote', 'add', 'origin', 'https://github.com/acme/demo.git')
    const hostCommand = vi.fn(async () => ({
      stdout: JSON.stringify([
        {
          number: 4,
          title: 'Fix the bug',
          body: '',
          url: 'https://github.com/acme/demo/pull/4',
          state: 'OPEN',
          updatedAt: '2026-10-01T00:00:00Z',
          headRefOid: 'a'.repeat(40),
        },
      ]),
    }))
    const connected = fixture({ hostCommand })
    expect(await connected.registry.invoke('scm.requests', { projectId: 'p' })).toMatchObject({
      ok: true,
      value: { repository: { provider: 'github', name: 'acme/demo' }, requests: [{ number: 4 }] },
    })
    expect(hostCommand).toHaveBeenCalledWith(
      'gh',
      expect.any(Array),
      await realpath(root),
      expect.any(AbortSignal),
    )
    await writeFile(join(root, 'dirty.txt'), 'pending\n')
    expect(await registry.invoke('scm.summary', { projectId: 'p' })).toMatchObject({
      ok: true,
      value: { changedFiles: 1 },
    })
    expect(
      await registry.invoke('scm.review', {
        projectId: 'p',
        comparison: { kind: 'turn', turnId: 'missing' },
      }),
    ).toMatchObject({ ok: false, error: { code: 'unavailable' } })
  })

  it('keeps commit review and bounded file loading while retiring turn endpoints', async () => {
    const before = run('rev-parse', 'HEAD')
    run('update-ref', 'refs/ari-baselines/sess', before)
    await writeFile(join(root, 'a.txt'), 'after\n')
    run('add', '.')
    run(
      '-c',
      'user.name=test',
      '-c',
      'user.email=test@ari.dev',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '-qm',
      'after',
    )
    const end = run('rev-parse', 'HEAD')
    const model = {
      ...initialReadModel(),
      sessionBaselineRef: 'refs/ari-baselines/sess',
      checkpoints: [{ turnId: 't', gitRef: before, endRef: end }],
    }
    const { registry } = fixture({ session: async () => model })
    expect(
      await registry.invoke('scm.review', {
        sessionId: 's',
        comparison: { kind: 'turn', turnId: 't' },
      }),
    ).toMatchObject({ ok: false, error: { code: 'unavailable' } })
    const result = (await registry.invoke('scm.review', {
      sessionId: 's',
      comparison: { kind: 'commit', ref: end },
    })) as { ok: true; value: { id: string; live: boolean } }
    expect(result.ok && result.value.live).toBe(false)
    const diff = (await registry.invoke('scm.diff', {
      sessionId: 's',
      snapshotId: result.value.id,
      path: 'a.txt',
    })) as { ok: boolean; value: string }
    expect(diff.ok).toBe(true)
    expect(diff.value).toContain('+after')
    expect(
      await registry.invoke('scm.review', { sessionId: 's', comparison: { kind: 'session' } }),
    ).toMatchObject({ ok: false, error: { code: 'unavailable' } })
    model.session = {
      id: 's',
      projectId: 'p',
      title: 'Managed session',
      driverKind: 'claude',
      modelId: null,
      permissionMode: 'ask',
      status: 'idle',
      createdAt: 1,
      updatedAt: 1,
      workspace: {
        kind: 'managed-worktree',
        path: root,
        branch: 'feature',
        baseRef: before,
        baseCommit: before,
      },
    }
    expect(
      await registry.invoke('scm.review', { sessionId: 's', comparison: { kind: 'session' } }),
    ).toMatchObject({ ok: true })
  })

  it('cancels reads during scope resolution without leaving a pending request', async () => {
    let release!: (value: string) => void
    const pending = new Promise<string>((resolve) => {
      release = resolve
    })
    const { registry } = fixture({ root: () => pending })
    const result = registry.invoke('scm.status', { projectId: 'p', requestId: 'request' })
    expect(await registry.invoke('scm.cancel', { requestId: 'request' })).toEqual({
      cancelled: true,
    })
    release(root)
    expect(await result).toMatchObject({ ok: false, error: { code: 'unavailable' } })
    expect(await registry.invoke('scm.cancel', { requestId: 'request' })).toEqual({
      cancelled: false,
    })
  })

  describe('summaries asked for together', () => {
    const ask = (registry: RpcRegistry, params: object = {}) =>
      registry.invoke('scm.summary', { projectId: 'p', ...params })
    const until = (condition: () => boolean) =>
      vi.waitFor(() => expect(condition()).toBe(true), { interval: 5 })
    /** Counts Git processes; with `held`, they wait for `release` or for their own cancellation. */
    function git(held = false) {
      const original = RepositoryGit.prototype.run
      const signals: AbortSignal[] = []
      let release = (): void => undefined
      const gate = held ? new Promise<void>((resolve) => (release = resolve)) : null
      vi.spyOn(RepositoryGit.prototype, 'run').mockImplementation(async function (
        this: RepositoryGit,
        args,
        options = {},
      ) {
        const signal = options.signal!
        signals.push(signal)
        if (gate)
          await Promise.race([gate, new Promise((r) => signal.addEventListener('abort', r))])
        return original.call(this, args, options)
      })
      return { signals, release: () => release() }
    }
    afterEach(() => {
      vi.restoreAllMocks()
    })

    it('starts one set of Git processes for every caller on a folder', async () => {
      const { registry } = fixture()
      const { signals } = git()
      await ask(registry)
      const one = signals.length
      signals.length = 0
      const replies = await Promise.all(Array.from({ length: 13 }, () => ask(registry)))
      expect(signals).toHaveLength(one)
      for (const reply of replies) expect(reply).toMatchObject({ ok: true, value: { ahead: 0 } })
      await ask(registry)
      expect(signals).toHaveLength(one * 2)
    })

    it('never answers with a read that began before a known change', async () => {
      const { registry, host } = fixture()
      const { signals, release } = git(true)
      const before = ask(registry)
      await until(() => signals.length > 0)
      const one = signals.length
      host.endSharing()
      const after = ask(registry)
      await until(() => signals.length === one * 2)
      await writeFile(join(root, 'new.txt'), 'new\n')
      release()
      expect(await before).toMatchObject({ ok: true })
      expect(await after).toMatchObject({ ok: true, value: { changedFiles: 1 } })
    })

    it('does not hand a slow read to someone who asks a second later', async () => {
      const { registry } = fixture()
      const { signals, release } = git(true)
      const early = ask(registry)
      await until(() => signals.length > 0)
      const one = signals.length
      const now = performance.now()
      vi.spyOn(performance, 'now').mockReturnValue(now + 1_000)
      const late = ask(registry)
      await until(() => signals.length === one * 2)
      release()
      for (const reply of await Promise.all([early, late]))
        expect(reply).toMatchObject({ ok: true })
    })

    it('cancels one caller without the others, and stops Git with the last one', async () => {
      const { registry } = fixture()
      const { signals, release } = git(true)
      const cancelled = { ok: false, error: { code: 'unavailable', message: 'Request cancelled.' } }
      const [a, b] = [ask(registry, { requestId: 'a' }), ask(registry, { requestId: 'b' })]
      await until(() => signals.length > 0)
      const one = signals.length
      await registry.invoke('scm.cancel', { requestId: 'a' })
      expect(await a).toEqual(cancelled)
      expect(signals.some((signal) => signal.aborted)).toBe(false)
      await registry.invoke('scm.cancel', { requestId: 'b' })
      expect(await b).toEqual(cancelled)
      expect(signals.every((signal) => signal.aborted)).toBe(true)
      const next = ask(registry)
      await until(() => signals.length === one * 2)
      release()
      expect(await next).toMatchObject({ ok: true })
    })
  })

  it('checks a request out beside the current checkout', async () => {
    await writeFile(join(root, 'a.txt'), 'request\n')
    run('add', '.')
    run(
      '-c',
      'user.name=test',
      '-c',
      'user.email=test@ari.dev',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '-qm',
      'request',
    )
    const request = run('rev-parse', 'HEAD')
    run('reset', '--hard', 'HEAD~1')
    const head = run('rev-parse', 'HEAD')
    const branch = run('rev-parse', '--abbrev-ref', 'HEAD')
    await writeFile(join(root, 'dirty.txt'), 'pending\n')
    run('remote', 'add', 'origin', 'https://github.com/acme/demo.git')
    const requestRoot = await mkdtemp(join(tmpdir(), 'ari-request-root-'))
    const fetchHead = vi.fn(async (_remote: string, _remoteRef: string, localRef: string) => {
      run('update-ref', localRef, request)
      return { ok: true as const, value: request }
    })
    const { registry } = fixture({ requestRoot, fetchRequestHead: fetchHead })
    try {
      const result = (await registry.invoke('scm.checkout', { projectId: 'p', number: 4 })) as {
        ok: true
        value: { path: string }
      }
      expect(result).toMatchObject({
        ok: true,
        value: { created: true, number: 4, commit: request, branch: 'ari/request/github/4' },
      })
      expect(await readFile(join(result.value.path, 'a.txt'), 'utf8')).toBe('request\n')
      expect(run('rev-parse', 'HEAD')).toBe(head)
      expect(run('rev-parse', '--abbrev-ref', 'HEAD')).toBe(branch)
      expect(await readFile(join(root, 'dirty.txt'), 'utf8')).toBe('pending\n')
      expect(fetchHead).toHaveBeenCalledWith(
        'origin',
        'refs/pull/4/head',
        'refs/ari/requests/github/4',
        expect.any(AbortSignal),
      )
    } finally {
      await rm(requestRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    }
  })
})
