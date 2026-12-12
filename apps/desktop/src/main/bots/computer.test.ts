// @vitest-environment node
import { randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { aesGcmSecretBox } from '../secret-box'
import type { BrowserTabState } from '../browser-service'
import {
  ComputerService,
  type CloudDesktop,
  type CloudDesktopSdk,
  type ComputerBrowser,
} from './computer'

const BOT = 'bot_alpha01'
const KEY = 'e2b_super-secret-key-1234567890'

let root: string
const box = aesGcmSecretBox(randomBytes(32))

class NotFound extends Error {}

function fakeDesktop(sandboxId: string) {
  return {
    sandboxId,
    screenshot: vi.fn(async () => new Uint8Array([1, 2, 3])),
    leftClick: vi.fn(async () => undefined),
    rightClick: vi.fn(async () => undefined),
    middleClick: vi.fn(async () => undefined),
    doubleClick: vi.fn(async () => undefined),
    moveMouse: vi.fn(async () => undefined),
    drag: vi.fn(async () => undefined),
    scroll: vi.fn(async () => undefined),
    write: vi.fn(async () => undefined),
    press: vi.fn(async () => undefined),
    open: vi.fn(async () => undefined),
    commands: { run: vi.fn(async () => ({ exitCode: 0, stdout: 'ok', stderr: '' })) },
    pause: vi.fn(async () => true),
    kill: vi.fn(async () => true),
    setTimeout: vi.fn(async () => undefined),
    stream: {
      start: vi.fn(async () => undefined),
      stop: vi.fn(async () => undefined),
      getAuthKey: vi.fn(() => 'pw'),
      getUrl: vi.fn(
        (opts?: { authKey?: string }) =>
          `https://6080-x.e2b.app/vnc.html?password=${opts?.authKey ?? ''}`,
      ),
    },
  } satisfies CloudDesktop
}

function fakeSdk() {
  const desktops: ReturnType<typeof fakeDesktop>[] = []
  const sdk = {
    create: vi.fn(async () => {
      const desktop = fakeDesktop(`sbx_${String(desktops.length + 1)}`)
      desktops.push(desktop)
      return desktop
    }),
    connect: vi.fn(async (sandboxId: string) => {
      const desktop = fakeDesktop(sandboxId)
      desktops.push(desktop)
      return desktop
    }),
    kill: vi.fn(async () => true),
    isNotFound: (error: unknown) => error instanceof NotFound,
  } satisfies CloudDesktopSdk
  return { sdk, desktops }
}

function fakeBrowsers() {
  const tabs = new Map<string, string>()
  const state = (id: string): BrowserTabState => ({
    id,
    url: tabs.get(id) ?? 'about:blank',
    title: 'Page',
    canGoBack: false,
    canGoForward: false,
    loading: false,
    error: null,
  })
  const browsers = {
    has: vi.fn((id: string) => tabs.has(id)),
    open: vi.fn(async (id: string, url?: string) => {
      tabs.set(id, url ?? 'about:blank')
      return state(id)
    }),
    reveal: vi.fn(),
    screenshot: vi.fn(async () => 'data:image/jpeg;base64,AAAA'),
    snapshot: vi.fn((id: string) => state(id)),
    close: vi.fn((id: string) => tabs.delete(id)),
  } satisfies ComputerBrowser
  return { browsers, tabs }
}

function service(options: { idlePauseMs?: number } = {}) {
  const { sdk, desktops } = fakeSdk()
  const { browsers, tabs } = fakeBrowsers()
  const computers = new ComputerService({
    botsDir: join(root, 'bots'),
    dir: join(root, 'computers'),
    secretBox: () => box,
    browsers: () => browsers,
    sdk: async () => sdk,
    ...options,
  })
  return { computers, sdk, desktops, browsers, tabs }
}

async function everythingOnDisk(): Promise<string> {
  let text = ''
  for (const entry of await readdir(root, { withFileTypes: true, recursive: true })) {
    if (entry.isFile()) text += await readFile(join(entry.parentPath, entry.name), 'utf8')
  }
  return text
}

async function computerJson(): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(join(root, 'bots', BOT, 'computer.json'), 'utf8')) as Record<
    string,
    unknown
  >
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'ari-computer-'))
  await mkdir(join(root, 'bots', BOT, 'home'), { recursive: true })
})
afterEach(async () => {
  vi.useRealTimers()
  await rm(root, { recursive: true, force: true })
})

