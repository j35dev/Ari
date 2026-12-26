import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SessionClient } from '../session/session-client'
import { ImageLightbox } from './ImageLightbox'
import {
  closeImageViewer,
  openImageViewer,
  showImageAt,
  type GalleryItem,
} from './media-viewer-store'

const ORIGINAL_UA = navigator.userAgent

function stubUserAgent(value: string): void {
  Object.defineProperty(navigator, 'userAgent', { configurable: true, value })
}

function openImage(): void {
  openImageViewer([
    {
      key: 'url:shot',
      name: 'shot.png',
      source: { kind: 'url', url: 'data:image/png;base64,aGk=' },
    },
  ])
}

function header(): Element | null {
  return document.querySelector('[data-ari-part="image-viewer-header"]')
}

afterEach(() => {
  closeImageViewer()
  cleanup()
  stubUserAgent(ORIGINAL_UA)
  Reflect.deleteProperty(window, 'ari')
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('ImageLightbox window controls', () => {
  it('keeps the viewer actions clear of the native caption buttons on Windows', async () => {
    stubUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36')
    const invoke = vi.fn().mockResolvedValue({ overflow: 30 })
    Object.defineProperty(window, 'ari', {
      configurable: true,
      value: { invoke, subscribe: vi.fn() },
    })
    openImage()
    render(<ImageLightbox />)
    // 138px of caption buttons plus the 30px a maximized window runs past the display,
    // then the viewer's own 12px trailing gap.
    await waitFor(() => {
      expect(header()).toHaveStyle({ paddingRight: '180px' })
    })
    // Re-measured on resize, so restoring the window drops back to the button row.
    invoke.mockResolvedValue({ overflow: 0 })
    window.dispatchEvent(new Event('resize'))
    await waitFor(() => {
      expect(header()).toHaveStyle({ paddingRight: '150px' })
    })
  })

  it('keeps the viewer title clear of the traffic lights on macOS', () => {
    stubUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15')
    openImage()
    render(<ImageLightbox />)
    // 76px of traffic lights plus the viewer's own 20px leading gap.
    expect(header()).toHaveStyle({ paddingLeft: '96px', paddingRight: '12px' })
  })

  it('leaves the viewer padding alone where the OS draws no window buttons over it', () => {
    stubUserAgent('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36')
    openImage()
    render(<ImageLightbox />)
    expect(header()).toHaveStyle({ paddingLeft: '20px', paddingRight: '12px' })
  })
})

describe('ImageLightbox filmstrip', () => {
  const picture = (name: string): GalleryItem => ({
    key: name,
    name,
    source: { kind: 'url', url: `blob:ari/${name}` },
  })
  const pictures = (count: number) =>
    Array.from({ length: count }, (_, index) => picture(`${index}.png`))
  const thumbs = () => within(screen.getByRole('toolbar')).getAllByRole('button')

  /** A browser that decodes 2560 × 1440 pictures; `decode` runs before each one. */
  function stubDrawing(decode: (name: string) => Promise<void> = async () => undefined) {
    const read: string[] = []
    const closed = vi.fn()
    const drawImage = vi.fn()
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const name = url.replace('blob:ari/', '')
        read.push(name)
        return { blob: async () => ({ name }) }
      }),
    )
    vi.stubGlobal(
      'createImageBitmap',
      vi.fn(async (source: { name?: string }, options?: { resizeWidth: number }) => {
        if (options) return { width: options.resizeWidth, height: 48 }
        await decode(source.name!)
        return { width: 2560, height: 1440, close: closed }
      }),
    )
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage,
    } as unknown as null)
    return { read, closed, drawImage }
  }

  it('shows small copies and lets every full-size picture go', async () => {
    const { closed, drawImage } = stubDrawing()
    openImageViewer(pictures(3))
    render(<ImageLightbox />)
    await waitFor(() => {
      expect(thumbs().map((thumb) => thumb.querySelector('canvas')?.width)).toEqual([86, 86, 86])
    })
    expect(thumbs().map((thumb) => thumb.title)).toEqual(['0.png', '1.png', '2.png'])
    expect(screen.getByRole('toolbar').querySelector('img')).toBeNull()
    expect(closed).toHaveBeenCalledTimes(3)
    // Stepping on moves the mark and draws nothing again.
    act(() => showImageAt(2))
    expect(thumbs()[2]).toHaveAttribute('aria-current', 'true')
    expect(drawImage).toHaveBeenCalledTimes(3)
  })

  it('draws a few at a time, nearest the picture on show first, until it is closed', async () => {
    const waiting: (() => void)[] = []
    const { read } = stubDrawing(() => new Promise((done) => waiting.push(done)))
    openImageViewer(pictures(30), 20)
    const { unmount } = render(<ImageLightbox />)
    await waitFor(() => expect(waiting).toHaveLength(4))
    expect(read).toEqual(['20.png', '19.png', '21.png', '18.png'])
    act(() => showImageAt(5))
    waiting[0]!()
    await waitFor(() => expect(waiting).toHaveLength(5))
    expect(read[4]).toBe('5.png')
    unmount()
    for (const done of waiting) done()
    await new Promise((done) => setTimeout(done, 20))
    expect(read).toHaveLength(5)
  })

  it('asks another computer for more pictures than it draws at once', async () => {
    stubDrawing()
    const asked = (kind: 'local' | 'remote') => {
      const invoke = vi.fn(() => new Promise(() => undefined))
      const client = {
        scope: { kind },
        viewKey: kind,
        invoke,
      } as unknown as SessionClient
      openImageViewer(
        pictures(30).map((item) => ({
          ...item,
          source: { kind: 'attachment', attachmentId: item.key, client },
        })),
      )
      const { unmount } = render(<ImageLightbox />)
      unmount()
      return invoke.mock.calls.length
    }
    expect(asked('local')).toBe(4)
    expect(asked('remote')).toBe(12)
  })

  it('shows the picture itself where a still copy would not do', async () => {
    Object.defineProperty(window, 'ari', {
      configurable: true,
      value: { invoke: vi.fn().mockResolvedValue({ found: false }), subscribe: vi.fn() },
    })
    const { read } = stubDrawing(async () => {
      throw new DOMException('The source image could not be decoded.', 'InvalidStateError')
    })
    openImageViewer([
      picture('moving.gif'),
      picture('drawing.svg'),
      picture('damaged.png'),
      {
        key: 'gone',
        name: 'gone.png',
        source: { kind: 'file', path: 'gone.png', sessionId: null },
      },
    ])
    render(<ImageLightbox />)
    await waitFor(() => {
      expect(
        thumbs().map((thumb) => thumb.querySelector('img')?.getAttribute('src') ?? 'none'),
      ).toEqual(['blob:ari/moving.gif', 'blob:ari/drawing.svg', 'blob:ari/damaged.png', 'none'])
      expect(thumbs()[3]!.querySelector('svg')).not.toBeNull()
    })
    expect(read).toEqual(['damaged.png'])
  })
})
