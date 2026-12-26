import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { encodeImages } from '../session/session-client'
import { stageImages } from './stage-images'

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('../../lib/rpc', () => ({ rpc: { invoke, subscribe: vi.fn() } }))

beforeEach(() => {
  invoke.mockReset().mockResolvedValue({ attachments: [] })
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const image = (name: string, length: number, seed: number, type = 'image/png') => {
  const data = new Uint8Array(length).map((_, index) => (index * 31 + seed) % 256)
  return {
    file: new File([data], name, { type }),
    base64: Buffer.from(data).toString('base64'),
  }
}

/** The files as each composer sends them: a chat's own client, then bots and teams. */
const senders = [
  ['a chat', encodeImages],
  [
    'a bot or team chat',
    async (files: File[]) => {
      await stageImages(files)
      return (invoke.mock.calls.at(-1)?.[1] as { files: unknown }).files
    },
  ],
] as const

describe.each(senders)('images sent from %s', (_name, send) => {
  it('arrive byte for byte, in the order they were added', async () => {
    const images = [
      image('big.png', 90_000, 1),
      image('small.jpg', 5, 2, 'image/jpeg'),
      image('mid.webp', 40_000, 3, 'image/webp'),
      image('untyped', 7, 4, ''),
    ]
    expect(await send(images.map(({ file }) => file))).toEqual(
      images.map(({ file, base64 }) => ({
        name: file.name,
        mimeType: file.type,
        dataBase64: base64,
      })),
    )
  })

  it('fail as a whole when one can no longer be read, and nothing is sent', async () => {
    const gone = new DOMException('A requested file could not be found.', 'NotFoundError')
    const read = FileReader.prototype.readAsDataURL
    vi.spyOn(FileReader.prototype, 'readAsDataURL').mockImplementation(function (
      this: FileReader,
      blob,
    ) {
      if ((blob as File).name !== 'gone.png') return read.call(this, blob)
      Object.defineProperty(this, 'error', { value: gone })
      queueMicrotask(() => this.onerror?.(new ProgressEvent('error') as ProgressEvent<FileReader>))
    })
    await expect(send([image('here.png', 10, 1).file, image('gone.png', 10, 2).file])).rejects.toBe(
      gone,
    )
    expect(invoke).not.toHaveBeenCalled()
  })

  it('are encoded by the browser, not by a loop that holds up the window', async () => {
    const text = vi.spyOn(globalThis, 'btoa')
    const pulled = vi.spyOn(Blob.prototype, 'arrayBuffer')
    const read = vi.spyOn(FileReader.prototype, 'readAsDataURL')
    await send([image('one.png', 70_000, 1).file, image('two.png', 70_000, 2).file])
    expect(read).toHaveBeenCalledTimes(2)
    expect(text).not.toHaveBeenCalled()
    expect(pulled).not.toHaveBeenCalled()
  })
})