describe('provider keys', () => {
  it('stores the key encrypted and only ever reports whether it is set', async () => {
    const { computers } = service()
    expect(await computers.settings()).toEqual([{ provider: 'e2b', keySet: false }])
    expect(await computers.setKey('e2b', `  ${KEY}  `)).toEqual({ provider: 'e2b', keySet: true })
    expect(await computers.settings()).toEqual([{ provider: 'e2b', keySet: true }])
    expect(JSON.stringify(await computers.state(BOT))).not.toContain(KEY)
    expect(await everythingOnDisk()).not.toContain(KEY)
    await computers.setKey('e2b', '')
    expect(await computers.settings()).toEqual([{ provider: 'e2b', keySet: false }])
  })
})

describe('the cloud desktop', () => {
  it('will not start without the bot allowed and a key', async () => {
    const { computers, sdk } = service()
    await expect(computers.start(BOT)).rejects.toThrow(/Turn it on/)
    await computers.setCloud(BOT, true)
    await expect(computers.start(BOT)).rejects.toThrow(/Connect an E2B account/)
    expect(sdk.create).not.toHaveBeenCalled()
  })

  it('is created on first use, remembered, and reused while running', async () => {
    const { computers, sdk } = service()
    await computers.setKey('e2b', KEY)
    await computers.setCloud(BOT, true)
    const first = await computers.desktop(BOT)
    const again = await computers.desktop(BOT)
    expect(again).toBe(first)
    expect(sdk.create).toHaveBeenCalledTimes(1)
    expect(sdk.create).toHaveBeenCalledWith(
      expect.objectContaining({ apiKey: KEY, metadata: { app: 'ari', botId: BOT } }),
    )
    expect(await computerJson()).toMatchObject({ cloud: true, sandboxId: 'sbx_1' })
    expect((await computers.view(BOT)).status).toBe('running')
  })

  it('starts once when two calls race', async () => {
    const { computers, sdk } = service()
    await computers.setKey('e2b', KEY)
    await computers.setCloud(BOT, true)
    const [a, b] = await Promise.all([computers.desktop(BOT), computers.desktop(BOT)])
    expect(a).toBe(b)
    expect(sdk.create).toHaveBeenCalledTimes(1)
  })

  it('pauses when idle and resumes the same desktop on the next use', async () => {
    vi.useFakeTimers()
    const { computers, sdk, desktops } = service({ idlePauseMs: 1000 })
    await computers.setKey('e2b', KEY)
    await computers.setCloud(BOT, true)
    await computers.desktop(BOT)
    await vi.advanceTimersByTimeAsync(1001)
    expect(desktops[0]?.pause).toHaveBeenCalledTimes(1)
    expect(await computers.view(BOT)).toMatchObject({ status: 'paused', sandboxId: 'sbx_1' })

    await computers.desktop(BOT)
    expect(sdk.connect).toHaveBeenCalledWith('sbx_1', expect.objectContaining({ apiKey: KEY }))
    expect(sdk.create).toHaveBeenCalledTimes(1)
  })

  it('stays up while the user has taken it over', async () => {
    vi.useFakeTimers()
    const { computers, desktops, browsers } = service({ idlePauseMs: 1000 })
    await computers.setKey('e2b', KEY)
    await computers.setCloud(BOT, true)
    expect(await computers.takeOver(BOT, 'cloud')).toEqual({ tabId: `computer:${BOT}` })
    const desktop = desktops[0]!
    expect(desktop.stream.start).toHaveBeenCalledWith({ requireAuth: true })
    expect(browsers.open).toHaveBeenCalledWith(
      `computer:${BOT}`,
      expect.stringContaining('password=pw'),
    )
    expect(browsers.reveal).toHaveBeenCalledWith(`computer:${BOT}`)
    await vi.advanceTimersByTimeAsync(3000)
    expect(desktop.pause).not.toHaveBeenCalled()
    // A second take-over reuses the stream it started.
    await computers.takeOver(BOT, 'cloud')
    expect(desktop.stream.start).toHaveBeenCalledTimes(1)
  })

  it('starts a new desktop when the remembered one is gone', async () => {
    const { computers, sdk } = service()
    await computers.setKey('e2b', KEY)
    await computers.setCloud(BOT, true)
    await computers.desktop(BOT)
    await computers.pause(BOT)
    sdk.connect.mockRejectedValueOnce(new NotFound('gone'))
    const desktop = await computers.desktop(BOT)
    expect(desktop.sandboxId).toBe('sbx_2')
    expect(await computerJson()).toMatchObject({ sandboxId: 'sbx_2' })
  })

  it('reports a failed start without keeping it', async () => {
    const { computers, sdk } = service()
    await computers.setKey('e2b', KEY)
    await computers.setCloud(BOT, true)
    sdk.create.mockRejectedValueOnce(new Error('quota reached'))
    await expect(computers.desktop(BOT)).rejects.toThrow('quota reached')
    expect(await computers.view(BOT)).toMatchObject({ status: 'error', error: 'quota reached' })
    await computers.desktop(BOT)
    expect((await computers.view(BOT)).status).toBe('running')
  })

  it('stop deletes a paused desktop without resuming it', async () => {
    const { computers, sdk } = service()
    await computers.setKey('e2b', KEY)
    await computers.setCloud(BOT, true)
    await computers.desktop(BOT)
    await computers.pause(BOT)
    await computers.stop(BOT)
    expect(sdk.connect).not.toHaveBeenCalled()
    expect(sdk.kill).toHaveBeenCalledWith('sbx_1', { apiKey: KEY })
    expect(await computers.view(BOT)).toMatchObject({ status: 'off', sandboxId: null })
  })

  it('forget deletes a running desktop', async () => {
    const { computers, desktops } = service()
    await computers.setKey('e2b', KEY)
    await computers.setCloud(BOT, true)
    await computers.desktop(BOT)
    await computers.forget(BOT)
    expect(desktops[0]?.kill).toHaveBeenCalledTimes(1)
  })

  it('turning the cloud computer off pauses it', async () => {
    const { computers, desktops } = service()
    await computers.setKey('e2b', KEY)
    await computers.setCloud(BOT, true)
    await computers.desktop(BOT)
    const state = await computers.setCloud(BOT, false)
    expect(desktops[0]?.pause).toHaveBeenCalledTimes(1)
    expect(state.config).toEqual({ cloud: false })
    expect(state.cloud.status).toBe('paused')
  })
})

