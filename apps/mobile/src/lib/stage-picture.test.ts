// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { stagePicture } from './stage-picture'

afterEach(() => vi.restoreAllMocks())

const data = new Uint8Array(70_000).map((_, index) => index % 251)
const picture = () => new File([data], 'shot.png', { type: 'image/png' })

describe('putting a picture on the computer', () => {
  it('sends exactly its bytes, encoded by the browser and not by a loop', async () => {
    const text = vi.spyOn(globalThis, 'btoa')
    const pulled = vi.spyOn(Blob.prototype, 'arrayBuffer')
    const staged = [{ id: 'att_1', name: 'shot.png', mimeType: 'image/png', size: data.length }]
    const send = vi.fn(async () => ({ result: { attachments: staged } }))
    expect(await stagePicture({ send }, 'sess_1', picture())).toEqual(staged)
    expect(send).toHaveBeenCalledExactlyOnceWith({
      op: 'attachments.stage',
      sessionId: 'sess_1',
      files: [
        {
          name: 'shot.png',
          mimeType: 'image/png',
          dataBase64: Buffer.from(data).toString('base64'),
        },
      ],
    })
    expect(text).not.toHaveBeenCalled()
    expect(pulled).not.toHaveBeenCalled()
  })

  it('rejects and sends nothing when the picture can no longer be read', async () => {
    const gone = new DOMException('A requested file could not be found.', 'NotFoundError')
    vi.spyOn(FileReader.prototype, 'readAsDataURL').mockImplementation(function (this: FileReader) {
      Object.defineProperty(this, 'error', { value: gone })
      queueMicrotask(() => this.onerror?.(new ProgressEvent('error') as ProgressEvent<FileReader>))
    })
    const send = vi.fn(async () => null)
    await expect(stagePicture({ send }, 'sess_1', picture())).rejects.toBe(gone)
    expect(send).not.toHaveBeenCalled()
  })
})
