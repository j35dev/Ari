import { app, powerMonitor, powerSaveBlocker } from 'electron'
import type { BrowserWindow } from 'electron'
import { createLogger } from '@ari/shared/logger'
import { isolateDevInstance } from './dev-instance'
import { startTriageLogging } from './triage/runtime'
import { installCrashReporting, reportStartupFailure } from './crash-reporting'
import { DiscordPresence } from './discord-presence'
import { KeepAwake } from './keep-awake'
import { openSpeechSettings, registerRpc, startAppUpdateChecks } from './rpc'
import { AriaWidget } from './aria-widget'
import type { EngineHandle } from './rpc'
import { afterFirstPaint } from './startup-gate'
import { getSettingsStore } from './store'
import { createTray, type TrayHandle } from './tray'
import { updateTrayStatus } from './tray-status'
import { createMainWindow } from './window'
import { createFrontends } from './frontend-window'
import { handleThemeAssets, registerThemeAssetScheme } from './theme-asset-protocol'
import { handleWidgets } from './widget-protocol'
import { handleSharedFiles } from './shared-file-protocol'
import { parseHostLaunch } from './host/host-launch'
import { startHost, useHostProfile } from './host/host-mode'

const log = createLogger('desktop:main')

// The launch animation's signature sound is Web Audio; without this switch
// Chromium blocks it until the first user gesture.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')
// Google properties (YouTube) often fail with net::ERR_FAILED under HTTP/3 in Electron.
app.commandLine.appendSwitch('disable-quic')

