// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { BOAT_API, BoatError, boatDesktopSdk, shellQuote, xdotoolChord } from './boat'

type Fetch = typeof globalThis.fetch

interface Call {
  method: string
  path: string
  body: Record<string, unknown> | null
  headers: Record<string, string>
}

/** A fake boat: answers by method and path, records every call. */
function fakeBoat(answer: (call: Call) => { status?: number; json: unknown }) {
  const calls: Call[] = []
  const fetchImpl = vi.fn<Fetch>(async (input, init) => {
    const call: Call = {
      method: init?.method ?? 'GET',
      path: String(input).slice(BOAT_API.length),
      body:
        typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null,
      headers: (init?.headers ?? {}) as Record<string, string>,
    }
    calls.push(call)
    const { status = 200, json } = answer(call)
    return new Response(JSON.stringify(json), { status })
  })
  const sdk = boatDesktopSdk(fetchImpl, async () => undefined)
  return { sdk, calls }
}

const sandbox = (state: string) => ({ ok: true, sandbox: { id: 'bx_abcdefgh', state } })

describe('boatDesktopSdk', () => {
  it('creates a sandbox without the account secrets and waits for it', async () => {
    let polls = 0
    const { sdk, calls } = fakeBoat(({ method, path }) => {
      if (method === 'POST' && path === '/sandboxes')
        return { status: 202, json: sandbox('provisioning') }
      if (method === 'GET') return { json: sandbox(++polls < 2 ? 'provisioning' : 'ready') }
      return { json: { ok: true } }
    })
    const desktop = await sdk.create({
      apiKey: 'boat_k',
      timeoutMs: 900_000,
      metadata: { app: 'ari', botId: 'bot_1' },
    })
    expect(desktop.sandboxId).toBe('bx_abcdefgh')
    expect(calls[0]?.body).toMatchObject({
      noEnv: true,
      ttlSeconds: 900,
      labels: { app: 'ari', botId: 'bot_1' },
    })
    expect(calls[0]?.headers['Authorization']).toBe('Bearer boat_k')
    expect(calls[0]?.headers['Idempotency-Key']).toBeTruthy()
    expect(polls).toBe(2)
  })

  it('resumes a stopped sandbox and extends a running one', async () => {
    let state = 'archived'
    const { sdk, calls } = fakeBoat(({ method, path }) => {
      if (method === 'POST' && path.endsWith('/resume')) {
        state = 'ready'
        return { status: 202, json: sandbox('provisioning') }
      }
      if (method === 'GET') return { json: sandbox(state) }
      return { json: sandbox(state) }
    })
    await sdk.connect('bx_abcdefgh', { apiKey: 'k', timeoutMs: 60_000 })
    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      'GET /sandboxes/bx_abcdefgh',
      'POST /sandboxes/bx_abcdefgh/resume',
      'GET /sandboxes/bx_abcdefgh',
    ])
    calls.length = 0
    await sdk.connect('bx_abcdefgh', { apiKey: 'k', timeoutMs: 60_000 })
    expect(calls[1]).toMatchObject({ method: 'PATCH', body: { ttlSeconds: 60, extendOnly: true } })
  })

  it('drives the desktop through commands and reads the screenshot back', async () => {
    const png = Buffer.from([137, 80, 78, 71])
    const { sdk, calls } = fakeBoat(({ method, path }) => {
      if (method === 'GET' && path.startsWith('/sandboxes/bx_abcdefgh/files'))
        return { json: { ok: true, content: png.toString('base64'), encoding: 'base64' } }
      if (method === 'GET') return { json: sandbox('ready') }
      if (path.endsWith('/commands'))
        return { json: { ok: true, exitCode: 0, stdout: '', stderr: '' } }
      return { json: { ok: true } }
    })
    const desktop = await sdk.connect('bx_abcdefgh', { apiKey: 'k', timeoutMs: 60_000 })
    calls.length = 0
    await desktop.leftClick(10, 20)
    await desktop.write("it's done")
    await desktop.press(['ctrl', 'l'])
    expect(Buffer.from(await desktop.screenshot())).toEqual(png)
    const commands = calls
      .filter((call) => call.path.endsWith('/commands'))
      .map((call) => call.body)
    expect(commands[0]).toMatchObject({
      command: 'xdotool mousemove --sync 10 20 click 1',
      env: { DISPLAY: ':0' },
    })
    expect(commands[1]?.['command']).toBe(`xdotool type --delay 12 -- 'it'\\''s done'`)
    expect(commands[2]?.['command']).toBe(`xdotool key -- 'ctrl+l'`)
    expect(String(commands[3]?.['command'])).toContain('x11grab')
    expect(calls.at(-1)?.path).toContain('encoding=base64')
  })

  it('deletes with the confirmation header and knows a missing sandbox', async () => {
    const { sdk, calls } = fakeBoat(({ method }) =>
      method === 'DELETE'
        ? { status: 202, json: { ok: true } }
        : { status: 404, json: { ok: false, code: 'not_found', message: 'no such sandbox' } },
    )
    await sdk.kill('bx_abcdefgh', { apiKey: 'k' })
    expect(calls[0]?.headers['X-Ascii-Confirm-Delete']).toBe('bx_abcdefgh')
    const error = await sdk
      .connect('bx_abcdefgh', { apiKey: 'k', timeoutMs: 1000 })
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(BoatError)
    expect(sdk.isNotFound(error)).toBe(true)
  })

  it('says plainly when the key is wrong', async () => {
    const { sdk } = fakeBoat(() => ({ status: 401, json: { ok: false, code: 'unauthorized' } }))
    await expect(sdk.kill('bx_abcdefgh', { apiKey: 'bad' })).rejects.toThrow(
      /did not accept the API key/,
    )
  })
})

describe('shell helpers', () => {
  it('quotes and maps keys for xdotool', () => {
    expect(shellQuote(`a'b`)).toBe(`'a'\\''b'`)
    expect(xdotoolChord('enter')).toBe('Return')
    expect(xdotoolChord(['ctrl', 'shift', 't'])).toBe('ctrl+shift+t')
    expect(xdotoolChord('f5')).toBe('F5')
  })
})
