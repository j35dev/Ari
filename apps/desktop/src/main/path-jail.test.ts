import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { resolveInsideRoots, resolveScopedPath } from './path-jail'

const dirs: string[] = []

async function makeRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'ari-jail-'))
  dirs.push(root)
  return root
}

afterEach(async () => {
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

describe('resolveInsideRoots', () => {
  it('resolves a path inside a registered root', async () => {
    const project = await makeRoot()
    const target = join(project, 'notes.txt')
    await writeFile(target, 'hi', 'utf8')

    await expect(resolveInsideRoots(resolve(target), [project])).resolves.toBe(resolve(target))
  })

  it('rejects paths escaping every registered root', async () => {
    const project = await makeRoot()
    const outside = await makeRoot()

    await expect(resolveInsideRoots(resolve(join(outside, 'evil.txt')), [project])).rejects.toThrow(
      'path escapes registered project folders',
    )
    await expect(
      resolveInsideRoots(resolve(join(project, '..', 'sibling.txt')), [project]),
    ).rejects.toThrow('path escapes registered project folders')
  })

  it('rejects symlinks that resolve outside the jail', async () => {
    if (process.platform === 'win32') return // symlink creation needs privileges
    const project = await makeRoot()
    const outside = await makeRoot()
    const secret = join(outside, 'real.md')
    await writeFile(secret, 'top secret', 'utf8')
    const link = join(project, 'door.md')
    await symlink(secret, link)

    await expect(resolveInsideRoots(resolve(link), [project])).rejects.toThrow(
      'path escapes registered project folders',
    )
  })

  it('refuses dangling symlinks whose target is unknowable', async () => {
    if (process.platform === 'win32') return // symlink creation needs privileges
    const project = await makeRoot()
    const link = join(project, 'ghost.md')
    await symlink(join(project, 'never-existed.md'), link)

    await expect(resolveInsideRoots(resolve(link), [project])).rejects.toThrow(
      'path escapes registered project folders',
    )
  })

  it('allows a genuinely missing file inside the jail via its parent', async () => {
    const project = await makeRoot()

    await expect(
      resolveInsideRoots(resolve(join(project, 'missing.txt')), [project]),
    ).resolves.toBe(resolve(join(project, 'missing.txt')))
  })

  it('refuses writes when no projects are registered', async () => {
    const anywhere = await makeRoot()

    await expect(resolveInsideRoots(resolve(anywhere), [])).rejects.toThrow(
      'no registered project folders',
    )
  })
})

describe('resolveScopedPath', () => {
  it('resolves a relative path inside its scope root', async () => {
    const project = await makeRoot()
    const target = join(project, 'notes.txt')
    await writeFile(target, 'hi', 'utf8')

    await expect(resolveScopedPath(project, 'notes.txt')).resolves.toBe(resolve(target))
    await expect(resolveScopedPath(project, '.')).resolves.toBe(resolve(project))
  })

  it('refuses absolute paths that would discard the scope root', async () => {
    const project = await makeRoot()

    await expect(resolveScopedPath(project, join(project, 'notes.txt'))).rejects.toThrow(
      'workspace-relative',
    )
  })

  it('refuses dot-dot escapes above the scope root', async () => {
    const project = await makeRoot()

    await expect(resolveScopedPath(project, '..')).rejects.toThrow(
      'path escapes registered project folders',
    )
  })

  it('refuses symlinks inside the scope that point outside it', async () => {
    if (process.platform === 'win32') return // symlink creation needs privileges
    const project = await makeRoot()
    const outside = await makeRoot()
    const secret = join(outside, 'real.md')
    await writeFile(secret, 'top secret', 'utf8')
    await symlink(secret, join(project, 'door.md'))

    await expect(resolveScopedPath(project, 'door.md')).rejects.toThrow(
      'path escapes registered project folders',
    )
  })
})
