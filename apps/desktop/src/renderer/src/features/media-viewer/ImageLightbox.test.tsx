import { cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ImageLightbox } from './ImageLightbox'
import { closeImageViewer, openImageViewer } from './media-viewer-store'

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
