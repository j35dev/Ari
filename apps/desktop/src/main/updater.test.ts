// @vitest-environment node
import type * as NodeModule from 'node:module'
import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppUpdateFrame } from '@ari/contracts/rpc'

const app = vi.hoisted(() => ({ isPackaged: true, getVersion: () => '0.4.14' }))
const load = vi.hoisted(() => vi.fn<(name: string) => unknown>())
vi.mock('electron', () => ({ app, shell: { openExternal: vi.fn() } }))
// electron-updater is loaded through createRequire, which vi.mock does not reach.
vi.mock('node:module', async (original) => ({
  ...(await original<typeof NodeModule>()),
  createRequire: () => load,
}))

import { createAppUpdater } from './updater'

const EVENTS = [
  'checking-for-update',
  'update-available',
  'update-not-available',
  'download-progress',
  'update-downloaded',
  'error',
]

/** What electron-updater had been told when it was asked to do something. */
interface Asked {
  what: string
  wired: string[]
  autoDownload: boolean
  installOnQuit: boolean
}

function fakeUpdater() {
  const asked: Asked[] = []
  const updater = Object.assign(new EventEmitter(), {
    autoDownload: true,
    autoInstallOnAppQuit: false,
    checkForUpdates: vi.fn(async () => {
      note('check')
      updater.emit('checking-for-update')
      updater.emit('update-available', { version: '0.5.0' })
    }),
    downloadUpdate: vi.fn(async () => {
      note('download')
      updater.emit('download-progress', { percent: 41.6 })
      updater.emit('update-downloaded', { version: '0.5.0' })
    }),
    quitAndInstall: vi.fn(() => note('install')),
  })
  const note = (what: string) =>
    asked.push({
      what,
      wired: EVENTS.filter((event) => updater.listenerCount(event) === 1),
      autoDownload: updater.autoDownload,
      installOnQuit: updater.autoInstallOnAppQuit,
    })
  return { updater, asked }
}

const ready = { wired: EVENTS, autoDownload: false, installOnQuit: true }
const settle = () => vi.advanceTimersByTimeAsync(0)

describe('app updater', () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  let frames: AppUpdateFrame[]

  beforeEach(() => {
    vi.useFakeTimers()
    // macOS offers a link instead of downloading.
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
    app.isPackaged = true
    frames = []
  })
  afterEach(() => {
    Object.defineProperty(process, 'platform', platform)
    vi.useRealTimers()
    load.mockReset()
  })

  it('leaves electron-updater alone at launch and wires it before the first check', async () => {
    const { updater, asked } = fakeUpdater()
    load.mockReturnValue({ autoUpdater: updater })
    const controller = createAppUpdater((frame) => frames.push(frame))
    controller.start()
    await vi.advanceTimersByTimeAsync(7_999)
    expect(load).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1)
    expect(load.mock.calls).toEqual([['electron-updater']])
    expect(asked).toEqual([{ what: 'check', ...ready }])
    expect(frames).toEqual([{ type: 'available', version: '0.5.0', currentVersion: '0.4.14' }])

    await vi.advanceTimersByTimeAsync(6 * 60 * 60 * 1000)
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(2)
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('answers "Check for updates" before the first scheduled check, then downloads and installs', async () => {
    const { updater, asked } = fakeUpdater()
    load.mockReturnValue({ autoUpdater: updater })
    const controller = createAppUpdater((frame) => frames.push(frame))
    controller.start()

    expect(controller.check(true)).toEqual({ started: true, reason: null })
    await settle()
    expect(controller.download()).toEqual({ started: true, reason: null })
    await settle()
    expect(controller.install()).toEqual({ started: true, reason: null })

    expect(asked).toEqual([
      { what: 'check', ...ready },
      { what: 'download', ...ready },
      { what: 'install', ...ready },
    ])
    expect(frames).toEqual([
      { type: 'checking', manual: true },
      { type: 'available', version: '0.5.0', currentVersion: '0.4.14' },
      { type: 'download.started', version: '0.5.0' },
      { type: 'download.progress', percent: 42 },
      { type: 'downloaded', version: '0.5.0' },
    ])
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('shows a failed load on a check the user asked for, and only there', async () => {
    load.mockImplementation(() => {
      throw new Error("Cannot find module 'electron-updater'")
    })
    const controller = createAppUpdater((frame) => frames.push(frame))
    controller.start()
    await vi.advanceTimersByTimeAsync(8_000)
    expect(frames).toEqual([])

    controller.check(true)
    await settle()
    expect(frames).toEqual([
      { type: 'checking', manual: true },
      { type: 'error', message: "Cannot find module 'electron-updater'" },
    ])
  })

  it('never loads electron-updater in a development build', async () => {
    app.isPackaged = false
    const controller = createAppUpdater((frame) => frames.push(frame))
    controller.start()
    expect(controller.check(true).started).toBe(false)
    await vi.advanceTimersByTimeAsync(6 * 60 * 60 * 1000)
    expect(load).not.toHaveBeenCalled()
  })
})
