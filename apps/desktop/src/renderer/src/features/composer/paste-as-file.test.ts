import { describe, expect, it } from 'vitest'
import {
  PASTE_DRAFT_MAX_CHARS,
  PASTE_FILE_MIN_BYTES,
  createPasteId,
  decidePasteFile,
  pasteFilePath,
  utf8ByteLength,
} from './paste-as-file'

const SMALL = 'hello world'
const ID = 'paste-test-1'

function decide(overrides: Partial<Parameters<typeof decidePasteFile>[0]> = {}) {
  return decidePasteFile({
    pasted: SMALL,
    draft: '',
    selectionStart: 0,
    selectionEnd: 0,
    forceInline: false,
    id: ID,
    ...overrides,
  })
}

describe('decidePasteFile', () => {
  it('counts UTF-8 bytes, not characters, for the byte threshold', () => {
    // 'é' is two UTF-8 bytes.
    const halfBytes = PASTE_FILE_MIN_BYTES / 2
    expect(utf8ByteLength('é'.repeat(halfBytes))).toBe(PASTE_FILE_MIN_BYTES)
    expect(decide({ pasted: 'é'.repeat(halfBytes) }).action).toBe('file')
    expect(decide({ pasted: 'é'.repeat(halfBytes - 1) }).action).toBe('inline')
  })

  it('turns a paste that would push the draft past the character cap into a file', () => {
    // Stay under the byte threshold so this case is the character cap alone.
    const pasted = 'b'.repeat(1000)
    const draft = 'a'.repeat(PASTE_DRAFT_MAX_CHARS - 999)
    expect(utf8ByteLength(pasted)).toBeLessThan(PASTE_FILE_MIN_BYTES)
    expect(decide({ pasted, draft })).toEqual({
      action: 'file',
      path: pasteFilePath(ID),
      content: pasted,
    })
  })

  it('keeps a paste that lands exactly at the cap inline', () => {
    const pasted = 'b'.repeat(1000)
    const draft = 'a'.repeat(PASTE_DRAFT_MAX_CHARS - 1000)
    expect(utf8ByteLength(pasted)).toBeLessThan(PASTE_FILE_MIN_BYTES)
    expect(decide({ pasted, draft })).toEqual({ action: 'inline' })
  })

  it('mints a unique id per paste', () => {
    const seen = new Set(Array.from({ length: 50 }, () => createPasteId()))
    expect(seen.size).toBe(50)
    for (const id of seen) expect(pasteFilePath(id)).toMatch(/^\.ari\/pastes\/.+\.txt$/)
  })
})
