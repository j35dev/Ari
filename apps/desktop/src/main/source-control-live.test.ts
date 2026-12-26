// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initialReadModel } from '@ari/engine/projection'
import type { StreamFrame } from '@ari/contracts/rpc'
import { SourceControlHost } from './source-control-host'
import { SourceControlLive } from './source-control-live'
import { RpcRegistry } from './rpc-registry'

let root: string
const closers: (() => void)[] = []
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'ari-scm-live-'))
  execFileSync('git', ['init', '-q'], { cwd: root })
  await writeFile(join(root, 'a.txt'), 'new\n')
})
afterEach(async () => {
  for (const close of closers.splice(0)) close()
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})
function fixture(
  deps: ConstructorParameters<typeof SourceControlLive>[2],
  rootOf: ConstructorParameters<typeof SourceControlHost>[1]['root'] = async () => root,
) {
  const frames: StreamFrame[] = []
  const registry = new RpcRegistry({ send: (frame) => frames.push(frame) })
  const host = new SourceControlHost(registry, {
    root: rootOf,
    session: async () => initialReadModel(),
  })
  const live = new SourceControlLive(registry, host, deps)
  host.register()
  live.register()
  closers.push(() => {
    live.close()
    host.close()
  })
  return { registry, live, host, frames }
}

