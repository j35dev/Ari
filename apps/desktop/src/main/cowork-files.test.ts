import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CoworkFile } from '@ari/contracts/cowork'
import { CoworkFiles } from './cowork-files'

const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3])
let root: string
let remote: Map<string, Buffer>
const download = vi.fn((_teamId: string, id: string) => {
  const bytes = remote.get(id)
  return bytes ? Promise.resolve(bytes) : Promise.reject(new Error('gone'))
})
const stage = vi.fn((files: { name: string }[]) =>
  Promise.resolve(files.map(({ name }) => ({ id: name, name, mimeType: 'image/png', size: 1 }))),
)

function shared(
  id: string,
  name: string,
  bytes: Buffer,
  image: CoworkFile['image'] = null,
): CoworkFile {
  remote.set(id, bytes)
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  return { id, name, size: bytes.length, sha256, image }
}

function files(): CoworkFiles {
  return new CoworkFiles({
    dir: join(root, 'kept'),
    upload: (_teamId, name, bytes) => Promise.resolve(shared('up', name, bytes)),
    download,
    stage,
  })
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'ari-cowork-files-'))
  remote = new Map()
  vi.clearAllMocks()
})
afterEach(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }))

describe('team files on this machine', () => {
  it('downloads once and refuses a file that is not the one shared', async () => {
    const team = files()
    const brief = shared('a', 'brief.md', Buffer.from('# Brief'))
    const [first, second] = await Promise.all([team.path('t', brief), team.path('t', brief)])
    expect(first).toBe(second)
    expect(await readFile(first, 'utf8')).toBe('# Brief')
    expect(download).toHaveBeenCalledTimes(1)

    const swapped = shared('b', 'plan.md', Buffer.from('safe'))
    remote.set('b', Buffer.from('evil'))
    await expect(team.path('t', swapped)).rejects.toThrow('not the file that was shared')
  })

  it('downloads again when the kept copy was changed', async () => {
    const team = files()
    const brief = shared('a', 'brief.md', Buffer.from('# Brief'))
    await writeFile(await team.path('t', brief), 'changed')
    expect(await readFile(await team.path('t', brief), 'utf8')).toBe('# Brief')
  })

  it('keeps a hostile name inside its own folder', async () => {
    const path = await files().path('t', shared('a', '../../evil.txt', Buffer.from('x')))
    expect(path.startsWith(join(root, 'kept'))).toBe(true)
    expect(path.endsWith('evil.txt')).toBe(true)
    expect(await readdir(root)).toEqual(['kept'])
  })

  it('draws only real pictures', async () => {
    const team = files()
    const picture = shared('a', 'a.png', PNG, 'image/png')
    expect(await team.image('t', picture)).toEqual({
      mimeType: 'image/png',
      dataBase64: PNG.toString('base64'),
    })
    const page = shared('b', 'b.png', Buffer.from('<script>'), 'image/png')
    expect(await team.image('t', page)).toBeNull()
    await team.attachments('t', [page, picture])
    expect(stage).toHaveBeenCalledWith([expect.objectContaining({ name: 'a.png' })])
  })

  it('knows which files came from this window', async () => {
    const team = files()
    const added = await team.add('t', 'C:\\docs\\a.txt', Buffer.from('a'))
    expect(added.name).toBe('a.txt')
    expect(team.mine('t', [added.id])).toEqual([added])
    expect(() => team.mine('t', ['other'])).toThrow('not uploaded from here')
    await expect(team.add('t', 'b.txt', Buffer.alloc(0))).rejects.toThrow('empty')
  })

  it('puts an agent’s files in its folder, out of Git’s sight', async () => {
    const work = join(root, 'work')
    await mkdir(work)
    const team = files()
    const [handed] = await team.hand('t', [shared('a', 'brief.md', Buffer.from('# Brief'))], work)
    expect(handed?.path).toMatch(/^\.ari\/team\/[0-9a-f]{8}\/brief\.md$/)
    expect(await readFile(join(work, handed?.path ?? ''), 'utf8')).toBe('# Brief')
    expect(await readFile(join(work, '.ari/team/.gitignore'), 'utf8')).toBe('*\n')
    const [loose] = await team.hand('t', [shared('b', 'b.md', Buffer.from('b'))], null)
    expect(await readFile(loose?.path ?? '', 'utf8')).toBe('b')
  })

  it('does not follow a link in the repository', async () => {
    const work = join(root, 'work')
    const outside = join(root, 'outside')
    await mkdir(work)
    await mkdir(outside)
    await symlink(outside, join(work, '.ari'), 'junction')
    const brief = shared('a', 'brief.md', Buffer.from('# Brief'))
    await expect(files().hand('t', [brief], work)).rejects.toThrow('is a link')
    expect(await readdir(join(outside, 'team'))).toEqual([])
  })

  it('does not follow a link committed in place of a file slot', async () => {
    const work = join(root, 'work')
    const outside = join(root, 'outside')
    const brief = shared('a', 'brief.md', Buffer.from('# Brief'))
    await mkdir(join(work, '.ari', 'team'), { recursive: true })
    await mkdir(outside)
    await symlink(outside, join(work, '.ari', 'team', brief.sha256.slice(0, 8)), 'junction')
    await expect(files().hand('t', [brief], work)).rejects.toThrow('is a link')
    expect(await readdir(outside)).toEqual([])
  })

  it('drops old downloads', async () => {
    const team = files()
    const old = shared('a', 'old.md', Buffer.from('old'))
    const recent = shared('b', 'new.md', Buffer.from('new'))
    await team.path('t', old)
    await team.path('t', recent)
    await utimes(join(root, 'kept', old.sha256), new Date(0), new Date(0))
    await team.prune()
    expect(await readdir(join(root, 'kept'))).toEqual([recent.sha256])
  })
})