describe('previews and take-over', () => {
  it('never wakes the cloud desktop for a preview', async () => {
    const { computers, sdk } = service()
    await computers.setKey('e2b', KEY)
    await computers.setCloud(BOT, true)
    expect(await computers.screenshot(BOT, 'cloud')).toBeNull()
    expect(sdk.create).not.toHaveBeenCalled()
    await computers.desktop(BOT)
    expect((await computers.screenshot(BOT, 'cloud'))?.dataUrl).toBe('data:image/png;base64,AQID')
  })

  it('previews the bot browser tab only when it exists', async () => {
    const { computers, tabs } = service()
    expect(await computers.screenshot(BOT, 'local')).toBeNull()
    tabs.set(`bot:${BOT}`, 'https://github.com/')
    expect((await computers.screenshot(BOT, 'local'))?.dataUrl).toBe('data:image/jpeg;base64,AAAA')
    expect((await computers.state(BOT)).local).toEqual({
      open: true,
      url: 'https://github.com/',
      title: 'Page',
    })
  })

  it('takes over the bot browser, opening it blank when it has none', async () => {
    const { computers, browsers } = service()
    expect(await computers.takeOver(BOT, 'local')).toEqual({ tabId: `bot:${BOT}` })
    expect(browsers.open).toHaveBeenCalledWith(`bot:${BOT}`)
    expect(browsers.reveal).toHaveBeenCalledWith(`bot:${BOT}`)
  })
})

describe('session servers', () => {
  const session = { projectId: BOT, driverKind: 'claude' as const }

  it('attaches ari-computer only to bots allowed the cloud desktop with a key set', async () => {
    const { computers } = service()
    expect(await computers.sessionServers({ projectId: 'proj_1', driverKind: 'claude' })).toEqual(
      [],
    )
    expect(await computers.sessionServers(session)).toEqual([])
    await computers.setCloud(BOT, true)
    expect(await computers.sessionServers(session)).toEqual([])
    await computers.setKey('e2b', KEY)
    const [server] = await computers.sessionServers(session)
    expect(server).toMatchObject({ kind: 'http', name: 'ari-computer' })
    expect(JSON.stringify(server)).not.toContain(KEY)
    await computers.dispose()
  })

  it('hands its tools a working desktop through the MCP server', async () => {
    const { computers, desktops } = service()
    await computers.setKey('e2b', KEY)
    await computers.setCloud(BOT, true)
    const [server] = await computers.sessionServers(session)
    if (server?.kind !== 'http') throw new Error('expected an http server')
    const call = async (body: unknown) =>
      (await fetch(server.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...server.headers },
        body: JSON.stringify(body),
      }).then((res) => res.json())) as { result: { content: { type: string; text?: string }[] } }
    const result = await call({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'computer_click', arguments: { x: 10, y: 20 } },
    })
    expect(result.result.content[0]?.text).toBe('clicked 10,20')
    expect(desktops[0]?.leftClick).toHaveBeenCalledWith(10, 20)
    await computers.dispose()
  })
})
