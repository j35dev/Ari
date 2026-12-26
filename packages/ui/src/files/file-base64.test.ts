import { afterEach, describe, expect, it, vi } from 'vitest'
import { fileToBase64 } from './file-base64'

afterEach(() => vi.unstubAllGlobals())

const bytes = (length: number) => new Uint8Array(length).map((_, index) => (index * 31 + 7) % 256)

describe('reading a file as base64', () => {
  it('gives exactly the bytes, at every padding and past 32 KB', async () => {
    for (const length of [1, 2, 3, 32_767, 32_768, 32_769, 70_000]) {
      const data = bytes(length)
      const file = new File([data], 'shot.png', { type: 'image/png' })
      expect(await fileToBase64(file)).toBe(Buffer.from(data).toString('base64'))
    }
  })

  it('leaves the type out, whatever it is', async () => {
    for (const type of ['', 'image/png', 'application/x-unknown', 'image/x;a="b,c;base64,d"'])
      expect(await fileToBase64(new File(['abc'], 'a', { type }))).toBe('YWJj')
  })

  it('gives an empty string for an empty file, also when the browser leaves out the payload', async () => {
    expect(await fileToBase64(new File([], 'empty.png', { type: 'image/png' }))).toBe('')
    vi.stubGlobal(
      'FileReader',
      class {
        result = 'data:'
        onload?: () => void
        readAsDataURL() {
          queueMicrotask(() => this.onload?.())
        }
      },
    )
    expect(await fileToBase64(new File([], 'empty.png'))).toBe('')
  })

  it('rejects with the reason when the file is gone', async () => {
    const gone = new DOMException('A requested file could not be found.', 'NotFoundError')
    vi.stubGlobal(
      'FileReader',
      class {
        error = gone
        onerror?: () => void
        readAsDataURL() {
          queueMicrotask(() => this.onerror?.())
        }
      },
    )
    await expect(fileToBase64(new File(['abc'], 'a.png'))).rejects.toBe(gone)
  })
})
