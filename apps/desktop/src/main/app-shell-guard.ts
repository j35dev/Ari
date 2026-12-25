import { shell, type WebContents } from 'electron'
import { isAppUrl, isExternalOpenable } from './external-links'
import { windowFileUrl } from './frontend-window'

/**
 * Pins the ADE renderer so transcript links cannot replace the app. Must be
 * attached only to a BrowserWindow's own webContents — a WebContentsView
 * guest (the in-app browser) has to navigate http(s) itself.
 */
export function attachAppShellNavigationGuard(contents: WebContents): void {
  contents.setWindowOpenHandler(({ url }) => {
    if (isExternalOpenable(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  const devServerUrl = process.env['ELECTRON_RENDERER_URL']
  const guardNavigation = (event: { preventDefault(): void }, url: string): void => {
    if (isAppUrl(url, devServerUrl, windowFileUrl())) return
    event.preventDefault()
    if (isExternalOpenable(url)) void shell.openExternal(url)
  }
  contents.on('will-navigate', guardNavigation)
  contents.on('will-redirect', guardNavigation)
}
