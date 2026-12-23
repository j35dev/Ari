import { describe, expect, it, vi } from 'vitest'
import { fetchSharedFile, LargerThanAsked } from './shared-file'

const STEP = 4
/** A computer that hands a file over in pieces of four bytes. */
function computer(versions: Uint8Array[]) {
  let reads = 0
  const query = vi.fn(async (_op: string, params: Record<string, unknown> = {}) => {
    const version = Math.min(versions.length - 1, Math.floor(reads++ / 2))
    const bytes = versions[version]!
    const offset = Number(params['offset'])
    const end = Math.min(bytes.length, offset + STEP)
    return {
      file: {
        name: 'notes.txt',
        mimeType: 'text/html',
        size: bytes.length,
        modifiedAt: version,
        offset,
        dataBase64: btoa(String.fromCharCode(...bytes.subarray(offset, end))),
        nextOffset: end < bytes.length ? end : null,
      },
      error: null,
    }
  })
  return { query: query as never, calls: query }
}
const joined = (pieces: Uint8Array[]): string =>
  pieces.map((piece) => String.fromCharCode(...piece)).join('')
const bytes = (text: string): Uint8Array => Uint8Array.from(text, (char) => char.charCodeAt(0))
const request = { sessionId: 's', path: 'notes.txt' }

describe('a file read in pieces', () => {
  it('puts them back in order and says how far it is', async () => {
    const seen: number[] = []
    const source = computer([bytes('one two three four')])
    const file = await fetchSharedFile(source, request, { onProgress: (part) => seen.push(part) })
    expect(joined(file.bytes)).toBe('one two three four')
    expect(seen.at(-1)).toBe(1)
    expect(seen).toEqual(seen.toSorted((a, b) => a - b))
  })

  it('starts again when the file was rewritten between two pieces', async () => {
    const source = computer([bytes('aaaaaaa'), bytes('bbbbbbb')])
    // The first two reads are of one version, everything after of the next.
    let first = true
    const query = async (op: string, params?: Record<string, unknown>): Promise<unknown> => {
      const answer = (await source.calls(op, params)) as { file: { modifiedAt: number } }
      if (first && params?.['offset'] === STEP) {
        first = false
        return { ...answer, file: { ...answer.file, modifiedAt: 99 } }
      }
      return answer
    }
    const file = await fetchSharedFile({ query: query as never }, request)
    expect(joined(file.bytes)).toBe('bbbbbbb')
  })

  it('stops after one piece when nobody asked for a file this large', async () => {
    const source = computer([bytes('a long enough file')])
    await expect(fetchSharedFile(source, request, { upTo: 8 })).rejects.toBeInstanceOf(
      LargerThanAsked,
    )
    expect(source.calls).toHaveBeenCalledTimes(1)
  })

  it('passes on what the computer said, and says so when it said nothing', async () => {
    const refused = { query: async () => ({ file: null, error: 'It is gone.' }) } as never
    await expect(fetchSharedFile(refused, request)).rejects.toThrow('It is gone.')
    const hidden = { query: async () => null } as never
    await expect(fetchSharedFile(hidden, request)).rejects.toThrow(
      'This phone cannot open files from this chat.',
    )
  })
})
