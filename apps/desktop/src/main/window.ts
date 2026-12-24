import { join } from 'node:path'
import { app, BrowserWindow, nativeTheme, screen } from 'electron'
import type { WebContents } from 'electron'
import { oklchToHex } from '@ari/ui/color'
import { themeOf } from '@ari/ui/themes'
import type { Theme } from '@ari/ui/themes'
import { resolveCustomTheme } from '@ari/ui/custom-themes'
import { appDisplayName } from './dev-instance'
import { captionOverflow } from './caption-overflow'
import { attachAppShellNavigationGuard } from './app-shell-guard'
import { guardWidgetFrames } from './widget-protocol'
import { getSettingsStore } from './store'
import type { RpcRegistry } from './rpc-registry'

/** Native chrome and the renderer Close button use the same window lifecycle. */
export function registerWindowControls(contents: WebContents, registry: RpcRegistry): void {
  registry.register('window.minimize', () => {
    BrowserWindow.fromWebContents(contents)?.minimize()
    return { done: true }
  })
  registry.register('window.toggleMaximize', () => {
    const win = BrowserWindow.fromWebContents(contents)
    if (!win) return { maximized: false }
    if (win.isMaximized()) win.unmaximize()
    else win.maximize()
    return { maximized: win.isMaximized() }
  })
  registry.register('window.toggleFullScreen', () => {
    const win = BrowserWindow.fromWebContents(contents)
    if (!win) return { done: false }
    win.setFullScreen(!win.isFullScreen())
    return { done: true }
  })
  registry.register('window.close', () => {
    BrowserWindow.fromWebContents(contents)?.close()
    return { done: true }
  })
  registry.register('window.captionMetrics', () => {
    const win = BrowserWindow.fromWebContents(contents)
    if (!win || process.platform !== 'win32' || !win.isMaximized()) return { overflow: 0 }
    const bounds = win.getBounds()
    return { overflow: captionOverflow(bounds, screen.getDisplayMatching(bounds).bounds) }
  })
}

/**
 * The native window always uses a solid `backgroundColor` from the active
 * theme's `bg` token, so no desktop content bleeds through and a light theme
 * never flashes black before the renderer paints.
 *
 * Window bounds persist across launches via the settings store.
 */

/** Fallback chrome colors if a token ever fails to parse. */
const FALLBACK_BG = '#171717'
const FALLBACK_SYMBOL = '#eaeaea'

/**
 * Packaged renderer policy; remote audio is restricted to HTTPS media only.
 * `wasm-unsafe-eval` lets the syntax highlighter's regex engine compile. Without
 * it every code block in chat stays plain, and only in packaged builds.
 * `i.ytimg.com` serves the song covers in the music player.
 */
export const PACKAGED_CONTENT_SECURITY_POLICY =
  "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: ari-theme-asset: ari-shared-file: https://i.ytimg.com; font-src 'self' ari-theme-asset:; connect-src 'self' http: https: ws: ari-theme-asset: ari-shared-file:; media-src 'self' https: blob: ari-shared-file:; frame-src ari-widget: ari-shared-file:"

export interface ThemeWindowChrome {
  backgroundColor: string
  symbolColor: string
}

/** Native window colors derived from a theme. */
export function themeWindowChrome(theme: Theme): ThemeWindowChrome {
  const hex = (value: string) =>
    /^#[\da-f]{6}(?:[\da-f]{2})?$/i.test(value) ? value.slice(0, 7) : oklchToHex(value)
  const symbolColor = hex(theme.colors.fg) ?? FALLBACK_SYMBOL
  return { backgroundColor: hex(theme.colors.bg) ?? FALLBACK_BG, symbolColor }
}

/** The theme the window should paint, per persisted settings. */
export function persistedTheme(): Theme {
  const appearance = getSettingsStore().current.appearance
  const custom =
    appearance.activeCustomTheme?.id === appearance.themeId
      ? appearance.activeCustomTheme
      : appearance.customThemes?.find((theme) => theme.id === appearance.themeId)
  try {
    return custom ? resolveCustomTheme(custom) : themeOf(appearance.themeId)
  } catch {
    return themeOf('obsidian')
  }
}

