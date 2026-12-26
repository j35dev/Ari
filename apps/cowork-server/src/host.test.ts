import { createServer, type Server } from 'node:http'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  COWORK_DEFAULT_PORT,
  coworkPorts,
  listenFirstFree,
  startHostedCoworkServer,
  type HostedCoworkServer,
} from './host'
import { resolveSignup, SIGNUP_TOKEN_FILE } from './signup'

let dir: string
const open: (Server | HostedCoworkServer)[] = []

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ari-cowork-host-'))
})
afterEach(async () => {
  for (const item of open.splice(0))
    await ('server' in item
      ? item.close()
      : new Promise<void>((resolve) => item.close(() => resolve())))
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

function listening(): Promise<{ http: Server; port: number }> {
  const http = createServer()
  open.push(http)
  return new Promise((resolve) =>
    http.listen(0, '127.0.0.1', () => {
      const address = http.address()
      resolve({ http, port: typeof address === 'object' && address ? address.port : 0 })
    }),
  )
}

describe('signup', () => {
  it('makes a token on first start, keeps it, and reads it back', async () => {
    const first = resolveSignup(dir, {})
    expect(first.generated).toBe(true)
    expect(first.token).toMatch(/^[A-Za-z0-9_-]{32}$/)
    expect((await readFile(join(dir, SIGNUP_TOKEN_FILE), 'utf8')).trim()).toBe(first.token)
    if (process.platform !== 'win32')
      expect((await stat(join(dir, SIGNUP_TOKEN_FILE))).mode & 0o077).toBe(0)
    const again = resolveSignup(dir, {})
    expect(again).toEqual({ token: first.token, generated: false, file: first.file })
  })

  it('uses a token it is given, and is open only when asked to be', () => {
    expect(resolveSignup(dir, { token: ' chosen ' })).toEqual({
      token: 'chosen',
      generated: false,
      file: null,
    })
    expect(resolveSignup(dir, { open: '1' }).token).toBeNull()
    expect(resolveSignup(dir, { open: 'yes' }).token).not.toBeNull()
  })
})

describe('hosted server', () => {
  it('tries the wanted port, then the next ones, then any', () => {
    const ports = coworkPorts(9000)
    expect(ports[0]).toBe(9000)
    expect(ports[1]).toBe(COWORK_DEFAULT_PORT)
    expect(ports.at(-1)).toBe(0)
    expect(coworkPorts(null)[0]).toBe(COWORK_DEFAULT_PORT)
  })

  it('moves on when a port is taken', async () => {
    const taken = await listening()
    const http = createServer()
    open.push(http)
    const port = await listenFirstFree(http, '127.0.0.1', [taken.port, 0])
    expect(port).not.toBe(taken.port)
    expect(port).toBeGreaterThan(0)
  })

  it('needs its own signup token and keeps its id across restarts', async () => {
    const hosted = await startHostedCoworkServer({ dataDir: dir, ports: [0], host: '127.0.0.1' })
    const base = `http://127.0.0.1:${String(hosted.port)}`
    const health = (await (await fetch(`${base}/v1/health`)).json()) as Record<string, unknown>
    expect(health).toMatchObject({ signup: 'token', serverId: hosted.serverId })

    const refused = await fetch(`${base}/v1/teams`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ team: 'Northwind', name: 'Maya' }),
    })
    expect(refused.status).toBe(403)
    const created = await fetch(`${base}/v1/teams`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ team: 'Northwind', name: 'Maya', signupToken: hosted.signupToken }),
    })
    expect(created.status).toBe(201)

    await hosted.close()
    const again = await startHostedCoworkServer({ dataDir: dir, ports: [0], host: '127.0.0.1' })
    open.push(again)
    expect(again.serverId).toBe(hosted.serverId)
    expect(again.signupToken).toBe(hosted.signupToken)
  })
})
