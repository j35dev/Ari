import { BrowserWindow, screen } from 'electron'
import { release } from 'node:os'
import { join } from 'node:path'
import { snapshotRectangleSchema, type SnapshotRectangle } from '../../shared/snapshots'
import { createLogger } from '@ari/shared/logger'
import type { DesktopPixels } from './capture'
import { SNAPSHOT_SELECTOR_HTML } from './selector-html'

const log = createLogger('desktop:snapshots-selector')

export interface SnapshotSelection {
  /** PNG data URL of the selected region with the user's annotations baked in. */
  dataUrl: string
  /** The selected region in desktop DIP coordinates. */
  selection: SnapshotRectangle
}

const PAGE_URL = `data:text/html;charset=utf-8,${encodeURIComponent(SNAPSHOT_SELECTOR_HTML)}`
const PNG_PREFIX = 'data:image/png;base64,'

/**
 * Content-protected windows are omitted from desktopCapturer captures on
 * Windows 10 2004 (build 19041) and later. On older builds the overlay has to
 * stay hidden until after the grab, or its scrim would end up in the frame.
 */
export function canFreezeBeforeCapture(version: string = release()): boolean {
  if (process.platform !== 'win32') return false
  const build = Number(version.split('.')[2] ?? 0)
  return Number.isFinite(build) && build >= 19041
}

/**
 * The snipping-tool surface: a frameless window over the whole desktop. It is
 * kept warm so the shortcut only waits for the screen grab, and it shows its
 * scrim before the grab so the screen appears to freeze immediately. Main
 * pushes the full-density frame as raw BGRA bytes; the page crops at native
 * scale, so the result is sharp rather than a stretched DIP preview.
 */
export class SnapshotSelector {
  private window: BrowserWindow | null = null
  private ready: Promise<BrowserWindow> | null = null
  private busy = false

  constructor(private readonly freezeBeforeCapture: boolean = canFreezeBeforeCapture()) {}

  /** Create the hidden window and load its page now, so the first snip is fast. */
  prepare(): void {
    void this.ensureWindow().catch((error: unknown) =>
      log.warn('selector prewarm failed', { error: String(error) }),
    )
  }

  private ensureWindow(): Promise<BrowserWindow> {
    if (this.window && !this.window.isDestroyed() && this.ready) return this.ready
    const window = new BrowserWindow({
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      hasShadow: false,
      webPreferences: {
        partition: 'snapshot-selector',
        preload: join(import.meta.dirname, '../preload/snapshot-selector.cjs'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
      },
    })
    this.window = window
    window.setAlwaysOnTop(true, 'screen-saver')
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    window.webContents.on('will-navigate', (event) => event.preventDefault())
    window.once('closed', () => {
      if (this.window !== window) return
      this.window = null
      this.ready = null
    })
    this.ready = window
      .loadURL(PAGE_URL)
      .then(() => window)
      .catch((error: unknown) => {
        if (this.window === window) {
          this.window = null
          this.ready = null
        }
        if (!window.isDestroyed()) window.destroy()
        throw error
      })
    return this.ready
  }

  async select(
    bounds: SnapshotRectangle,
    capture: () => Promise<DesktopPixels>,
  ): Promise<SnapshotSelection | null> {
    if (this.busy) return null
    this.busy = true
    let window: BrowserWindow | null = null
    try {
      window = await this.ensureWindow()
      if (window.isDestroyed()) return null
      const freezeFirst = this.freezeBeforeCapture
      // Exclusion keeps this overlay out of our own grab when it is shown first.
      window.setContentProtection(freezeFirst)
      window.setBounds(bounds)
      await window.webContents.executeJavaScript('window.resetSnapshotSelector()')
      if (freezeFirst) {
        window.setFocusable(false)
        window.showInactive()
        // A window shown inactive under the pointer keeps the system cursor
        // until it processes a mouse event; nudge it so the scrim opens with
        // the selector's crosshair instead of the normal arrow.
        const cursor = screen.getCursorScreenPoint()
        const content = window.getContentBounds()
        window.webContents.sendInputEvent({
          type: 'mouseMove',
          x: cursor.x - content.x,
          y: cursor.y - content.y,
        })
      }
      const frame = await capture()
      if (window.isDestroyed()) return null
      if (frame.width <= 0 || frame.height <= 0 || !frame.pixels.length) return null
      window.webContents.send('ari:snapshots.frame', {
        pixels: frame.pixels,
        width: frame.width,
        height: frame.height,
      })
      // The grab is done, so taking focus no longer alters the frozen pixels.
      window.setFocusable(true)
      window.show()
      window.focus()
      const raw: unknown = await window.webContents.executeJavaScript(
        'window.awaitSnapshotSelection()',
      )
      if (raw === null || typeof raw !== 'object') return null
      const row = raw as Record<string, unknown>
      const dataUrl = row['dataUrl']
      if (typeof dataUrl !== 'string' || !dataUrl.startsWith(PNG_PREFIX)) return null
      const parsed = snapshotRectangleSchema.safeParse(row['selection'])
      if (!parsed.success) return null
      return {
        dataUrl,
        selection: {
          x: Math.round(bounds.x + parsed.data.x),
          y: Math.round(bounds.y + parsed.data.y),
          width: Math.max(1, Math.round(parsed.data.width)),
          height: Math.max(1, Math.round(parsed.data.height)),
        },
      }
    } catch {
      // The window was closed or torn down mid-selection: nothing to attach.
      return null
    } finally {
      this.busy = false
      if (window && !window.isDestroyed()) {
        window.hide()
        // A hidden window must not keep the pre-capture no-focus state.
        window.setFocusable(true)
      }
    }
  }

  dispose(): void {
    const window = this.window
    this.window = null
    this.ready = null
    if (window && !window.isDestroyed()) window.destroy()
  }
}
