// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BotComputerView } from '@ari/contracts/bot-computer'
import {
  COMPUTER_MCP_TOOLS,
  dispatchComputerTool,
  startComputerMcpServer,
  type ComputerMcpHandle,
  type ComputerMcpTarget,
  type DesktopControls,
} from './computer-mcp'

const BOT = 'bot_alpha01'

function fakeDesktop() {
  return {
    screenshot: vi.fn(async () => new Uint8Array([137, 80, 78, 71])),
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
    commands: {
      run: vi.fn(async (): Promise<{ exitCode: number; stdout: string; stderr: string }> => ({
        exitCode: 0,
        stdout: 'hello\n',
        stderr: '',
      })),
    },
  } satisfies DesktopControls
}

const VIEW: BotComputerView = {
  status: 'paused',
  sandboxId: 'sbx_1',
  startedAt: null,
  lastUsedAt: 1,
  error: null,
}

function target(desktop = fakeDesktop()) {
  const t = {
    desktop: vi.fn(async () => desktop),
    view: vi.fn(async () => VIEW),
  } satisfies ComputerMcpTarget
  return { target: t, desktop }
}

describe('computer tools', () => {
  it('maps each tool onto the desktop', async () => {
    const { target: t, desktop } = target()
    const call = (name: string, args: Record<string, unknown> = {}) =>
      dispatchComputerTool(t, BOT, name, args)

    expect((await call('computer_screenshot')).content[0]).toEqual({
      type: 'image',
      data: Buffer.from([137, 80, 78, 71]).toString('base64'),
      mimeType: 'image/png',
    })
    await call('computer_click', { x: 1.4, y: 2 })
    expect(desktop.leftClick).toHaveBeenCalledWith(1, 2)
    await call('computer_click', { x: 1, y: 2, button: 'right' })
    expect(desktop.rightClick).toHaveBeenCalledWith(1, 2)
    await call('computer_click', { x: 1, y: 2, double: true })
    expect(desktop.doubleClick).toHaveBeenCalledWith(1, 2)
    await call('computer_move', { x: 5, y: 6 })
    expect(desktop.moveMouse).toHaveBeenCalledWith(5, 6)
    await call('computer_drag', { fromX: 1, fromY: 2, toX: 3, toY: 4 })
    expect(desktop.drag).toHaveBeenCalledWith([1, 2], [3, 4])
    await call('computer_scroll', { direction: 'down' })
    expect(desktop.scroll).toHaveBeenCalledWith('down', 3)
    await call('computer_type', { text: 'hi' })
    expect(desktop.write).toHaveBeenCalledWith('hi')
    await call('computer_key', { keys: ['ctrl', 'l'] })
    expect(desktop.press).toHaveBeenCalledWith(['ctrl', 'l'])
    await call('computer_open_url', { url: 'https://example.com/' })
    expect(desktop.open).toHaveBeenCalledWith('https://example.com/')
    const run = await call('computer_run', { command: 'echo hello' })
    expect(desktop.commands.run).toHaveBeenCalledWith('echo hello', { timeoutMs: 60_000 })
    expect(run.content[0]).toMatchObject({ text: expect.stringContaining('exit code 0') })
    expect(t.desktop).toHaveBeenCalledWith(BOT)
  })

  it('reports a failing command with its output', async () => {
    const { target: t, desktop } = target()
    desktop.commands.run.mockRejectedValueOnce(
      Object.assign(new Error('exit status 2'), { exitCode: 2, stdout: '', stderr: 'nope' }),
    )
    const result = await dispatchComputerTool(t, BOT, 'computer_run', { command: 'false' })
    expect(result.isError).toBe(true)
    expect(result.content[0]).toMatchObject({ text: expect.stringContaining('stderr:\nnope') })
  })

  it('rejects bad arguments without waking the desktop', async () => {
    const { target: t } = target()
    for (const [name, args] of [
      ['computer_click', { x: -1, y: 2 }],
      ['computer_scroll', { direction: 'left' }],
      ['computer_open_url', { url: 'file:///etc/passwd' }],
      ['computer_run', { command: ' ' }],
      ['computer_key', { keys: [] }],
      ['computer_nope', {}],
    ] as const) {
      expect((await dispatchComputerTool(t, BOT, name, args)).isError).toBe(true)
    }
    expect(t.desktop).not.toHaveBeenCalled()
  })

  it('reads status without starting anything', async () => {
    const { target: t } = target()
    const result = await dispatchComputerTool(t, BOT, 'computer_status', {})
    expect(JSON.parse((result.content[0] as { text: string }).text)).toEqual(VIEW)
    expect(t.desktop).not.toHaveBeenCalled()
  })
})

describe('computer MCP server', () => {
  let handle: ComputerMcpHandle | null = null
  afterEach(() => {
    handle?.close()
    handle = null
  })

  async function post(token: string | null, body: unknown): Promise<Response> {
    if (!handle) throw new Error('no server')
    return fetch(handle.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(token === null ? {} : { authorization: `Bearer ${token}` }),
      },
      body: JSON.stringify(body),
    })
  }

  it('lists its tools with instructions, per bot token', async () => {
    const { target: t } = target()
    handle = await startComputerMcpServer(t)
    expect(handle.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/)
    const token = handle.tokenFor(BOT)
    expect(handle.tokenFor(BOT)).toBe(token)

    const init = (await (
      await post(token, { jsonrpc: '2.0', id: 1, method: 'initialize' })
    ).json()) as {
      result: { serverInfo: { name: string }; instructions: string }
    }
    expect(init.result.serverInfo.name).toBe('ari-computer')
    expect(init.result.instructions).toContain('cloud computer')

    const list = (await (
      await post(token, { jsonrpc: '2.0', id: 2, method: 'tools/list' })
    ).json()) as {
      result: { tools: { name: string }[] }
    }
    expect(list.result.tools.map((tool) => tool.name)).toEqual(
      COMPUTER_MCP_TOOLS.map((tool) => tool.name),
    )
  })

  it('refuses calls without a live token', async () => {
    const { target: t } = target()
    handle = await startComputerMcpServer(t)
    expect((await post(null, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status).toBe(401)
    const token = handle.tokenFor(BOT)
    handle.revoke(BOT)
    expect((await post(token, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status).toBe(401)
  })

  it('drives the desktop of the bot the token belongs to', async () => {
    const { target: t, desktop } = target()
    handle = await startComputerMcpServer(t)
    const response = await post(handle.tokenFor(BOT), {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'computer_type', arguments: { text: 'hello' } },
    })
    expect(((await response.json()) as { result: unknown }).result).toEqual({
      content: [{ type: 'text', text: 'typed' }],
    })
    expect(t.desktop).toHaveBeenCalledWith(BOT)
    expect(desktop.write).toHaveBeenCalledWith('hello')
  })
})
