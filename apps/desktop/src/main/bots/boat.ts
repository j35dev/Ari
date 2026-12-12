import { randomUUID } from 'node:crypto'
import type { CloudDesktop, CloudDesktopSdk } from './computer'

/**
 * boat.dev, the cloud computer provider: full Ubuntu sandboxes with a desktop
 * (Xorg :0, Chrome) that snapshot their disk when stopped and resume later.
 * Spoken to over its HTTP API (https://docs.boat.dev/api/v1), no SDK.
 */
export const BOAT_API = 'https://boat.dev/api/v1'

/** States in which a sandbox takes commands. */
const READY = new Set(['ready', 'idle', 'running'])
const FAILED = new Set(['error', 'cancelled'])
const READY_POLL_MS = 2000
const READY_WAIT_MS = 5 * 60_000
/** A desktop URL may answer "still preparing" for a while after start. */
const DESKTOP_WAIT_MS = 90_000
/** The desktop's X display; boat runs one Xorg at :0. */
const DISPLAY = ':0'
const SHOT_PATH = '/tmp/ari-screenshot.png'

type Fetch = typeof globalThis.fetch

export class BoatError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | null,
    message: string,
  ) {
    super(message)
    this.name = 'BoatError'
  }
}

interface Sandbox {
  id: string
  state: string
  error?: unknown
}

/** POSIX single-quoting, for text and URLs put into a shell command. */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

const KEY_NAMES: Record<string, string> = {
  enter: 'Return',
  return: 'Return',
  tab: 'Tab',
  esc: 'Escape',
  escape: 'Escape',
  backspace: 'BackSpace',
  delete: 'Delete',
  del: 'Delete',
  space: 'space',
  up: 'Up',
  down: 'Down',
  left: 'Left',
  right: 'Right',
  arrowup: 'Up',
  arrowdown: 'Down',
  arrowleft: 'Left',
  arrowright: 'Right',
  home: 'Home',
  end: 'End',
  pageup: 'Prior',
  pagedown: 'Next',
  ctrl: 'ctrl',
  control: 'ctrl',
  alt: 'alt',
  shift: 'shift',
  meta: 'super',
  cmd: 'super',
  command: 'super',
  super: 'super',
  win: 'super',
}

/** An xdotool key chord from names like "enter" or ["ctrl", "l"]. */
export function xdotoolChord(keys: string | readonly string[]): string {
  const list = typeof keys === 'string' ? keys.split('+') : keys
  return list
    .map((key) => {
      const trimmed = key.trim()
      return (
        KEY_NAMES[trimmed.toLowerCase()] ??
        (/^f\d{1,2}$/i.test(trimmed) ? trimmed.toUpperCase() : trimmed)
      )
    })
    .join('+')
}

