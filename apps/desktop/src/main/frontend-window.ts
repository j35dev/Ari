import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { app, dialog, type BrowserWindow } from 'electron'
import type { FrontendLibraryEvent } from '@ari/contracts/frontends'
import { FrontendLibrary } from './frontends'

declare const __ARI_BUILD_COMMIT__: string | null

const REPOSITORY = 'https://github.com/j35dev/Ari.git'
const builtInIndex = join(import.meta.dirname, '../renderer/index.html')
let currentIndex = builtInIndex

/** The file the window shows now, which links may stay on; undefined for the dev server. */
export function windowFileUrl(): string | undefined {
  if (process.env['ELECTRON_RENDERER_URL'] && currentIndex === builtInIndex) return undefined
  return pathToFileURL(currentIndex).href
}

/** Opens a page as the whole window: a custom frontend, or Ari's own for null. */
export function openWindowPage(win: BrowserWindow, index: string | null): void {
  if (win.isDestroyed()) return
  currentIndex = index ?? builtInIndex
  const devServer = process.env['ELECTRON_RENDERER_URL']
  // A load replaced by the next one rejects; failures that matter arrive as did-fail-load.
  if (index === null && devServer) void win.loadURL(devServer).catch(() => undefined)
  else void win.loadFile(currentIndex).catch(() => undefined)
}

/** The source of the running app: this checkout in development, else the public repository. */
async function sourceOfThisApp(): Promise<{ repository: string; refs: string[] }> {
  if (!app.isPackaged) {
    const git = (...args: string[]) =>
      promisify(execFile)('git', args, { cwd: app.getAppPath(), windowsHide: true }).then(
        ({ stdout }) => stdout.trim(),
        () => null,
      )
    const [checkout, head] = await Promise.all([
      git('rev-parse', '--show-toplevel'),
      git('rev-parse', 'HEAD'),
    ])
    if (checkout && head) return { repository: pathToFileURL(checkout).href, refs: [head, 'HEAD'] }
  }
  const commit = typeof __ARI_BUILD_COMMIT__ === 'undefined' ? null : __ARI_BUILD_COMMIT__
  return {
    repository: REPOSITORY,
    refs: [...(commit ? [commit] : []), `refs/tags/v${app.getVersion()}`],
  }
}

/**
 * Creates the library for a window that does not exist yet: which page it opens
 * with has to be known before it is made. `attach` connects the two.
 */
export async function createFrontends(publish: (event: FrontendLibraryEvent) => void) {
  let win: BrowserWindow | null = null
  const library = new FrontendLibrary({
    root: join(app.getPath('userData'), 'frontends'),
    ariVersion: app.getVersion(),
    ...(await sourceOfThisApp()),
    publish,
    window: {
      open: (index) => {
        if (win) openWindowPage(win, index)
      },
      confirm: async ({ name, directory }) => {
        if (!win || win.isDestroyed()) return false
        if (win.isMinimized()) win.restore()
        win.show()
        // A native dialog: no page, custom or not, can answer it for the user.
        const { response } = await dialog.showMessageBox(win, {
          type: 'warning',
          title: 'Use a custom frontend?',
          message: `Replace Ari’s window with “${name}”?`,
          detail: [
            'Your agent built a custom version of the Ari window. It runs with everything Ari can do: read your chats, change files and run commands. That includes later changes your agents make to it. Only continue if you asked for this.',
            'To go back, use Settings → Appearance, the tray menu, or Ctrl/⌘+Alt+Shift+T.',
            directory,
          ].join('\n\n'),
          buttons: ['Trust and use', 'Cancel'],
          defaultId: 1,
          cancelId: 1,
          noLink: true,
        })
        return response === 0
      },
    },
  })
  const index = await library.load()
  if (index) currentIndex = index
  return {
    library,
    /** The page to open the window with; null is Ari's own. */
    startPage: index,
    attach(window: BrowserWindow) {
      win = window
      const contents = window.webContents
      contents.on('did-finish-load', () => library.loaded())
      contents.on('console-message', ({ level, message }) => {
        if (level === 'error') library.logged(message)
      })
      contents.on('before-input-event', (event, input) => {
        const chord =
          input.type === 'keyDown' &&
          input.code === 'KeyT' &&
          input.alt &&
          input.shift &&
          (process.platform === 'darwin' ? input.meta : input.control)
        // The same keys that reset a theme. Handled here, a blank page cannot swallow them.
        if (!chord || !library.active) return
        event.preventDefault()
        void library.restore()
      })
      library.watchLaunch()
      void library.sweep()
    },
  }
}
