import { mkdirSync } from 'node:fs'
import { app, BrowserWindow } from 'electron'
import { createLogger } from '@ari/shared/logger'
import { registerRpc, type EngineHandle } from '../rpc'
import { getProjectStore, getSessionStore, getSettingsStore } from '../store'
import { HostActivity } from './host-activity'
import { runHostCommand, startHostControl, type HostControl } from './host-control'
import type { HostLaunch } from './host-launch'

const log = createLogger('desktop:host')
const SHUTDOWN_DEADLINE_MS = 5_000

/** Before the single-instance lock, which Electron keeps in this folder. */
export function useHostProfile(launch: HostLaunch): void {
  mkdirSync(launch.profile, { recursive: true, mode: 0o700 })
  app.setPath('userData', launch.profile)
  // Nothing is ever drawn, and a server rarely has a GPU.
  app.disableHardwareAcceleration()
  // Electron answers these with a dialog, which nobody could close here. The
  // crash reporter has already written the error to the log.
  process.on('uncaughtException', () => undefined)
}

/**
 * Runs the desktop's own engine and gateway with nothing on screen. The engine
 * is wired to a web contents, so one hidden empty window stands in for the
 * renderer; no page is ever loaded into it.
 */
export function startHost(launch: HostLaunch): void {
  let runtime: EngineHandle | null = null
  let control: HostControl | null = null
  let stopping = false
  let stopped = false

  app.on('before-quit', (event) => {
    if (stopped) return
    event.preventDefault()
    if (stopping) return
    stopping = true
    const deadline = setTimeout(() => {
      log.warn('shutdown deadline reached')
      app.exit(0)
    }, SHUTDOWN_DEADLINE_MS)
    void Promise.allSettled([control?.close(), runtime?.shutdown()]).then(() => {
      clearTimeout(deadline)
      stopped = true
      log.info('host stopped')
      app.quit()
    })
  })
  app.on('window-all-closed', () => app.quit())

  void app
    .whenReady()
    .then(async () => {
      await getSettingsStore().load()
      if (stopping) return
      const activity = new HostActivity()
      const window = new BrowserWindow({ show: false, webPreferences: { sandbox: true } })
      const started = registerRpc(window.webContents, {
        host: true,
        onSessionEvent: (sessionId, event) => activity.observe(sessionId, event),
      })
      runtime = started
      const sessions = await getSessionStore().listSessions()
      activity.seed(sessions.reduce((newest, row) => Math.max(newest, row.updatedAt), 0))
      if (stopping) return
      control = await startHostControl(launch.profile, (request) =>
        runHostCommand(request, {
          remote: started.remote,
          version: app.getVersion(),
          port: launch.port,
          activity: () => activity.summary(),
          addProject: async (path) => {
            const project = await getProjectStore().open(path)
            if (project.status !== 'ok') throw new Error('That folder is missing.')
            return project
          },
        }),
      )
      const state = await started.remote.start(launch.port)
      if (stopping) return
      if (!started.remote.running)
        throw new Error(state.error ?? 'The gateway could not start listening.')
      process.stdout.write(`Ari host is ready on 127.0.0.1:${launch.port}\n`)
    })
    .catch((error: unknown) => {
      process.stderr.write(
        `Ari host could not start: ${error instanceof Error ? error.message : String(error)}\n`,
      )
      process.exitCode = 1
      void Promise.allSettled([control?.close(), runtime?.shutdown()]).then(() => app.exit(1))
    })
}