/**
 * Repaints native chrome for a live theme change: the Windows overlay symbol
 * color and the OS-level light/dark hint.
 */
export function applyThemeToWindow(win: BrowserWindow, theme: Theme): void {
  const chrome = themeWindowChrome(theme)
  nativeTheme.themeSource = theme.scheme
  if (process.platform === 'win32' && !win.isDestroyed()) {
    win.setTitleBarOverlay({ color: '#00000000', symbolColor: chrome.symbolColor, height: 44 })
  }
}

export function createMainWindow(): BrowserWindow {
  const settings = getSettingsStore().current.window
  const theme = persistedTheme()
  const chrome = themeWindowChrome(theme)

  const win = new BrowserWindow({
    width: settings?.width ?? 1280,
    height: settings?.height ?? 800,
    x: settings?.x,
    y: settings?.y,
    // A tiling window manager gives a window the space it has. One that insists on more is drawn
    // past its edge, Close button and all.
    minWidth: process.platform === 'linux' ? 480 : 960,
    minHeight: process.platform === 'linux' ? 360 : 600,
    show: false,
    title: appDisplayName(app.isPackaged),
    backgroundColor: chrome.backgroundColor,
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'hidden',
    // Centred in Ari's 44px title bar.
    ...(process.platform === 'darwin' ? { trafficLightPosition: { x: 14, y: 15 } } : {}),
    // On X11, Electron puts a 4px white border around every window that is not transparent. The
    // background colour still fills it. Wayland keeps its shadow, so it stays as it is.
    transparent:
      process.platform === 'linux' && app.commandLine.getSwitchValue('ozone-platform') === 'x11',
    titleBarOverlay:
      process.platform === 'win32'
        ? { color: '#00000000', symbolColor: chrome.symbolColor, height: 44 }
        : false,
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  })
  // Keep named dev instances distinguishable in the taskbar/window switcher.
  if (!app.isPackaged && process.env.ARI_DEV_INSTANCE) {
    win.on('page-title-updated', (event) => event.preventDefault())
  }

  nativeTheme.themeSource = theme.scheme

  // Electron can show a hidden window when maximizing it. Let startup reveal it first.
  if (settings?.maximized) win.once('show', () => win.maximize())

  // Packaged builds enforce a strict CSP via response headers. Dev is exempt
  // so the Vite dev server's inline React-refresh preamble keeps working, and
  // so users can probe arbitrary model endpoints from the endpoints manager.
  if (!process.env['ELECTRON_RENDERER_URL']) {
    win.webContents.session.webRequest.onHeadersReceived((details, callback) => {
      // A widget page carries its own, narrower policy.
      if (details.url.startsWith('ari-widget:') || details.url.startsWith('ari-shared-file:'))
        return callback({})
      callback({
        responseHeaders: {
          ...details.responseHeaders,
          'Content-Security-Policy': [PACKAGED_CONTENT_SECURITY_POLICY],
        },
      })
    })
  }

  const persistBounds = (): void => {
    if (win.isDestroyed() || win.isMinimized() || win.isFullScreen()) return
    const bounds = win.isMaximized() ? null : win.getBounds()
    const store = getSettingsStore()
    void store
      .update({
        window:
          bounds === null
            ? {
                ...(store.current.window ?? {
                  x: 0,
                  y: 0,
                  width: 1280,
                  height: 800,
                }),
                maximized: true,
              }
            : { ...bounds, maximized: false },
      })
      .catch(() => undefined)
  }

  win.on('resized', persistBounds)
  win.on('moved', persistBounds)
  win.on('maximize', persistBounds)
  win.on('unmaximize', persistBounds)

  attachAppShellNavigationGuard(win.webContents)
  guardWidgetFrames(win.webContents)

  if (process.env['ELECTRON_RENDERER_URL']) {
    void win.loadURL(process.env['ELECTRON_RENDERER_URL']).catch(() => undefined)
  } else {
    void win.loadFile(join(import.meta.dirname, '../renderer/index.html')).catch(() => undefined)
  }

  // The main lifecycle decides whether the first paint should reveal this
  // window: a Close received during startup must remain hidden.
  return win
}
