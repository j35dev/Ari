// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import type { DesktopPixels } from './capture'

const electron = vi.hoisted(() => {
  const window = {
    webContents: {
      send: vi.fn(),
      sendInputEvent: vi.fn(),
      executeJavaScript: vi.fn(),
      setWindowOpenHandler: vi.fn(),
      on: vi.fn(),
    },
    loadURL: vi.fn(async () => undefined),
    setAlwaysOnTop: vi.fn(),
    setContentProtection: vi.fn(),
    getContentBounds: vi.fn(() => ({ x: 0, y: 0, width: 1920, height: 1080 })),
    setBounds: vi.fn(),
    setFocusable: vi.fn(),
    showInactive: vi.fn(),
    show: vi.fn(),
    focus: vi.fn(),
    hide: vi.fn(),
    destroy: vi.fn(),
    isDestroyed: vi.fn(() => false),
    once: vi.fn(),
  }
  return {
    window,
    created: vi.fn(),
    screen: { getCursorScreenPoint: vi.fn(() => ({ x: 100, y: 200 })) },
  }
})
vi.mock('electron', () => ({
  BrowserWindow: class {
    constructor() {
      electron.created()
    }
    webContents = electron.window.webContents
    loadURL = electron.window.loadURL
    setAlwaysOnTop = electron.window.setAlwaysOnTop
    setContentProtection = electron.window.setContentProtection
    getContentBounds = electron.window.getContentBounds
    setBounds = electron.window.setBounds
    setFocusable = electron.window.setFocusable
    showInactive = electron.window.showInactive
    show = electron.window.show
    focus = electron.window.focus
    hide = electron.window.hide
    destroy = electron.window.destroy
    isDestroyed = electron.window.isDestroyed
    once = electron.window.once
  },
  screen: electron.screen,
}))
import { SnapshotSelector } from './selector'

const frame: DesktopPixels = { pixels: Buffer.alloc(16, 1), width: 2, height: 2 }
const bounds = { x: -1920, y: 0, width: 3840, height: 1080 }

afterEach(() => {
  vi.clearAllMocks()
  electron.window.isDestroyed.mockReturnValue(false)
})

function pageResolves(result: unknown): void {
  electron.window.webContents.executeJavaScript.mockImplementation(async (code: string) =>
    code.startsWith('window.awaitSnapshotSelection') ? result : undefined,
  )
}

it('rebases the page selection into desktop coordinates and keeps the window warm', async () => {
  pageResolves({
    dataUrl: 'data:image/png;base64,aW1hZ2U=',
    selection: { x: 10, y: 20, width: 300, height: 200 },
  })
  const selector = new SnapshotSelector(true)
  await expect(selector.select(bounds, async () => frame)).resolves.toEqual({
    dataUrl: 'data:image/png;base64,aW1hZ2U=',
    selection: { x: -1910, y: 20, width: 300, height: 200 },
  })
  expect(electron.window.webContents.send).toHaveBeenCalledWith('ari:snapshots.frame', {
    pixels: frame.pixels,
    width: 2,
    height: 2,
  })
  expect(electron.window.setContentProtection).toHaveBeenCalledWith(true)
  expect(electron.window.setFocusable).toHaveBeenLastCalledWith(true)
  expect(electron.window.show).toHaveBeenCalled()
  expect(electron.window.focus).toHaveBeenCalled()
  expect(electron.window.hide).toHaveBeenCalled()
  expect(electron.window.destroy).not.toHaveBeenCalled()
})

it('shows the scrim before the grab when capture exclusion is available', async () => {
  pageResolves(null)
  let resolveCapture: (value: DesktopPixels) => void = () => undefined
  const capture = new Promise<DesktopPixels>((resolve) => {
    resolveCapture = resolve
  })
  const selector = new SnapshotSelector(true)
  const pending = selector.select(bounds, () => capture)
  await vi.waitFor(() => expect(electron.window.showInactive).toHaveBeenCalled())
  expect(electron.window.webContents.send).not.toHaveBeenCalled()
  expect(electron.window.webContents.sendInputEvent).toHaveBeenCalledWith({
    type: 'mouseMove',
    x: 100,
    y: 200,
  })
  expect(electron.window.setFocusable).toHaveBeenLastCalledWith(false)
  resolveCapture(frame)
  await expect(pending).resolves.toBeNull()
  expect(electron.window.webContents.send).toHaveBeenCalledOnce()
})

it('stays hidden until the grab finishes when exclusion is unavailable', async () => {
  pageResolves(null)
  let resolveCapture: (value: DesktopPixels) => void = () => undefined
  const capture = new Promise<DesktopPixels>((resolve) => {
    resolveCapture = resolve
  })
  const selector = new SnapshotSelector(false)
  const pending = selector.select(bounds, () => capture)
  await vi.waitFor(() => expect(electron.window.setBounds).toHaveBeenCalled())
  expect(electron.window.showInactive).not.toHaveBeenCalled()
  expect(electron.window.webContents.sendInputEvent).not.toHaveBeenCalled()
  expect(electron.window.show).not.toHaveBeenCalled()
  resolveCapture(frame)
  await expect(pending).resolves.toBeNull()
  expect(electron.window.setContentProtection).toHaveBeenCalledWith(false)
  expect(electron.window.show).toHaveBeenCalled()
})

it('treats a cancelled or malformed selection as nothing to attach', async () => {
  const selector = new SnapshotSelector(true)
  pageResolves(null)
  await expect(selector.select(bounds, async () => frame)).resolves.toBeNull()
  pageResolves({
    dataUrl: 'data:text/plain;base64,aGk=',
    selection: { x: 0, y: 0, width: 1, height: 1 },
  })
  await expect(selector.select(bounds, async () => frame)).resolves.toBeNull()
  pageResolves({
    dataUrl: 'data:image/png;base64,aW1hZ2U=',
    selection: { x: 0, y: 0, width: 0, height: 10 },
  })
  await expect(selector.select(bounds, async () => frame)).resolves.toBeNull()
  expect(electron.window.hide).toHaveBeenCalledTimes(3)
})

it('reuses one warmed window across captures', async () => {
  pageResolves(null)
  const selector = new SnapshotSelector(true)
  selector.prepare()
  await vi.waitFor(() => expect(electron.created).toHaveBeenCalledOnce())
  await selector.select(bounds, async () => frame)
  await selector.select(bounds, async () => frame)
  expect(electron.created).toHaveBeenCalledOnce()
  expect(electron.window.destroy).not.toHaveBeenCalled()
})

it('never opens a second selector over an active one', async () => {
  let settle: (value: unknown) => void = () => undefined
  electron.window.webContents.executeJavaScript.mockImplementation(async (code: string) => {
    if (!code.startsWith('window.awaitSnapshotSelection')) return undefined
    return new Promise((resolve) => {
      settle = resolve
    })
  })
  const selector = new SnapshotSelector(true)
  const first = selector.select(bounds, async () => frame)
  await vi.waitFor(() => expect(electron.window.webContents.send).toHaveBeenCalled())
  await expect(selector.select(bounds, async () => frame)).resolves.toBeNull()
  settle(null)
  await expect(first).resolves.toBeNull()
})

it('destroys the warmed window when the service disposes it', () => {
  const selector = new SnapshotSelector(true)
  selector.prepare()
  selector.dispose()
  expect(electron.window.destroy).toHaveBeenCalled()
})
