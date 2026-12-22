import { useEffect, useState } from 'react'
import { rpc } from './rpc'

export type WindowPlatform = 'win32' | 'darwin' | 'linux' | 'other'

/** hiddenInset traffic lights occupy ~70px on the leading edge (PLAN §8). */
export const MACOS_TRAFFIC_LIGHT_PAD = 'pl-[76px]'

/** Space the hiddenInset traffic lights take from the window's leading edge. */
export const MACOS_TRAFFIC_LIGHT_INSET = 76

/** Width of the native Windows caption button row, flush with the trailing edge. */
export const CAPTION_BUTTONS_WIDTH = 138

export function detectPlatform(): WindowPlatform {
  const ua = navigator.userAgent.toLowerCase()
  if (ua.includes('windows')) return 'win32'
  if (ua.includes('mac')) return 'darwin'
  if (ua.includes('linux') || ua.includes('x11')) return 'linux'
  return 'other'
}

export interface WindowCaption {
  platform: WindowPlatform
  /** Space the native window controls take at the leading edge of the window. */
  leading: number
  /** Space the native window controls take at the trailing edge of the window. */
  trailing: number
}

/**
 * Where the OS draws its own window buttons over the top edge: Windows its
 * caption buttons on the trailing side, macOS its traffic lights on the leading
 * side. Anything that fills the window and puts controls along the top (the
 * titlebar, the image viewer) insets by this so they stay clear of them.
 */
export function useWindowCaption(): WindowCaption {
  const [platform] = useState<WindowPlatform>(detectPlatform)
  // When maximized, Windows pins the native overlay buttons to the visible display edge
  // while the window's bounds run past it; reserve that overflow on top of the button row.
  const [overflow, setOverflow] = useState(0)
  useEffect(() => {
    if (platform !== 'win32') return
    let live = true
    const measure = (): void => {
      void rpc
        .invoke('window.captionMetrics')
        .then((result) => {
          if (live) setOverflow(result.overflow)
        })
        .catch(() => undefined)
    }
    measure()
    window.addEventListener('resize', measure)
    return () => {
      live = false
      window.removeEventListener('resize', measure)
    }
  }, [platform])
  return {
    platform,
    leading: platform === 'darwin' ? MACOS_TRAFFIC_LIGHT_INSET : 0,
    trailing: platform === 'win32' ? CAPTION_BUTTONS_WIDTH + overflow : 0,
  }
}
