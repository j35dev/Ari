import { createRequire } from 'node:module'
import { app, shell } from 'electron'
import type { AppUpdateFrame } from '@ari/contracts/rpc'
import type { AppUpdater } from 'electron-updater'
import {
  createUpdateController,
  type UpdateController,
  type UpdateHandlers,
  type UpdatePort,
} from './update-controller'

// electron-updater is CommonJS; the main bundle is ESM, so resolve it through
// require instead of a named import (which throws at runtime in Electron).
const nodeRequire = createRequire(import.meta.url)

/**
 * Wires the controller's handlers onto electron-updater. Each handler binds to
 * its own event, so electron-updater's payload types (`UpdateInfo`,
 * `ProgressInfo`) are unwrapped here and nothing downstream sees them.
 *
 * Loading it takes a third of a second, so it waits for the first check, the
 * schedule's or the user's, instead of holding up every launch. Nothing happens
 * in it before that: it acts on quit only after a download.
 */
function createElectronPort(handlers: UpdateHandlers): UpdatePort {
  const settings: Partial<Pick<AppUpdater, 'autoDownload' | 'autoInstallOnAppQuit'>> = {}
  let loaded: AppUpdater | null = null
  const updater = (): AppUpdater => {
    if (loaded) return loaded
    const { autoUpdater } = nodeRequire('electron-updater') as { autoUpdater: AppUpdater }
    autoUpdater.on('checking-for-update', () => handlers.checkingForUpdate())
    autoUpdater.on('update-available', (info) => handlers.available(info.version))
    autoUpdater.on('update-not-available', () => handlers.notAvailable())
    autoUpdater.on('download-progress', (progress) => handlers.progress(progress.percent))
    autoUpdater.on('update-downloaded', (info) => handlers.downloaded(info.version))
    autoUpdater.on('error', (error) => handlers.error(error.message))
    loaded = Object.assign(autoUpdater, settings)
    return loaded
  }

  return {
    currentVersion: () => app.getVersion(),
    // Async, so a failure to load reaches the user the way a failed check does.
    checkForUpdates: async () => updater().checkForUpdates(),
    downloadUpdate: async () => updater().downloadUpdate(),
    quitAndInstall: () => updater().quitAndInstall(),
    setAutoDownload: (enabled) => {
      settings.autoDownload = enabled
      if (loaded) loaded.autoDownload = enabled
    },
    setInstallOnQuit: (enabled) => {
      settings.autoInstallOnAppQuit = enabled
      if (loaded) loaded.autoInstallOnAppQuit = enabled
    },
  }
}

/** Where a release's installers live; matches `publish` in electron-builder.yml. */
export function releasePage(version: string): string {
  return `https://github.com/j35dev/Ari/releases/tag/v${version}`
}

/**
 * The update controller for this process. Dev runs get a disabled controller
 * rather than none, so Settings can explain why no updates are offered.
 * macOS builds are ad-hoc signed, and Squirrel.Mac only installs an update
 * signed by a Developer ID, so on macOS an update is offered as a link to
 * its GitHub release rather than downloaded and then refused.
 */
export function createAppUpdater(publish: (frame: AppUpdateFrame) => void): UpdateController {
  return createUpdateController({
    createPort: createElectronPort,
    publish,
    enabled: app.isPackaged,
    ...(process.platform === 'darwin'
      ? { manualRelease: { pageFor: releasePage, open: (url: string) => shell.openExternal(url) } }
      : {}),
  })
}