describe('live source-control leases', { timeout: 30_000 }, () => {
  it('serializes shared common-directory mutations across instances and refuses live writers', async () => {
    let active = 0
    let peak = 0
    const busy = async (): Promise<boolean> => {
      active++
      peak = Math.max(peak, active)
      await new Promise((resolve) => setTimeout(resolve, 50))
      active--
      return true
    }
    const a = fixture({ busy })
    const b = fixture({ busy })
    const snapshots = (await Promise.all(
      [a, b].map(({ registry }) =>
        registry.invoke('scm.review', { projectId: 'p', comparison: { kind: 'working-tree' } }),
      ),
    )) as { value: { id: string } }[]
    const results = await Promise.all(
      [a, b].map(({ registry }, index) =>
        registry.invoke('scm.mutate', {
          projectId: 'p',
          action: { kind: 'stage', paths: ['a.txt'], snapshotId: snapshots[index]!.value.id },
        }),
      ),
    )
    expect(peak).toBe(1)
    for (const result of results)
      expect(result).toMatchObject({ ok: false, error: { code: 'busy' } })
    const c = fixture({ busy: async () => false })
    const snapshot = (await c.registry.invoke('scm.review', {
      projectId: 'p',
      comparison: { kind: 'working-tree' },
    })) as { value: { id: string } }
    expect(
      await c.registry.invoke('scm.mutate', {
        projectId: 'p',
        action: { kind: 'stage', paths: ['a.txt'], snapshotId: snapshot.value.id },
      }),
    ).toMatchObject({ ok: true })
  })

  it('shares one watcher and releases startup that completes after unsubscribe', async () => {
    const close = vi.fn(async () => undefined)
    let release!: () => void
    const pending = new Promise<void>((resolve) => {
      release = resolve
    })
    let notify!: (error?: string) => void
    const watch = vi.fn(async (_root: string, onChange: typeof notify) => {
      notify = onChange
      await pending
      return { ok: true as const, value: close }
    })
    const { registry, live, frames } = fixture({ watch, busy: async () => false })
    for (const id of ['a', 'b']) {
      registry.subscribe({ id, name: 'scm.changed', params: { projectId: 'p' } })
      live.watch(id, { projectId: 'p' })
    }
    await vi.waitFor(() => expect(watch).toHaveBeenCalledTimes(1))
    notify('live error')
    expect(frames.map((frame) => frame.id).sort()).toEqual(['a', 'b'])
    expect(frames[0]?.payload).toMatchObject({ error: 'live error', revision: 1 })
    for (const id of ['a', 'b']) {
      live.unwatch(id)
      registry.unsubscribe(id)
    }
    release()
    await vi.waitFor(() => expect(close).toHaveBeenCalledTimes(1))
  })

  it('does not start abandoned scopes and surfaces failed watcher startup', async () => {
    const watch = vi.fn(async () => ({
      ok: false as const,
      error: { code: 'unavailable' as const, message: 'cannot watch' },
    }))
    const { registry, live, frames } = fixture({ watch, busy: async () => false })
    registry.subscribe({ id: 'a', name: 'scm.changed', params: { projectId: 'p' } })
    live.watch('a', { projectId: 'p' })
    live.unwatch('a')
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(watch).not.toHaveBeenCalled()
    live.watch('a', { projectId: 'p' })
    await vi.waitFor(() => expect(frames[0]?.payload).toMatchObject({ error: 'cannot watch' }))
  })

  it('tells only readers of the changed repository, by any path to it', async () => {
    const other = await mkdtemp(join(tmpdir(), 'ari-scm-other-'))
    const git = (cwd: string, ...args: string[]) =>
      execFileSync('git', args, { cwd, stdio: 'pipe' })
    try {
      git(other, 'init', '-q')
      const nested = join(root, 'nested')
      const worktree = join(other, 'linked')
      await mkdir(join(root, 'sub'))
      await mkdir(nested)
      git(nested, 'init', '-q')
      git(root, 'add', 'a.txt')
      const identity = [
        '-c',
        'user.name=t',
        '-c',
        'user.email=t@ari.dev',
        '-c',
        'commit.gpgsign=false',
      ]
      git(root, ...identity, 'commit', '-qm', 'first')
      git(root, 'worktree', 'add', '-q', worktree)
      const roots: Record<string, string> = {
        main: root,
        // The same folder as Windows may spell it.
        ...(process.platform === 'win32'
          ? { spelled: root.toUpperCase().replaceAll('\\', '/') + '/' }
          : {}),
        sub: join(root, 'sub'),
        nested,
        worktree,
        other,
        gone: join(root, 'gone'),
      }
      const watch = vi.fn(async () => ({ ok: true as const, value: async () => undefined }))
      const { registry, live, host, frames } = fixture(
        { watch, busy: async () => false },
        async ({ sessionId }) => roots[sessionId!]!,
      )
      const here = Object.keys(roots).filter((id) => !['other', 'gone', 'worktree'].includes(id))
      for (const id of [...here, 'worktree', 'other']) {
        registry.subscribe({ id, name: 'scm.changed', params: { sessionId: id } })
        live.watch(id, { sessionId: id })
      }
      // The two spellings are one folder, so they share its watcher.
      await vi.waitFor(() => expect(watch).toHaveBeenCalledTimes(5))
      const told = async (sessionId: string): Promise<string[]> => {
        frames.length = 0
        await live.turnEnded({ sessionId })
        return frames.map((frame) => frame.id).sort()
      }
      const repository = [...here, 'worktree'].sort()
      // The linked worktree happens to lie inside `other`, whose status lists it.
      expect(await told('main')).toEqual(repository)
      expect(await told('worktree')).toEqual(
        [...here, 'other', 'worktree'].filter((id) => id !== 'nested').sort(),
      )
      expect(await told('sub')).toEqual(repository.filter((id) => id !== 'nested'))
      expect(await told('nested')).toEqual(here.filter((id) => id !== 'sub').sort())
      expect(await told('other')).toEqual(['other', 'worktree'])
      if (roots['spelled']) expect(await told('spelled')).toEqual(repository)
      // A deleted folder cannot say whom it concerns.
      expect(await told('gone')).toEqual([...repository, 'other'].sort())
      const ended = vi.spyOn(host, 'endSharing')
      void live.turnEnded({ sessionId: 'main' })
      expect(ended).toHaveBeenCalledOnce()
    } finally {
      await rm(other, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    }
  })

  it('stops sharing reads once a mutation or the watcher reports a change', async () => {
    let notify!: () => void
    const watch = vi.fn(async (_root: string, onChange: () => void) => {
      notify = onChange
      return { ok: true as const, value: async () => undefined }
    })
    const { registry, live, host, frames } = fixture({ watch, busy: async () => false })
    registry.subscribe({ id: 'a', name: 'scm.changed', params: { projectId: 'p' } })
    live.watch('a', { projectId: 'p' })
    await vi.waitFor(() => expect(watch).toHaveBeenCalled())
    const order: string[] = []
    vi.spyOn(host, 'endSharing').mockImplementation(() => void order.push(`end ${frames.length}`))
    notify()
    const snapshot = (await registry.invoke('scm.review', {
      projectId: 'p',
      comparison: { kind: 'working-tree' },
    })) as { value: { id: string } }
    await registry.invoke('scm.mutate', {
      projectId: 'p',
      action: { kind: 'stage', paths: ['a.txt'], snapshotId: snapshot.value.id },
    })
    // Each time before the reader hears of it, so its next read is a new one.
    expect(order).toEqual(['end 0', 'end 1'])
    expect(frames).toHaveLength(2)
  })

  it('awaits pending Git watcher cleanup when a session workspace is released', async () => {
    let finish!: () => void
    const pending = new Promise<void>((resolve) => {
      finish = resolve
    })
    const close = vi.fn(async () => undefined)
    const watch = vi.fn(async () => {
      await pending
      return { ok: true as const, value: close }
    })
    const { live } = fixture({ watch, busy: async () => false })
    live.watch('child-watch', { sessionId: 'child' })
    await vi.waitFor(() => expect(watch).toHaveBeenCalledOnce())
    const dropped = live.dropSession('child', [root])
    expect(close).not.toHaveBeenCalled()
    finish()
    await dropped
    expect(close).toHaveBeenCalledOnce()
    const abandoned = vi.fn(async () => ({ ok: true as const, value: close }))
    const other = fixture({ watch: abandoned, busy: async () => false })
    other.live.watch('pending-scope', { sessionId: 'child' })
    await other.live.dropSession('child', [root])
    expect(abandoned).not.toHaveBeenCalled()
  })
})
