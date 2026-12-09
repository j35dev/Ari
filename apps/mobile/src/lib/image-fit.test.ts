// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fitImage, jpegName, scaledSize, toBase64 } from './image-fit'

afterEach(() => vi.unstubAllGlobals())

describe('fitting a picture for the desktop', () => {
  it('scales the longest edge down and never enlarges', () => {
    expect(scaledSize(4032, 3024, 1600)).toEqual({ width: 1600, height: 1200 })
    expect(scaledSize(3024, 4032, 1600)).toEqual({ width: 1200, height: 1600 })
    expect(scaledSize(800, 600, 1600)).toEqual({ width: 800, height: 600 })
  })

  it('renames a redrawn picture to what its bytes now are', () => {
    expect(jpegName('IMG_0042.HEIC')).toBe('IMG_0042.jpg')
    expect(jpegName('screenshot.final.png')).toBe('screenshot.final.jpg')
    expect(jpegName('.png')).toBe('photo.jpg')
  })

  it('sends a picture that already fits untouched', async () => {
    const file = new File([new Uint8Array([1, 2, 3])], 'shot.png', { type: 'image/png' })
    const bitmap = vi.fn()
    vi.stubGlobal('createImageBitmap', bitmap)
    expect(await fitImage(file)).toEqual({
      name: 'shot.png',
      mimeType: 'image/png',
      bytes: new Uint8Array([1, 2, 3]),
    })
    expect(bitmap).not.toHaveBeenCalled()
  })

  it('redraws a phone photo smaller until it fits the limit', async () => {
    const close = vi.fn()
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => ({ width: 4032, height: 3024, close })),
    )
    const drawn: number[] = []
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      fillRect: vi.fn(),
      drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D)
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (
      this: HTMLCanvasElement,
      done,
    ) {
      drawn.push(this.width)
      // Only the 1280-wide drawing is small enough.
      done(new Blob([new Uint8Array(this.width <= 1280 ? 400 : 5000)], { type: 'image/jpeg' }))
    })
    const photo = new File([new Uint8Array(9000)], 'IMG_1.HEIC', { type: 'image/heic' })
    const fitted = await fitImage(photo, 1000)
    expect(fitted).toMatchObject({ name: 'IMG_1.jpg', mimeType: 'image/jpeg' })
    expect(fitted.bytes.length).toBe(400)
    expect(drawn.at(-1)).toBe(1280)
    expect(close).toHaveBeenCalledOnce()
  })

  it('says so when the phone cannot read the picture', async () => {
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async () => {
        throw new Error('decode')
      }),
    )
    const photo = new File([new Uint8Array(9000)], 'raw.dng', { type: 'image/x-adobe-dng' })
    await expect(fitImage(photo, 1000)).rejects.toThrow(/could not read that image/)
  })

  it('encodes bytes as base64 across chunk boundaries', () => {
    const bytes = new Uint8Array(70_000).map((_, index) => index % 251)
    expect(atob(toBase64(bytes)).length).toBe(70_000)
    expect(toBase64(new Uint8Array([104, 105]))).toBe('aGk=')
  })
})