/** boat's HTTP API with one account's key. */
export function boatClient(apiKey: string, fetchImpl: Fetch = globalThis.fetch) {
  const call = async <T>(
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<T> => {
    const response = await fetchImpl(`${BOAT_API}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: 'application/json',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    const text = await response.text()
    let json: Record<string, unknown> = {}
    try {
      json = text ? (JSON.parse(text) as Record<string, unknown>) : {}
    } catch {
      // A non-JSON body is reported by its status below.
    }
    if (!response.ok || json['ok'] === false) {
      const error = (json['error'] ?? {}) as Record<string, unknown>
      const code =
        typeof json['code'] === 'string' ? json['code'] : (error['code'] as string | undefined)
      const said =
        typeof json['message'] === 'string'
          ? json['message']
          : (error['message'] as string | undefined)
      const reason =
        response.status === 401
          ? 'boat did not accept the API key'
          : (said ?? `HTTP ${String(response.status)}`)
      throw new BoatError(response.status, code ?? null, `boat: ${reason}`)
    }
    return json as T
  }
  return { call }
}

type BoatClient = ReturnType<typeof boatClient>

async function sandboxOf(client: BoatClient, id: string): Promise<Sandbox> {
  return (await client.call<{ sandbox: Sandbox }>('GET', `/sandboxes/${id}`)).sandbox
}

async function waitReady(
  client: BoatClient,
  id: string,
  sleep: (ms: number) => Promise<void>,
): Promise<void> {
  const deadline = Date.now() + READY_WAIT_MS
  for (;;) {
    const sandbox = await sandboxOf(client, id)
    if (READY.has(sandbox.state)) return
    if (FAILED.has(sandbox.state))
      throw new Error(
        `boat: the cloud computer ${sandbox.state === 'error' ? 'failed to start' : 'was cancelled'}`,
      )
    if (Date.now() > deadline) throw new Error('boat: the cloud computer took too long to start')
    await sleep(READY_POLL_MS)
  }
}

interface CommandResult {
  exitCode: number | null
  stdout?: string
  stderr?: string
  timedOut?: boolean
  stdoutTruncated?: boolean
}

function desktopFor(
  client: BoatClient,
  sandboxId: string,
  sleep: (ms: number) => Promise<void>,
): CloudDesktop {
  const exec = async (
    command: string,
    opts: { timeoutMs?: number; gui?: boolean } = {},
  ): Promise<CommandResult> =>
    client.call<CommandResult>('POST', `/sandboxes/${sandboxId}/commands`, {
      command,
      timeoutSeconds: Math.min(600, Math.max(1, Math.ceil((opts.timeoutMs ?? 30_000) / 1000))),
      ...(opts.gui ? { env: { DISPLAY } } : {}),
    })
  // Desktop input goes through xdotool, which boat preinstalls.
  const xdo = async (args: string): Promise<void> => {
    const result = await exec(`xdotool ${args}`, { gui: true })
    if (result.exitCode !== 0)
      throw new Error(
        `xdotool failed: ${(result.stderr ?? '').trim() || `exit ${String(result.exitCode)}`}`,
      )
  }
  const at = (x?: number, y?: number): string =>
    x === undefined || y === undefined
      ? ''
      : `mousemove --sync ${String(Math.round(x))} ${String(Math.round(y))} `
  return {
    sandboxId,
    pause: async () => {
      await client.call('POST', `/sandboxes/${sandboxId}/stop`, {})
      return true
    },
    kill: async () => {
      await client.call('DELETE', `/sandboxes/${sandboxId}`, undefined, {
        'X-Ascii-Confirm-Delete': sandboxId,
      })
      return true
    },
    setTimeout: async (timeoutMs) => {
      await client.call('PATCH', `/sandboxes/${sandboxId}`, {
        ttlSeconds: Math.ceil(timeoutMs / 1000),
        extendOnly: true,
      })
    },
    desktopUrl: async () => {
      const deadline = Date.now() + DESKTOP_WAIT_MS
      for (;;) {
        const reply = await client.call<{ desktopUrl?: string; provisioning?: boolean }>(
          'POST',
          `/sandboxes/${sandboxId}/desktop?theme=dark`,
          {},
        )
        if (typeof reply.desktopUrl === 'string' && reply.desktopUrl !== '') return reply.desktopUrl
        if (Date.now() > deadline) throw new Error('boat: the desktop is still being prepared')
        await sleep(READY_POLL_MS)
      }
    },
    screenshot: async () => {
      // ffmpeg is preinstalled; scrot and ImageMagick are not.
      const shot = await exec(
        `ffmpeg -loglevel error -y -f x11grab -i ${DISPLAY} -frames:v 1 ${SHOT_PATH}`,
        { gui: true },
      )
      if (shot.exitCode !== 0) throw new Error(`screenshot failed: ${(shot.stderr ?? '').trim()}`)
      const file = await client.call<{ content: string }>(
        'GET',
        `/sandboxes/${sandboxId}/files?path=${encodeURIComponent(SHOT_PATH)}&encoding=base64`,
      )
      return new Uint8Array(Buffer.from(file.content, 'base64'))
    },
    leftClick: (x, y) => xdo(`${at(x, y)}click 1`),
    rightClick: (x, y) => xdo(`${at(x, y)}click 3`),
    middleClick: (x, y) => xdo(`${at(x, y)}click 2`),
    doubleClick: (x, y) => xdo(`${at(x, y)}click --repeat 2 1`),
    moveMouse: (x, y) => xdo(at(x, y).trim()),
    drag: ([x1, y1], [x2, y2]) => xdo(`${at(x1, y1)}mousedown 1 ${at(x2, y2)}mouseup 1`),
    scroll: (direction = 'down', amount = 3) =>
      xdo(
        `click --repeat ${String(Math.max(1, Math.round(amount)))} ${direction === 'up' ? '4' : '5'}`,
      ),
    write: (text) => xdo(`type --delay 12 -- ${shellQuote(text)}`),
    press: (keys) => xdo(`key -- ${shellQuote(xdotoolChord(keys))}`),
    open: async (target) => {
      await exec(`(setsid xdg-open ${shellQuote(target)} >/dev/null 2>&1 &)`, { gui: true })
    },
    commands: {
      run: async (cmd, opts) => {
        const result = await exec(cmd, { timeoutMs: opts?.timeoutMs })
        return {
          exitCode: result.exitCode ?? -1,
          stdout: result.stdout ?? '',
          stderr: result.stderr ?? '',
          ...(result.timedOut ? { error: 'timed out' } : {}),
        }
      },
    },
  }
}

/** boat, as the computer service's provider. */
export function boatDesktopSdk(
  fetchImpl: Fetch = globalThis.fetch,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
): CloudDesktopSdk {
  return {
    create: async ({ apiKey, timeoutMs, metadata }) => {
      const client = boatClient(apiKey, fetchImpl)
      const { sandbox } = await client.call<{ sandbox: Sandbox }>(
        'POST',
        '/sandboxes',
        {
          name: `ari-${metadata['botId'] ?? 'bot'}`.slice(0, 60),
          labels: metadata,
          ttlSeconds: Math.ceil(timeoutMs / 1000),
          // The bot gets none of the secrets stored on the user's boat account.
          noEnv: true,
        },
        { 'Idempotency-Key': randomUUID() },
      )
      await waitReady(client, sandbox.id, sleep)
      return desktopFor(client, sandbox.id, sleep)
    },
    connect: async (sandboxId, { apiKey, timeoutMs }) => {
      const client = boatClient(apiKey, fetchImpl)
      const sandbox = await sandboxOf(client, sandboxId)
      if (!READY.has(sandbox.state)) {
        if (sandbox.state === 'archived')
          await client.call('POST', `/sandboxes/${sandboxId}/resume`, {
            ttlSeconds: Math.ceil(timeoutMs / 1000),
          })
        await waitReady(client, sandboxId, sleep)
      } else {
        await client.call('PATCH', `/sandboxes/${sandboxId}`, {
          ttlSeconds: Math.ceil(timeoutMs / 1000),
          extendOnly: true,
        })
      }
      return desktopFor(client, sandboxId, sleep)
    },
    kill: async (sandboxId, { apiKey }) => {
      await boatClient(apiKey, fetchImpl).call('DELETE', `/sandboxes/${sandboxId}`, undefined, {
        'X-Ascii-Confirm-Delete': sandboxId,
      })
      return true
    },
    isNotFound: (error) => error instanceof BoatError && error.status === 404,
  }
}
