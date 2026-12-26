import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { BotKnowledgeStore, safeKnowledgeName } from './knowledge'

const dirs: string[] = []

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'ari-bot-knowledge-'))
  dirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(
    dirs
      .splice(0)
      .map((dir) => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })),
  )
})

describe('BotKnowledgeStore', () => {
  it('sanitizes filenames and blocks path traversal', () => {
    expect(safeKnowledgeName('../secret.md')).toBe('secret.md')
    expect(safeKnowledgeName('  brand:voice?.md  ')).toBe('brand-voice-.md')
    expect(() => safeKnowledgeName('...')).toThrow()
  })

  it('adds notes, copies local files, lists excerpts, and removes files', async () => {
    const root = await tempDir()
    const store = new BotKnowledgeStore(join(root, 'knowledge'))

    expect(await store.list()).toEqual([])

    const afterNote = await store.addNote('brand-voice', 'Keep posts crisp and direct.\nNo hype.')
    expect(afterNote).toHaveLength(1)
    expect(afterNote[0]?.name).toBe('brand-voice.md')
    expect(afterNote[0]?.excerpt).toContain('Keep posts crisp and direct.')

    const external = join(root, 'resume.txt')
    await writeFile(external, 'Staff engineer focused on local-first tools.', 'utf8')
    const afterFile = await store.addFile(external)
    expect(afterFile.map((f) => f.name).sort()).toEqual(['brand-voice.md', 'resume.txt'])

    const afterRemove = await store.remove('brand-voice.md')
    expect(afterRemove.map((f) => f.name)).toEqual(['resume.txt'])
  })
})
