import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Journal } from './journal'

interface TestEvent {
  seq: number
  kind: string
}

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ari-journal-'))
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

describe('Journal', () => {
  it('appends and reads back entries in order', async () => {
    const journal = new Journal<TestEvent>({ dir, name: 'j' })
    await journal.open()
    await journal.append({ seq: 0, kind: 'a' })
    await journal.append({ seq: 1, kind: 'b' })
    await journal.close()

    const reopened = new Journal<TestEvent>({ dir, name: 'j' })
    await reopened.open()
    const entries = await reopened.readAll()
    expect(entries).toHaveLength(2)
    expect(entries[0]).toMatchObject({ kind: 'value', line: 1, value: { seq: 0, kind: 'a' } })
    expect(entries[1]).toMatchObject({ kind: 'value', line: 2, value: { seq: 1, kind: 'b' } })
    await reopened.close()
  })

  it('reports a torn tail as an error entry without losing earlier data', async () => {
    const segment = join(dir, 'j.0000.jsonl')
    await writeFile(segment, '{"seq":0,"kind":"ok"}\n{"seq":1,"kin')
    const journal = new Journal<TestEvent>({ dir, name: 'j' })
    await journal.open()
    const entries = await journal.readAll()
    expect(entries[0]?.kind).toBe('value')
    expect(entries[1]?.kind).toBe('error')
    await journal.close()
  })

  describe('readByChunk', () => {
    it('flushes the last chunk of a segment even when short, then yields the loop', async () => {
      await writeFile(join(dir, 'j.0000.jsonl'), '{"seq":0,"kind":"one"}\n{"seq":1,"kind":"two"}\n')
      await writeFile(join(dir, 'j.0001.jsonl'), '{"seq":2,"kind":"three"}\n\n')
      const journal = new Journal<TestEvent>({ dir, name: 'j' })
      await journal.open()
      const chunks: TestEvent[][] = []
      for await (const chunk of journal.readByChunk(Number.MAX_SAFE_INTEGER)) {
        chunks.push(chunk.flatMap((e) => (e.kind === 'value' ? [e.value] : [])))
      }
      await journal.close()
      // A segment flushes its remainder when it ends, never carrying lines
      // into the next segment; blank lines read as nothing.
      expect(chunks).toEqual([
        [{ seq: 0, kind: 'one' }, { seq: 1, kind: 'two' }],
        [{ seq: 2, kind: 'three' }],
      ])
    })
  })
})