// Unpackaged `pnpm dev` must take this identity before the lock: Electron keys
// the mutex (and every userData store) off app name. Installed Ari stays on
// its own profile so both can run at once.
const hostLaunch = parseHostLaunch(process.argv)
if (hostLaunch) useHostProfile(hostLaunch)
else isolateDevInstance(app)
const closeTriageLogging = startTriageLogging()
installCrashReporting()
app.once('will-quit', () => {
  void closeTriageLogging()
})
registerThemeAssetScheme()

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  if (hostLaunch) {
    process.stderr.write('Another Ari host is already using this profile.\n')
    app.exit(1)
  } else app.quit()
} else if (hostLaunch) {
  startHost(hostLaunch)
} else {
  let mainWindow: BrowserWindow | null = null
  let tray: TrayHandle | null = null
  let widget: AriaWidget | null = null
  let runtime: EngineHandle | null = null
  let quitting = false
  let shutdownStarted = false
  let shutdownComplete = false
  let backgrounded = false
  const presence = new DiscordPresence()
  const keepAwake = new KeepAwake(powerSaveBlocker)

  const showMainWindow = (): void => {
    if (quitting || !mainWindow || mainWindow.isDestroyed()) return
    backgrounded = false
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show()
    mainWindow.focus()
  }
  const refreshTray = (update: (handle: TrayHandle) => void): void => {
    if (!tray) return
    try {
      if (tray.isDestroyed()) throw new Error('system tray was destroyed')
      update(tray)
    } catch (error) {
      log.warn('system tray unavailable; revealing Ari', { error })
      try {
        tray.destroy()
      } catch {
        /* already gone */
      }
      tray = null
      showMainWindow()
    }
  }

  app.on('second-instance', showMainWindow)
  app.on('activate', showMainWindow)
  app.on('before-quit', (event) => {
    quitting = true
    widget?.close()
    if (!runtime || shutdownComplete) return
    event.preventDefault()
    if (shutdownStarted) return
    shutdownStarted = true
    // Give providers and listeners time to close, but never make Quit wait
    // forever for an unresponsive provider. OS shutdown is not vetoed below.
    const deadline = setTimeout(() => {
      log.warn('shutdown deadline reached')
      app.exit(0)
    }, 5_000)
    void runtime
      .shutdown()
      .catch((error: unknown) => log.warn('shutdown failed', { error }))
      .finally(() => {
        clearTimeout(deadline)
        shutdownComplete = true
        app.quit()
      })
  })

  void app
    .whenReady()
    .then(async () => {
      if (mainWindow || quitting) return
      const settings = getSettingsStore()
      await settings.load().catch((error: unknown) => log.warn('settings load failed', { error }))
      if (quitting) return
      handleThemeAssets()
      handleWidgets(() => settings.current.appearance)
      handleSharedFiles()
      // One window owns the whole startup: it stays hidden until the renderer has
      // painted its first frame, which is the launch animation itself, so there
      // is never a separate splash surface to hand over from.
      const frontends = await createFrontends((event) => {
        refreshTray((handle) => handle.setCustomFrontend(event.active !== null))
        runtime?.publishFrontends(event)
      })
      if (quitting) return
      mainWindow = createMainWindow(frontends.startPage)
      const window = mainWindow
      frontends.attach(window)
      window.on('close', (event) => {
        if (quitting) return
        event.preventDefault()
        refreshTray(() => undefined)
        if (tray) {
          // Keep the one runtime-owning webContents, including idle drafts and
          // subscriptions. Recreating it would require rebuilding the runtime.
          backgrounded = true
          window.hide()
        } else {
          app.quit()
        }
      })
      window.on('hide', () => refreshTray((handle) => handle.setBackgrounded(true)))
      window.on('show', () => {
        backgrounded = false
        refreshTray((handle) => handle.setBackgrounded(false))
      })
      window.webContents.once('destroyed', () => {
        if (!quitting) app.quit()
      })
      window.webContents.on('render-process-gone', (_event, details) => {
        if (quitting) return
        log.warn('renderer exited; revealing and reloading Ari', { reason: details.reason })
        showMainWindow()
        if (frontends.library.crashed(details.reason)) return
        window.webContents.reload()
      })
      window.webContents.on('did-fail-load', (_event, code, description, _url, isMainFrame) => {
        if (!isMainFrame || code === -3 || quitting) return
        // Ari's own window is still there when a custom one cannot load.
        if (frontends.library.failed(`It could not be loaded: ${description} (${code}).`)) return
        void reportStartupFailure('The main window failed to load', `${description} (${code})`)
          .catch(() => undefined)
          .finally(() => app.quit())
      })
      // Electron does not emit before-quit for Windows session termination.
      // Do not prevent these events; start the same cleanup explicitly.
      window.on('query-session-end', () => app.quit())
      window.on('session-end', () => app.quit())
      powerMonitor.on('shutdown', () => app.quit())
      const firstPaint = afterFirstPaint(mainWindow)
      void firstPaint.then(() => {
        // The existing startup gate has a fallback for a renderer that never
        // reports its first frame. Keep even a trayless startup recoverable.
        if (!backgrounded && !quitting && !window.isDestroyed() && !window.isVisible())
          window.show()
      })
      mainWindow.once('ready-to-show', () => {
        if (quitting) return
        if (!backgrounded) window.show()
        startAppUpdateChecks()
      })
      try {
        tray = createTray(showMainWindow, () => {
          showMainWindow()
          void frontends.library.restore()
        })
        tray.setCustomFrontend(frontends.library.active !== null)
      } catch (error) {
        // A tray failure must not abort RPC startup or leave a hidden process.
        // Without a tray, Close follows the ordinary quit path on every OS.
        log.warn('system tray failed to start; Close will quit Ari', { error })
      }
      // Handlers register synchronously; driver detection hydrates in background.
      // Turn lifecycle events flow into the tray tooltip and the Discord status as the running count.
      runtime = registerRpc(mainWindow.webContents, {
        onRunningCount: (count) => {
          refreshTray((handle) => updateTrayStatus(handle, count))
          presence.setRunningCount(count)
          keepAwake.setRunningCount(count)
        },
        onSettingsChanged: (settings) => {
          presence.setEnabled(settings.notifications.discordPresence)
          keepAwake.setEnabled(settings.sessions.keepAwake ?? true)
          keepAwake.setAlways(settings.remote.enabled && settings.remote.stayAwake === true)
          void widget?.configure(settings)
        },
        backgroundReady: firstPaint,
        frontends: frontends.library,
      })
      widget = new AriaWidget({
        voice: {
          stop: () => {
            void runtime!.invoke('aria.voice.stop').catch(() => undefined)
          },
          warm: () => {
            void runtime!.invoke('aria.voice.warm').catch(() => undefined)
          },
          arm: (sessionId, text) => runtime!.invoke('aria.voice.arm', { sessionId, text }),
        },
        mainWindow: () => mainWindow,
        invoke: runtime.invoke,
        openSettings: () => {
          if (mainWindow && !mainWindow.isDestroyed()) openSpeechSettings(mainWindow.webContents)
        },
      })
      presence.setEnabled(settings.current.notifications.discordPresence)
      keepAwake.setEnabled(settings.current.sessions.keepAwake ?? true)
      keepAwake.setAlways(
        settings.current.remote.enabled && settings.current.remote.stayAwake === true,
      )
      void widget.configure(settings.current)
    })
    .catch(async (error: unknown) => {
      await reportStartupFailure('Ari failed to start', error).catch(() => undefined)
      app.quit()
    })

  app.on('will-quit', () => {
    presence.stop()
    keepAwake.stop()
    tray?.destroy()
    tray = null
  })

  app.on('window-all-closed', () => {
    if (!quitting) app.quit()
  })
}
